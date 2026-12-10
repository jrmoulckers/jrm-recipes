import { expect, test } from '@playwright/test';

import arMessages from '../../src/messages/ar.json' with { type: 'json' };
import deMessages from '../../src/messages/de.json' with { type: 'json' };
import enMessages from '../../src/messages/en.json' with { type: 'json' };
import esMessages from '../../src/messages/es.json' with { type: 'json' };
import { gotoSeededRecipe } from './recipe-paths';

const localeCases = [
  { locale: 'en', messages: enMessages },
  { locale: 'de', messages: deMessages },
  { locale: 'es', messages: esMessages },
  { locale: 'ar', messages: arMessages },
] as const;
const namingStep = 'More content exposes its effective localized accessible name (#1221)';

test.describe.configure({ retries: 0 });
test.use({ serviceWorkers: 'block', trace: 'on' });

for (const { locale, messages } of localeCases) {
  const title = `More names its dialog and preserves nested dismissal in ${locale} (#1221)`;
  test(title, async ({ page, context, baseURL }, testInfo) => {
    const databaseUrl = process.env.DATABASE_URL;
    const loopback = ['localhost', '127.0.0.1', '[::1]'];
    if (
      !baseURL ||
      !loopback.includes(new URL(baseURL).hostname) ||
      !databaseUrl ||
      !loopback.includes(new URL(databaseUrl).hostname) ||
      process.env.E2E_DISPOSABLE_DATABASE !== '1' ||
      process.env.E2E_IDENTITY_SELECTOR !== '1' ||
      process.env.NEXT_PUBLIC_APP_URL !== baseURL
    ) {
      throw new Error('#1221 requires the disposable loopback DB and guest-enabled E2E server.');
    }
    await page.setViewportSize({ width: 363, height: 1029 });
    await context.addCookies([
      { name: 'NEXT_LOCALE', value: locale, url: baseURL },
      { name: 'heirloom_dev_identity', value: 'e2e_signed_out', url: baseURL },
    ]);
    const path = await gotoSeededRecipe(page);
    expect(path, 'The recipe actions regression requires the seeded recipe').not.toBeNull();
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');

    const trigger = page.getByRole('button', {
      name: messages.recipe.actions.moreActions,
      exact: true,
    });
    await expect(trigger).toBeEnabled();
    await trigger.click();
    const actions = page.getByRole('dialog');
    await expect(actions).toBeVisible();
    await testInfo.attach('action-dialog-before-name-assertion', {
      body: JSON.stringify({
        locale,
        path,
        retry: testInfo.retry,
        snapshot: await actions.ariaSnapshot(),
        naming: await actions.evaluate((element) => ({
          label: element.getAttribute('aria-label'),
          labelledby: element.getAttribute('aria-labelledby'),
          title: element.getAttribute('title'),
          focusInside: element.contains(document.activeElement),
        })),
      }),
      contentType: 'application/json',
    });
    await test.step(namingStep, async () => {
      await expect(actions).toHaveAccessibleName(messages.recipe.actions.moreActions);
    });
    await expect(actions).not.toHaveAttribute('aria-modal', 'true');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const print = actions.getByRole('link', {
      name: messages.recipeDetail.actions.print,
      exact: true,
    });
    await expect(print).toBeVisible();
    const parentHasFocus = await actions.evaluate((el) => el.contains(document.activeElement));
    expect(parentHasFocus).toBe(true);
    await expect(page.getByRole('menu')).toHaveCount(0);

    const addToList = actions.getByRole('button', {
      name: messages.shopping.add.trigger,
      exact: true,
    });
    await addToList.click();
    const nested = page.getByRole('dialog', { name: messages.shopping.add.title, exact: true });
    await expect(nested).toBeVisible();
    await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(2);
    await expect(nested.getByLabel(messages.shopping.add.servings.label)).toBeFocused();
    const childHasFocus = await nested.evaluate((el) => el.contains(document.activeElement));
    expect(childHasFocus).toBe(true);
    await nested.getByRole('button', { name: messages.shopping.add.cancel, exact: true }).click();
    await expect(nested).not.toBeVisible();
    await expect(actions).toBeVisible();
    await expect(addToList).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(actions).not.toBeVisible();
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(actions).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(actions).not.toBeVisible();
    await expect(trigger).toBeFocused();
  });
}
