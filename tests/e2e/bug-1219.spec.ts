import { createId } from '@paralleldrive/cuid2';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import playwrightPackage from '@playwright/test/package.json' with { type: 'json' };
import postgres from 'postgres';

import enMessages from '../../src/messages/en.json' with { type: 'json' };
import { DEV_IDENTITY_COOKIE, DEV_SIGNED_OUT } from '../../src/server/auth/dev-user';

const SETTLE_MS = 2400;

async function expectHome(page: Page): Promise<void> {
  await expect(page).toHaveURL(new URL('/', page.url()).href);
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: enMessages.home.hero.heading.replace(/<\/?highlight>/g, ''),
      exact: true,
    }),
  ).toBeVisible();
}

async function bootServiceWorker(page: Page): Promise<void> {
  await page.goto('/');
  await expectHome(page);
  await page.waitForFunction(
    async () => {
      await navigator.serviceWorker.ready;
      return navigator.serviceWorker.controller !== null;
    },
    null,
    { timeout: 30_000 },
  );
  await page.reload();
  await expectHome(page);
  await page.waitForFunction(async () => Boolean(await caches.match(window.location.href)));
}

function documentNavigations(page: Page): string[] {
  const urls: string[] = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      urls.push(request.url());
    }
  });
  return urls;
}

async function expectOffline(page: Page, testInfo: TestInfo, phase: string): Promise<void> {
  const state = await page.evaluate(() => ({
    url: window.location.href,
    online: navigator.onLine,
    timeOrigin: performance.timeOrigin,
    controller: navigator.serviceWorker.controller?.scriptURL ?? null,
  }));
  await testInfo.attach(`offline-connectivity-${phase}`, {
    body: JSON.stringify(state, null, 2),
    contentType: 'application/json',
  });
  expect(state.online, `browser must report offline ${phase}`).toBe(false);
}

test.use({
  channel: 'chrome',
  viewport: { width: 363, height: 1029 },
  deviceScaleFactor: 1.25,
  locale: 'en-US',
});

test.beforeEach(async ({ baseURL, browser, context }, testInfo) => {
  const version = browser.version();
  await testInfo.attach('browser-venue', {
    body: JSON.stringify(
      { driver: playwrightPackage.version, channel: 'chrome', browserVersion: version },
      null,
      2,
    ),
    contentType: 'application/json',
  });
  expect(version, 'Chrome must expose its effective numeric version').toMatch(/^\d+\./);
  expect(
    Number(version.split('.')[0]),
    'offline-navigation pilot requires installed Chrome 155 or newer',
  ).toBeGreaterThanOrEqual(155);
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error('The offline recovery regression requires the local E2E server.');
  }
  if (process.env.E2E_IDENTITY_SELECTOR !== '1') {
    throw new Error('The offline recovery regression requires E2E_IDENTITY_SELECTOR=1.');
  }
  await context.addCookies([
    { name: 'NEXT_LOCALE', value: 'en', url: baseURL },
    { name: DEV_IDENTITY_COOKIE, value: DEV_SIGNED_OUT, url: baseURL },
  ]);
});

test('1. #1219 explicit online utility recovers once instead of replacing its document repeatedly', async ({
  page,
}) => {
  const navigations = documentNavigations(page);
  const response = await page.goto('/~offline');
  expect(response?.ok(), 'utility document must load before testing recovery').toBe(true);

  // Observe document requests, not only a transient status or disabled button.
  await expect
    .poll(
      () =>
        new URL(page.url()).pathname === '/' ||
        navigations.filter((url) => new URL(url).pathname === '/~offline').length > 1,
      { message: 'hydrated utility must attempt recovery before judging its destination' },
    )
    .toBe(true);
  await page.waitForTimeout(SETTLE_MS);
  expect(
    navigations.filter((url) => new URL(url).pathname === '/~offline'),
    'explicit utility must not issue same-URL document reloads (#1219 original-red)',
  ).toHaveLength(1);
  await expectHome(page);
  expect(navigations.map((url) => new URL(url).pathname)).toEqual(['/~offline', '/']);
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  const settledCount = navigations.length;
  await page.waitForTimeout(SETTLE_MS);
  expect(navigations).toHaveLength(settledCount);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
});

test('2. #1219 offline utility recovers home on a real online transition', async ({
  page,
  context,
}, testInfo) => {
  await bootServiceWorker(page);
  await context.setOffline(true);
  try {
    await expectOffline(page, testInfo, 'before-navigation');
    const response = await page.goto('/~offline');
    expect(response?.fromServiceWorker()).toBe(true);
    await expectOffline(page, testInfo, 'after-navigation');
    await expect(page.getByRole('status')).toHaveText('No connection');
    const navigations = documentNavigations(page);
    await context.setOffline(false);
    await expectHome(page);
    await page.waitForTimeout(SETTLE_MS);
    expect(navigations.map((url) => new URL(url).pathname)).toEqual(['/']);
  } finally {
    await context.setOffline(false);
  }
});

