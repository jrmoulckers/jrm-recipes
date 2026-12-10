import { expect, test, type Page } from '@playwright/test';

const SETTLE_MS = 2400;

function documentNavigations(page: Page): string[] {
  const urls: string[] = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      urls.push(request.url());
    }
  });
  return urls;
}

test.use({
  viewport: { width: 363, height: 1029 },
  deviceScaleFactor: 1.25,
  locale: 'en-US',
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
  await expect(page).toHaveURL(new URL('/', page.url()).href);
  await expect(page.getByText('Heirloom', { exact: true }).first()).toBeVisible();
  expect(navigations.map((url) => new URL(url).pathname)).toEqual(['/~offline', '/']);
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  const settledCount = navigations.length;
  await page.waitForTimeout(SETTLE_MS);
  expect(navigations).toHaveLength(settledCount);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
});
