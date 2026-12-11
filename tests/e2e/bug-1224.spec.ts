import { expect, test } from '@playwright/test';

import { LOCALE_COOKIE, SUPPORTED_LOCALES } from '../../src/config/i18n';
import ar from '../../src/messages/ar.json' with { type: 'json' };
import de from '../../src/messages/de.json' with { type: 'json' };
import en from '../../src/messages/en.json' with { type: 'json' };
import es from '../../src/messages/es.json' with { type: 'json' };

const messages = { en, es, de, ar };

test.use({ viewport: { width: 363, height: 1029 }, deviceScaleFactor: 1.25 });

for (const locale of SUPPORTED_LOCALES) {
  test(`invalid servings stay editable with localized feedback in ${locale} (#1224)`, async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    expect(baseURL).toBeDefined();
    expect(['localhost', '127.0.0.1', '[::1]']).toContain(new URL(baseURL!).hostname);
    await context.addCookies([
      { name: LOCALE_COOKIE, value: locale, url: new URL(baseURL!).origin },
    ]);
    // Pin the full editor locally; the parent owns proof of the original production journey.
    await page.goto('/recipes/new?flow=full');
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');

    const copy = messages[locale];
    const servings = page.getByLabel(copy.recipeEditor.fields.servings, { exact: true });
    const preview = page.getByRole('button', { name: copy.recipeEditor.preview, exact: true });
    const edit = page.getByRole('button', { name: copy.recipeEditor.edit, exact: true });
    const feedback = page.locator('#recipe-field-servings-error');
    const previewNotice = page.getByText(copy.recipePreview.notice, { exact: true });
    const servingsNoun = page.locator('#recipe-field-servingsNoun');
    await expect(servingsNoun).toHaveAccessibleName(copy.recipeEditor.fields.servingsNoun);
    await servingsNoun.fill('portions-1224');

    for (const raw of ['0', '1.5', '1001', '-1', 'nope', 'NaN', 'Infinity', '1e309']) {
      await test.step(`reject ${raw} without rounding or erasing the draft`, async () => {
        await servings.fill(raw);
        await preview.click();

        await expect(edit).toHaveAttribute('data-state', 'on');
        await expect(preview).toHaveAttribute('data-state', 'off');
        await expect(previewNotice).toHaveCount(0);
        await expect(servings).toHaveValue(raw);
        await expect(servings).toBeFocused();
        await expect(servings).toHaveAttribute('aria-invalid', 'true');
        await expect(servings).toHaveAttribute('aria-describedby', 'recipe-field-servings-error');
        await expect(feedback).toHaveText(copy.recipeEditor.validation.servings);
        await expect(page.getByText(`${raw} portions-1224`, { exact: true })).toHaveCount(0);
        await page
          .getByRole('alert')
          .getByRole('link', { name: copy.recipeEditor.fields.servings, exact: true })
          .click();
        await expect(servings).toBeFocused();
      });
    }

    for (const raw of ['4', '1', '1000']) {
      await test.step(`preview corrected valid servings ${raw} in both summaries`, async () => {
        await servings.fill(raw);
        await expect(servings).not.toHaveAttribute('aria-invalid');
        await expect(feedback).toHaveCount(0);
        await preview.click();

        await expect(preview).toHaveAttribute('data-state', 'on');
        await expect(previewNotice).toBeVisible();
        await expect(page.getByText(`${raw} portions-1224`, { exact: true })).toHaveCount(2);
        await edit.click();
        await expect(servings).toHaveValue(raw);
      });
    }

    await test.step('optional blank clears feedback and omits yield without saving', async () => {
      await servings.fill('0');
      await preview.click();
      await expect(feedback).toHaveText(copy.recipeEditor.validation.servings);
      await servings.fill('');
      await preview.click();
      await expect(previewNotice).toBeVisible();
      await expect(page.getByText(/portions-1224/)).toHaveCount(0);
      await edit.click();
      await expect(servings).toHaveValue('');
      await expect(servings).not.toHaveAttribute('aria-invalid');
      await expect(feedback).toHaveCount(0);
    });
  });
}
