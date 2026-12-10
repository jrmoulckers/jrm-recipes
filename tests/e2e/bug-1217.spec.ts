import { expect, test } from '@playwright/test';

import deMessages from '../../src/messages/de.json' with { type: 'json' };
import arMessages from '../../src/messages/ar.json' with { type: 'json' };

test.use({ viewport: { width: 375, height: 667 }, serviceWorkers: 'block' });

test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error('Route-boundary fault injection requires the loopback E2E server.');
  }
});

for (const { locale, messages, direction } of [
  { locale: 'de', messages: deMessages, direction: 'ltr' },
  { locale: 'ar', messages: arMessages, direction: 'rtl' },
] as const) {
  for (const recovery of ['reset', 'home'] as const) {
    const name = `bug #1217: ${locale} real route boundary preserves ${recovery} recovery`;
    test(name, async ({ page, context, baseURL }, testInfo) => {
      await context.addCookies([
        { name: 'NEXT_LOCALE', value: locale, url: new URL('/', baseURL).href },
      ]);
      const searchRoute = `${baseURL}/api/recipes/search?*`;
      const privateDetail = 'PRIVATE_ROUTE_RENDER_DETAIL';
      let poisonNextResult = false;
      let requests = 0;
      await page.route(searchRoute, async (route) => {
        requests += 1;
        const title = poisonNextResult ? { [privateDetail]: true } : 'Recovery fixture recipe';
        poisonNextResult = false;
        // A malformed result fails during the real header render, not in an event handler.
        await route.fulfill({
          json: {
            items: [
              {
                id: 'recovery-fixture',
                title,
                slug: 'recovery-fixture',
                imageUrl: null,
                cuisine: null,
                tags: [],
              },
            ],
          },
        });
      });

      try {
        await page.goto('/');
        const trigger = page.getByRole('button', {
          name: messages.search.triggerAria,
          exact: true,
        });
        await trigger.click();
        await page.getByRole('combobox').fill('Recovery');
        await expect(
          page.getByRole('option', { name: 'Recovery fixture recipe', exact: true }),
        ).toBeVisible();
        await page.getByRole('combobox').press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(requests).toBe(1);

        const timeOrigin = await page.evaluate(() => performance.timeOrigin);
        poisonNextResult = true;
        await trigger.click();
        await page.getByRole('combobox').fill('Recovery');

        const copy = messages.errors.route;
        const heading = page.getByRole('heading', { name: copy.title, exact: true });
        await expect(heading).toBeVisible();
        await expect(page.getByText(copy.pageDescription, { exact: true })).toBeVisible();
        const retry = page.getByRole('button', { name: copy.retry, exact: true });
        const home = page.getByRole('link', { name: copy.home, exact: true });
        await expect(retry).toBeInViewport();
        await expect(home).toBeInViewport();
        await expect(home).toHaveAttribute('href', '/');
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        await expect(page.locator('html')).toHaveAttribute('dir', direction);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(await page.locator('body').innerHTML()).not.toContain(privateDetail);
        expect(requests).toBe(2);
        expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          ),
        ).toBe(true);
        await testInfo.attach('localized-real-route-boundary', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });

        if (recovery === 'reset') {
          await retry.click();
          await expect(trigger).toBeVisible();
          expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
        } else {
          await Promise.all([page.waitForEvent('load'), home.click()]);
          await expect(trigger).toBeVisible();
          expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(timeOrigin);
          await expect(page).toHaveURL(new URL('/', baseURL).href);
        }

        await expect(heading).toHaveCount(0);
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        await expect(page.locator('html')).toHaveAttribute('dir', direction);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.locator('body')).toHaveCSS('pointer-events', 'auto');
        await trigger.click();
        await page.getByRole('combobox').fill('Recovery');
        await expect(
          page.getByRole('option', { name: 'Recovery fixture recipe', exact: true }),
        ).toBeVisible();
        await page.getByRole('combobox').press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(requests).toBe(3);
        await testInfo.attach('recovered-route', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
      } finally {
        await page.unroute(searchRoute);
      }
    });
  }
}
