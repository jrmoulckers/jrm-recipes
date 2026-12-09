import { createId } from '@paralleldrive/cuid2';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

test.describe.configure({ retries: 0 });
test.use({
  viewport: { width: 1194, height: 1030 },
  serviceWorkers: 'block',
  trace: 'on',
});

for (const arm of ['delayed', 'ready'] as const) {
  test(`More waits for its own hydration before one native click (${arm}, #1269)`, async ({
    page,
    context,
    baseURL,
  }, testInfo) => {
    test.setTimeout(60_000);
    const loopback = ['localhost', '127.0.0.1', '[::1]'];
    const databaseUrl = process.env.DATABASE_URL;
    if (
      !baseURL ||
      !loopback.includes(new URL(baseURL).hostname) ||
      !databaseUrl ||
      !loopback.includes(new URL(databaseUrl).hostname) ||
      process.env.E2E_DISPOSABLE_DATABASE !== '1' ||
      process.env.NEXT_PUBLIC_APP_URL !== baseURL
    ) {
      throw new Error(
        '#1269 requires a disposable loopback DB/server and matching explicit build/runtime NEXT_PUBLIC_APP_URL.',
      );
    }
    const health = await page.request.get('/api/health');
    expect(health.ok()).toBe(true);
    expect(await health.json()).toMatchObject({ status: 'ok', db: 'ok' });

    const sql = postgres(databaseUrl, {
      max: 1,
      connect_timeout: 5,
      connection: { statement_timeout: 10_000 },
    });
    const id = createId();
    const slug = `bug-1269-${id}`;
    const title = `Bug 1269 isolated Share fixture ${id}`;
    const evidence = {
      arm,
      attempt: testInfo.retry,
      id,
      startedAt: new Date().toISOString(),
      heldScripts: 0,
      moreClicksIssued: 0,
      events: [] as Record<string, unknown>[],
      assertions: [] as string[],
    };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const [owner] = await sql<{ id: string; slug: string }[]>`
        select u.id, u.slug from users u
        join recipes r on r.author_id = u.id where r.id = 'seed_rcp_gravy'
      `;
      if (!owner?.slug) throw new Error('#1269 requires the seeded adult owner.');
      await sql.begin(async (tx) => {
        await tx`
          insert into recipes (id, slug, title, author_id, visibility, status, servings)
          values (${id}, ${slug}, ${title}, ${owner.id}, 'public', 'published', 4)
        `;
        await tx`
          insert into recipe_ingredients (id, recipe_id, position, item, quantity, unit)
          values (${createId()}, ${id}, 0, 'bread flour', 400, 'g')
        `;
        await tx`
          insert into recipe_steps (id, recipe_id, position, instruction)
          values (${createId()}, ${id}, 0, 'Mix the flour for this disposable readiness fixture.')
        `;
      });
      await context.addCookies([
        { name: 'NEXT_LOCALE', value: 'en', url: baseURL },
        { name: 'heirloom-theme', value: 'kitchen', url: baseURL },
      ]);
      page.on('console', (message) => {
        if (message.text().startsWith('1269-native ')) {
          evidence.events.push(JSON.parse(message.text().slice('1269-native '.length)));
        }
      });
      await page.addInitScript(() => {
        for (const type of ['pointerdown', 'pointerup', 'click']) {
          document.addEventListener(
            type,
            (event) => {
              const target = event.target instanceof Element ? event.target : null;
              const button = target?.closest('button');
              if (button?.getAttribute('aria-label') !== 'More recipe actions') return;
              const rect = button.getBoundingClientRect();
              const contained = [0.2, 0.5, 0.8].flatMap((x) =>
                [0.2, 0.5, 0.8].map((y) => {
                  const hit = document.elementFromPoint(
                    rect.left + rect.width * x,
                    rect.top + rect.height * y,
                  );
                  return Boolean(hit && button.contains(hit));
                }),
              );
              console.debug(
                '1269-native ' +
                  JSON.stringify({
                    type,
                    trusted: event.isTrusted,
                    disabled: button.disabled,
                    expanded: button.getAttribute('aria-expanded'),
                    rect: rect.toJSON(),
                    contained,
                    utc: new Date().toISOString(),
                    time: performance.now(),
                  }),
              );
            },
            true,
          );
        }
      });
      await page.route('**/_next/static/**/*.js', async (route) => {
        expect(new URL(route.request().url()).origin).toBe(baseURL);
        evidence.heldScripts++;
        await gate;
        await route.continue();
      });
      const response = await page.goto(`/recipes/${owner.slug}/${slug}`, {
        waitUntil: 'commit',
        timeout: 15_000,
      });
      expect(response?.status()).toBe(200);
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect.poll(() => evidence.heldScripts).toBeGreaterThan(0);
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'kitchen');
      const more = page.getByRole('button', { name: 'More recipe actions', exact: true });

      await test.step('1. Real scripts held: the native More trigger is disabled and closed', async () => {
        await expect(more).toHaveCount(1);
        await expect(more).toBeDisabled();
        await expect(more).toHaveAttribute('aria-expanded', 'false');
        const bounds = await more.boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.y).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(1194);
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(1030);
        await testInfo.attach('held-trigger', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
        evidence.assertions.push('held native disabled/closed/contained');
      });

      await test.step('2. One native click uses only this trigger disabled-to-enabled readiness', async () => {
        if (arm === 'ready') {
          release();
          await expect(more).toBeEnabled({ timeout: 15_000 });
        }
        evidence.moreClicksIssued++;
        const click = more.click({ scroll: 'none', timeout: 20_000 });
        // Observe the same pending action; never replace it with a second click.
        const outcome = click.then(
          () => ({ error: null }),
          (error: unknown) => ({ error }),
        );
        if (arm === 'delayed') {
          await expect(more).toBeDisabled();
          expect(evidence.events).toHaveLength(0);
          release();
        }
        const result = await outcome;
        if (result.error) throw result.error;
        await expect(more).toBeEnabled();
        await expect(more).toHaveAttribute('aria-expanded', 'true');
        expect(evidence.moreClicksIssued).toBe(1);
        await expect
          .poll(() => evidence.events.filter((event) => event.type === 'click').length)
          .toBe(1);
        const pointer = evidence.events.find((event) => event.type === 'pointerdown');
        expect(pointer).toMatchObject({
          trusted: true,
          disabled: false,
          contained: Array(9).fill(true),
        });
        expect(evidence.events.find((event) => event.type === 'click')).toMatchObject({
          trusted: true,
          disabled: false,
        });
        evidence.assertions.push('one trusted contained native click; enabled/open');
      });

      await test.step('3. The opened adult overflow exposes Print, Share and Copy link', async () => {
        await expect(page.getByRole('link', { name: /^print$/i })).toBeVisible();
        const share = page.getByRole('button', { name: /^share$/i });
        await expect(share).toBeVisible();
        await share.click({ scroll: 'none' });
        await expect(page.getByRole('menuitem', { name: /copy link/i })).toBeVisible();
        evidence.assertions.push('Print/Share/Copy link visible');
      });
    } finally {
      release();
      try {
        await page.unrouteAll({ behavior: 'wait' });
      } finally {
        try {
          await sql`delete from recipes where id = ${id} and slug = ${slug}`;
          const [remaining] = await sql<{ count: number }[]>`
            select count(*)::int as count from recipes where id = ${id}
          `;
          expect(remaining?.count, 'Exact-owned fixture must be removed').toBe(0);
        } finally {
          try {
            await sql.end();
          } finally {
            await testInfo.attach('readiness-evidence', {
              body: JSON.stringify({ ...evidence, endedAt: new Date().toISOString() }, null, 2),
              contentType: 'application/json',
            });
          }
        }
      }
    }
  });
}
