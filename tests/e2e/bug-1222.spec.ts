import { expect, test } from '@playwright/test';

import ar from '../../src/messages/ar.json' with { type: 'json' };
import de from '../../src/messages/de.json' with { type: 'json' };
import en from '../../src/messages/en.json' with { type: 'json' };
import es from '../../src/messages/es.json' with { type: 'json' };
import { gotoSeededRecipe } from './recipe-paths';

test.describe.configure({ retries: 0 });
test.use({ serviceWorkers: 'block', trace: 'on' });

for (const { locale, messages, direction } of [
  { locale: 'en', messages: en, direction: 'ltr' },
  { locale: 'de', messages: de, direction: 'ltr' },
  { locale: 'es', messages: es, direction: 'ltr' },
  { locale: 'ar', messages: ar, direction: 'rtl' },
]) {
  test(`invalid shopping servings retain the draft and block confirmation in ${locale} (#1222)`, async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(60_000);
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
      throw new Error('#1222 requires the disposable loopback DB and guest-enabled E2E server.');
    }
    await context.addCookies([
      { name: 'NEXT_LOCALE', value: locale, url: baseURL },
      { name: 'heirloom_dev_identity', value: 'e2e_signed_out', url: baseURL },
    ]);
    await page.setViewportSize({ width: 363, height: 1029 });
    const recipePath = await gotoSeededRecipe(page);
    expect(recipePath, 'The regression requires the local seeded recipe').not.toBeNull();
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('html')).toHaveAttribute('dir', direction);
    const more = page.getByRole('button', {
      name: messages.recipe.actions.moreActions,
      exact: true,
    });
    await more.click();
    const actions = page.getByRole('dialog', {
      name: messages.recipe.actions.moreActions,
      exact: true,
    });
    const copy = messages.shopping.add;
    const trigger = actions.getByRole('button', { name: copy.trigger, exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: copy.title, exact: true });
    const input = dialog.getByRole('textbox', { name: copy.servings.label });
    const confirm = dialog.getByRole('button', { name: copy.confirm, exact: true });
    const actionRequests: string[] = [];
    await page.route('**/*', async (route) => {
      const request = route.request();
      if (request.method() === 'POST' && request.headers()['next-action']) {
        actionRequests.push(request.url());
        await route.abort();
        return;
      }
      await route.continue();
    });

    for (const raw of ['1..2', '0', '-1', 'Infinity', '1e309', '0.1', '0.49']) {
      await input.fill(raw);
      await expect(input).toHaveValue(raw);
      await test.step(`Invalid nonblank shopping servings ${raw} has associated feedback (#1222)`, async () => {
        await expect(input).toHaveAttribute('aria-invalid', 'true');
        const alert = dialog.getByRole('alert');
        await expect(alert).toBeVisible();
        const feedback = await alert.innerText();
        expect(feedback.trim()).not.toBe('');
        await expect(input).toHaveAccessibleDescription(feedback);
      });
      await confirm.click();
      await expect(input).toBeFocused();
      await expect(dialog).toBeVisible();
      await expect(input).toHaveValue(raw);
      expect(actionRequests).toEqual([]);
    }

    for (const raw of ['4', '2.5', '0.5', '']) {
      await input.fill(raw);
      await expect(input).toHaveValue(raw);
      await expect(input).toHaveAttribute('aria-invalid', 'false');
      await expect(input).not.toHaveAttribute('aria-describedby');
      await expect(dialog.getByRole('alert')).toHaveCount(0);
      await expect(confirm).toBeEnabled();
    }
    await input.fill('1..2');
    await dialog.getByRole('button', { name: copy.cancel, exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(actions).not.toBeVisible();
    await expect(more).toBeFocused();
    expect(actionRequests).toEqual([]);
  });
}