test('3. #1219 offline utility manual retry opens the cached home destination', async ({
  page,
  context,
}, testInfo) => {
  await bootServiceWorker(page);
  await context.setOffline(true);
  try {
    await expectOffline(page, testInfo, 'before-navigation');
    const response = await page.goto('/~offline');
    expect(response?.fromServiceWorker()).toBe(true);
    await expectOffline(page, testInfo, 'after-navigation');
    await expect(page.getByRole('status')).toHaveText('No connection');
    const navigations = documentNavigations(page);
    await page.waitForTimeout(SETTLE_MS);
    expect(navigations).toHaveLength(0);

    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expectHome(page);
    expect(navigations.map((url) => new URL(url).pathname)).toEqual(['/']);
  } finally {
    await context.setOffline(false);
  }
});

test('4. #1219 genuine uncached service-worker fallback recovers its original URL, query and fragment', async ({
  page,
  context,
}, testInfo) => {
  await bootServiceWorker(page);
  const original = new URL('/pricing?bug1219=original-destination#plans', page.url());
  // APIRequestContext bypasses the browser's worker/runtime cache.
  const control = await page.request.get(original.href);
  expect(control.ok(), 'original destination must exist online').toBe(true);
  expect(await control.text()).toContain(enMessages.billing.pricing.heading);
  expect(await page.evaluate((url) => caches.match(url).then(Boolean), original.href)).toBe(false);

  const navigations = documentNavigations(page);
  await context.setOffline(true);
  try {
    await expectOffline(page, testInfo, 'before-navigation');
    const response = await page.goto(original.href);
    expect(response?.fromServiceWorker(), 'must exercise actual worker fallback HTML').toBe(true);
    await expectOffline(page, testInfo, 'after-navigation');
    await expect(page).toHaveURL(original.href);
    await expect(page.getByRole('heading', { name: /you.?re offline/i })).toBeVisible();
    await expect(page.getByRole('status')).toHaveText('No connection');
    await page.waitForTimeout(SETTLE_MS);
    expect(navigations).toHaveLength(1);

    await context.setOffline(false);
    await expect(
      page.getByRole('heading', { name: enMessages.billing.pricing.heading, exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(original.href);
    expect(navigations).toHaveLength(2);
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await page.waitForTimeout(SETTLE_MS);
    expect(navigations).toHaveLength(2);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
  } finally {
    await context.setOffline(false);
  }
});

test('5. #1219 reconnect does not replace an active Cook Mode document', async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error('The reconnect Cook fixture requires the local E2E server.');
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('The reconnect Cook fixture requires DATABASE_URL.');
  const sql = postgres(databaseUrl, { max: 1 });
  const recipeId = createId();
  const slug = `reconnect-${recipeId}`;
  try {
    const [owner] = await sql<{ id: string; slug: string }[]>`
      select u.id, u.slug from users u
      join recipes r on r.author_id = u.id where r.id = 'seed_rcp_gravy'
    `;
    if (!owner) throw new Error('The reconnect Cook fixture requires the seeded owner.');
    await sql.begin(async (tx) => {
      await tx`
        insert into recipes (id, slug, title, author_id, visibility, status, servings)
        values (${recipeId}, ${slug}, 'Reconnect Cook fixture', ${owner.id}, 'public', 'published', 4)
      `;
      await tx`
        insert into recipe_ingredients (id, recipe_id, position, item)
        values (${createId()}, ${recipeId}, 0, 'water')
      `;
      await tx`
        insert into recipe_steps (id, recipe_id, position, instruction, timer_seconds)
        values (${createId()}, ${recipeId}, 0, 'Stir the water gently.', 120)
      `;
    });
    await bootServiceWorker(page);
    await page.goto(`/recipes/${owner.slug}/${slug}/cook`);
    const start = page.getByTestId('cook-mode-start');
    await expect(start).toBeVisible();
    await start.click();
    await expect(page.locator('#current-step-title')).toBeVisible();
    const timerCard = page.getByRole('region', { name: 'Step timer', exact: true });
    await timerCard.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(timerCard.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    const timer = timerCard.getByRole('timer');
    const initialTimer = await timer.getAttribute('aria-label');
    expect(initialTimer).toMatch(/^Step timer, \d+:\d{2} remaining$/);
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    const navigations = documentNavigations(page);

    await context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    await page.waitForTimeout(SETTLE_MS);
    expect(navigations).toHaveLength(0);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
    await expect(timer).not.toHaveAttribute('aria-label', initialTimer!);
    await timerCard.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(timerCard.getByRole('button', { name: 'Start', exact: true })).toBeVisible();
  } finally {
    try {
      await context.setOffline(false);
    } finally {
      try {
        await sql`delete from recipes where id = ${recipeId}`;
      } finally {
        await sql.end();
      }
    }
  }
});
