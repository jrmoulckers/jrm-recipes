import { expect, test } from '@playwright/test';
import { createTranslator } from 'next-intl';

import { brand } from '../../src/config/brand';
import { LOCALE_ENDONYMS, SUPPORTED_LOCALES, localeDirection } from '../../src/config/i18n';
import ar from '../../src/messages/ar.json' with { type: 'json' };
import de from '../../src/messages/de.json' with { type: 'json' };
import en from '../../src/messages/en.json' with { type: 'json' };
import es from '../../src/messages/es.json' with { type: 'json' };

const catalogs = { en, es, de, ar };
const DEV_IDENTITY_COOKIE = 'heirloom_dev_identity';
const GUEST_IDENTITY = 'e2e_signed_out';

test.use({
  viewport: { width: 363, height: 1029 },
  deviceScaleFactor: 1.25,
  locale: 'en-US',
});

test.beforeEach(async ({ baseURL, context }) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error('The dietary chip regression requires the local E2E server.');
  }
  if (process.env.E2E_IDENTITY_SELECTOR !== '1') {
    throw new Error('The dietary chip regression requires E2E_IDENTITY_SELECTOR=1.');
  }
  if (!process.env.DATABASE_URL) {
    throw new Error('The dietary chip regression requires a seeded E2E DATABASE_URL.');
  }
  await context.addCookies([
    { name: 'NEXT_LOCALE', value: 'en', url: baseURL },
    { name: DEV_IDENTITY_COOKIE, value: GUEST_IDENTITY, url: baseURL },
  ]);
});

for (const locale of SUPPORTED_LOCALES) {
  test(`bug #1230: actual language and dietary controls agree in ${locale}`, async ({ page }) => {
    const catalog = catalogs[locale];
    const t = createTranslator({ locale, messages: catalog, namespace: 'recipeSearch' });
    const pageTitle = `${catalog.metadata.library.title} · ${brand.name}`;
    const pageHeading = catalog.recipe.library.title;
    await page.goto('/recipes');
    await page.locator('a[href="/profile"]:visible').first().click();
    await expect(page).toHaveURL(/\/profile$/);
    await page.getByRole('button', { name: en.profile.preferences.language, exact: true }).click();
    await page.getByRole('menuitemradio', { name: LOCALE_ENDONYMS[locale], exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('html')).toHaveAttribute('dir', localeDirection(locale));
    await page.locator('a[href="/recipes"]:visible').first().click();
    await expect(page).toHaveURL(/\/recipes$/);

    for (const diet of ['vegetarian', 'dairy-free'] as const) {
      const value = catalog.classificationNames[diet];
      const filterButton = page.getByRole('button', { name: t('filters'), exact: true });
      if ((await filterButton.getAttribute('aria-expanded')) === 'false') {
        await filterButton.click();
      }
      await page
        .getByRole('button', {
          name: t('facetAriaEmpty', { label: t('field.dietary') }),
          exact: true,
        })
        .click();
      await page.getByRole('checkbox', { name: value, exact: true }).click();
      await page.keyboard.press('Escape');
      await expect(page).toHaveURL((url) => url.searchParams.get('diet') === diet);
      const chips = page.getByRole('list', { name: t('activeFiltersAria') });
      const chip = chips.getByRole('button', {
        name: `${t('chip.diet', { value })} ${t('removeFilter')}`,
        exact: true,
      });
      await expect(chip).toBeVisible();
      await expect(page.getByRole('status').filter({ hasText: value })).toBeVisible();
      await expect(page).toHaveTitle(pageTitle);
      await expect(
        page.getByRole('heading', { level: 1, name: pageHeading, exact: true }),
      ).toBeVisible();
      // Next.js falls back to h1 when metadata is still streaming at navigation time.
      await expect
        .poll(async () => {
          const announcement = await page.locator('#__next-route-announcer__').textContent();
          return announcement === pageTitle || announcement === pageHeading;
        })
        .toBe(true);
      await expect(
        page.getByRole('alert').and(page.locator(':not(#__next-route-announcer__)')),
      ).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      if (diet === 'vegetarian') {
        await page.getByRole('button', { name: t('clear'), exact: true }).click();
      } else {
        await chip.focus();
        await page.keyboard.press('Enter');
      }
      await expect(page).toHaveURL((url) => url.searchParams.size === 0);
      await expect(chips).toHaveCount(0);
    }

    await page.getByRole('searchbox', { name: t('searchLabel'), exact: true }).fill('soup');
    await expect(page).toHaveURL((url) => url.searchParams.get('q') === 'soup');
    const diets = ['vegetarian', 'dairy-free', 'vegan'] as const;
    for (const [index, diet] of diets.entries()) {
      await page
        .getByRole('button', {
          name:
            index === 0
              ? t('facetAriaEmpty', { label: t('field.dietary') })
              : t('facetAriaAll', { label: t('field.dietary'), count: index }),
          exact: true,
        })
        .click();
      await page
        .getByRole('checkbox', {
          name: catalog.classificationNames[diet],
          exact: true,
        })
        .click();
      await page.keyboard.press('Escape');
      await expect(page).toHaveURL(
        (url) => url.searchParams.getAll('diet').join(',') === diets.slice(0, index + 1).join(','),
      );
    }
    const chips = page.getByRole('list', { name: t('activeFiltersAria') });
    await chips
      .getByRole('button', {
        name: `${t('chip.diet', { value: catalog.classificationNames.vegetarian })} ${t('removeFilter')}`,
        exact: true,
      })
      .click();
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.getAll('diet').join(',') === 'vegan,dairy-free' &&
        url.searchParams.get('q') === 'soup',
    );
    for (const diet of ['dairy-free', 'vegan'] as const) {
      await expect(
        chips.getByRole('button', {
          name: `${t('chip.diet', { value: catalog.classificationNames[diet] })} ${t('removeFilter')}`,
          exact: true,
        }),
      ).toBeVisible();
    }
    await page.getByRole('button', { name: t('clear'), exact: true }).click();
    await expect(page).toHaveURL((url) => url.searchParams.size === 0);
    await expect(chips).toHaveCount(0);
  });
}
