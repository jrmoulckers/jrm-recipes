import { createId } from '@paralleldrive/cuid2';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

// Invitation UI is covered by co-creator.spec.ts; this fixture isolates the real menu.
test.describe.configure({ retries: 0 });
test.use({ serviceWorkers: 'block' });

for (const width of [1280, 390]) {
  test(`constrained co-creator actions remain reachable at ${width}px (#1271)`, async ({
    browser,
    baseURL,
  }, testInfo) => {
    test.setTimeout(90_000);
    const databaseUrl = process.env.DATABASE_URL;
    if (
      !baseURL ||
      new URL(baseURL).hostname !== 'localhost' ||
      !databaseUrl ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(databaseUrl).hostname) ||
      process.env.E2E_DISPOSABLE_DATABASE !== '1' ||
      process.env.E2E_IDENTITY_SELECTOR !== '1' ||
      process.env.NEXT_PUBLIC_APP_URL !== baseURL
    ) {
      throw new Error(
        '#1271 requires an explicitly disposable loopback DB and identity-enabled server.',
      );
    }

    const sql = postgres(databaseUrl, { max: 1, connect_timeout: 5 });
    const id = createId();
    const slug = `bug-1271-${id}`;
    const ownerContext = await browser.newContext({
      baseURL,
      viewport: { width, height: 720 },
    });
    const cookContext = await browser.newContext({
      baseURL,
      viewport: { width, height: 720 },
    });
    const evidence: Record<string, unknown> = {
      id,
      width,
      height: 720,
      retry: testInfo.retry,
      startedAt: new Date().toISOString(),
    };
    try {
      const [owner] = await sql<{ id: string; slug: string; title: string }[]>`
        select u.id, u.slug, r.title from users u
        join recipes r on r.author_id = u.id where r.id = 'seed_rcp_gravy'
      `;
      const [cook] = await sql<{ id: string; slug: string }[]>`
        select id, slug from users where id = 'e2e_usr_cocook_000000'
      `;
      if (!owner?.slug || !cook?.slug)
        throw new Error('#1271 requires both seeded adult identities.');
      const title = owner.title;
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
          values (${createId()}, ${id}, 0, 'Mix this disposable fixture.')
        `;
        await tx`
          insert into recipe_creators
            (id, recipe_id, user_id, role, status, slug, invited_by_id, accepted_at)
          values
            (${createId()}, ${id}, ${cook.id}, 'creator', 'accepted', ${slug}, ${owner.id}, now())
        `;
      });
      for (const context of [ownerContext, cookContext]) {
        await context.addCookies([
          { name: 'NEXT_LOCALE', value: 'en', url: baseURL },
          { name: 'heirloom-theme', value: 'kitchen', url: baseURL },
        ]);
      }
      await cookContext.addCookies([
        { name: 'heirloom_dev_identity', value: cook.id, url: baseURL },
      ]);
      const ownerPage = await ownerContext.newPage();
      const cookPage = await cookContext.newPage();
      const ownerPath = `/recipes/${owner.slug}/${slug}`;
      const [membership] = await sql<{ slug: string; status: string; accepted: boolean }[]>`
        select slug, status, accepted_at is not null as accepted
        from recipe_creators where recipe_id = ${id} and user_id = ${cook.id}
      `;
      expect(membership?.status).toBe('accepted');
      expect(membership?.accepted).toBe(true);
      expect(membership?.slug).toBe(slug);
      evidence.fixture = { title, ownerPath, membership };
      const mirrorPath = `/recipes/${cook.slug}/${membership!.slug}`;
      await test.step('1. Accepted fixture serves its real mirror and owner canonical', async () => {
        await cookPage.goto(mirrorPath);
        const canonical = cookPage.locator('link[rel="canonical"]');
        await expect(canonical).toHaveCount(1);
        await expect(canonical).toHaveAttribute('href', `${baseURL}${ownerPath}`);
        await expect(cookPage.getByRole('heading', { name: title, exact: true })).toBeVisible();
      });
      const more = cookPage.getByRole('button', { name: 'More recipe actions', exact: true });
      await expect(more).toBeEnabled();
      await cookPage.evaluate(() => document.fonts.ready.then(() => undefined));
      await more.click();
      const popup = cookPage.getByRole('dialog', { includeHidden: true });
      const leave = popup.getByRole('button', { name: 'Leave this recipe', exact: true });

      const geometry = () =>
        popup.evaluate((element) => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          const items = [...element.querySelectorAll('a,button')].map((item) => ({
            label: item.textContent?.trim(),
            rect: item.getBoundingClientRect().toJSON(),
            height: Number.parseFloat(getComputedStyle(item).height),
          }));
          return {
            rect: rect.toJSON(),
            clientHeight: element.clientHeight,
            scrollHeight: element.scrollHeight,
            scrollTop: element.scrollTop,
            overflowY: style.overflowY,
            availableHeight: Number.parseFloat(
              style.getPropertyValue('--radix-popover-content-available-height'),
            ),
            viewport: { width: innerWidth, height: innerHeight },
            items,
          };
        });
      await expect
        .poll(async () => {
          const current = await geometry();
          evidence.layoutPrerequisite = current;
          return (
            Number.isFinite(current.availableHeight) &&
            current.availableHeight > 0 &&
            current.rect.width > 0 &&
            current.rect.height > 0
          );
        })
        .toBe(true);
      await expect(popup.getByRole('link', { name: 'Print', exact: true })).toBeVisible();
      await expect(popup.getByRole('link', { name: 'Edit', exact: true })).toHaveAttribute(
        'href',
        `${ownerPath}/edit`,
      );
      await expect(leave).toHaveCount(1);
      await test.step('2. Constrained real popup contains a native scrollport with 44px actions', async () => {
        evidence.open = await geometry();
        await testInfo.attach('open-menu', {
          body: await cookPage.screenshot(),
          contentType: 'image/png',
        });
        const measured = await geometry();
        expect(measured.items.length).toBeGreaterThanOrEqual(9);
        expect(measured.items.at(-1)?.label).toBe('Leave this recipe');
        if (width === 390) {
          expect(
            measured.availableHeight,
            'declared narrow specimen genuinely constrains the full action list',
          ).toBeLessThan(measured.scrollHeight);
        }
        expect(measured.clientHeight, 'popup respects Radix available height').toBeLessThanOrEqual(
          measured.availableHeight + 1,
        );
        if (measured.scrollHeight > measured.availableHeight) {
          expect(measured.overflowY).toBe('auto');
          expect(measured.scrollHeight).toBeGreaterThan(measured.clientHeight);
        } else {
          expect(measured.clientHeight).toBe(measured.scrollHeight);
        }
        for (const item of measured.items)
          expect(item.height, item.label).toBeGreaterThanOrEqual(44);
        await expect
          .poll(async () => {
            const current = await geometry();
            evidence.latestContainment = current;
            return (
              current.rect.top >= -1 &&
              current.rect.bottom <= current.viewport.height + 1 &&
              current.rect.left >= -1 &&
              current.rect.right <= current.viewport.width + 1
            );
          })
          .toBe(true);
      });
      await test.step('3. Keyboard preserves close/focus, then final action scrolls natively', async () => {
        await cookPage.keyboard.press('Escape');
        await expect(popup).toHaveCount(0);
        await expect(more).toBeFocused();
        await cookPage.keyboard.press('Enter');
        await expect(popup).toBeVisible();
        const focusedAncestry = () =>
          cookPage.evaluate(() => {
            const ancestry = [];
            for (let element = document.activeElement; element; element = element.parentElement) {
              ancestry.push({
                tag: element.tagName,
                id: element.id,
                role: element.getAttribute('role'),
                label: element.getAttribute('aria-label'),
                text: element.textContent?.trim().slice(0, 120),
              });
            }
            return ancestry;
          });
        const focusTraversal = [await focusedAncestry()];
        evidence.focusTraversal = focusTraversal;
        if (width === 390) {
          const count = await popup.locator('a,button').count();
          for (let index = 0; index < count + 1; index++) {
            if (await leave.evaluate((element) => element === document.activeElement)) break;
            await cookPage.keyboard.press('Tab');
            focusTraversal.push(await focusedAncestry());
          }
          await expect(leave).toBeFocused();
          const focused = await geometry();
          evidence.focused = focused;
          expect(focused.scrollTop).toBeGreaterThan(0);
          await cookPage.keyboard.press('Enter');
        } else {
          evidence.beforeAction = await geometry();
          await leave.click();
        }
        const confirmation = cookPage.getByRole('alertdialog');
        await expect(confirmation).toBeVisible();
        await confirmation.getByRole('button', { name: 'Leave', exact: true }).click();
        await expect(cookPage.getByText(/you.ve left this recipe/i)).toBeVisible();
        await expect(cookPage).toHaveURL(/\/recipes$/);
      });
      await test.step('4. Real leave revokes the mirror without removing the owner recipe', async () => {
        const rows = await sql`
          select id from recipe_creators where recipe_id = ${id} and user_id = ${cook.id}
        `;
        expect(rows).toHaveLength(0);
        const revoked = await cookPage.request.get(mirrorPath, { maxRedirects: 0 });
        expect([200, 404]).toContain(revoked.status());
        expect((await revoked.text()).toLowerCase()).not.toContain('rel="canonical"');
        await ownerPage.goto(ownerPath);
        await expect(ownerPage.locator('link[rel="canonical"]')).toHaveCount(1);
        await expect(ownerPage.getByRole('heading', { name: title, exact: true })).toBeVisible();
      });
    } finally {
      try {
        await ownerContext.close();
      } finally {
        try {
          await cookContext.close();
        } finally {
          try {
            await sql`delete from recipes where id = ${id} and slug = ${slug}`;
            const remaining = await sql`select id from recipes where id = ${id}`;
            evidence.remainingRecipes = remaining.length;
            expect(remaining).toHaveLength(0);
          } finally {
            try {
              await sql.end();
            } finally {
              await testInfo.attach('menu-scroll-evidence', {
                body: JSON.stringify(evidence, null, 2),
                contentType: 'application/json',
              });
            }
          }
        }
      }
    }
  });
}
