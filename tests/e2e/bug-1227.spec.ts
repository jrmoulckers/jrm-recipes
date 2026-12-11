import { expect, test } from '@playwright/test';

import { brand } from '../../src/config/brand';
import { LOCALE_ENDONYMS } from '../../src/config/i18n';
import ar from '../../src/messages/ar.json' with { type: 'json' };
import de from '../../src/messages/de.json' with { type: 'json' };
import en from '../../src/messages/en.json' with { type: 'json' };

test.use({ viewport: { width: 363, height: 1029 }, deviceScaleFactor: 1.25 });

test.beforeEach(async ({ baseURL, context }) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error('The footer regression requires the loopback E2E server.');
  }
  if (process.env.E2E_IDENTITY_SELECTOR !== '1') {
    throw new Error('The footer regression requires E2E_IDENTITY_SELECTOR=1.');
  }
  await context.addCookies([
    { name: 'NEXT_LOCALE', value: 'en', url: baseURL },
    { name: 'heirloom_dev_identity', value: 'e2e_signed_out', url: baseURL },
  ]);
});

for (const [locale, messages] of [
  ['de', de],
  ['ar', ar],
] as const) {
  test(`shared footer follows the Profile language menu in ${locale} (#1227)`, async ({ page }) => {
    await page.goto('/profile');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(
      page.getByRole('contentinfo').getByText(en.metadata.tagline, { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: en.profile.preferences.language, exact: true }).click();
    await page.getByRole('menuitemradio', { name: LOCALE_ENDONYMS[locale], exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await page.keyboard.press('Escape');

    for (const path of ['/profile', '/settings/notifications', '/settings/dietary']) {
      await page.goto(path);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
      const footer = page.getByRole('contentinfo');
      await expect(footer.getByText(messages.metadata.tagline, { exact: true })).toBeVisible();
      await expect(footer.getByText(brand.tagline, { exact: true })).toHaveCount(0);
      await expect(footer.getByText(brand.name, { exact: true })).toBeVisible();
      await expect(
        footer.getByRole('navigation', { name: messages.footer.landmark, exact: true }),
      ).toBeVisible();
      for (const [label, href] of [
        [messages.footer.recipes, '/recipes'],
        [messages.footer.family, '/groups'],
        [messages.footer.create, '/recipes/new'],
        [messages.footer.pricing, '/pricing'],
        [messages.footer.billing, '/settings/billing'],
        [messages.footer.github, brand.links.github],
      ] as const) {
        await expect(footer.getByRole('link', { name: label, exact: true })).toHaveAttribute(
          'href',
          href,
        );
      }
      const github = footer.getByRole('link', { name: messages.footer.github, exact: true });
      await expect(github).toHaveAttribute('target', '_blank');
      await expect(github).toHaveAttribute('rel', 'noreferrer');
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(1);
      const bounds = await footer.evaluate((element) => {
        const { left, right } = element.getBoundingClientRect();
        return { left, right, viewport: document.documentElement.clientWidth };
      });
      expect(bounds.left).toBeGreaterThanOrEqual(-1);
      expect(bounds.right).toBeLessThanOrEqual(bounds.viewport + 1);
      await test.info().attach(`bug-1227-${locale}-${path.replaceAll('/', '-')}`, {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      });
    }

    await page.goto('/profile');
    await page
      .getByRole('button', { name: messages.profile.preferences.language, exact: true })
      .click();
    await page.getByRole('menuitemradio', { name: LOCALE_ENDONYMS.en, exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await expect(
      page.getByRole('contentinfo').getByText(en.metadata.tagline, { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('menu')).toHaveCount(0);
  });
}
