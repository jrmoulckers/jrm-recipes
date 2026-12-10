import { expect, test } from '@playwright/test';

import { gotoSeededRecipe } from './recipe-paths';

for (const locale of ['en', 'es'] as const) {
  test(`substitution dialogs use their own visible ${locale} titles (#1193)`, async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (!baseURL) throw new Error('The substitution regression requires Playwright baseURL.');
    await context.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: baseURL }]);
    const path = await gotoSeededRecipe(page);
    expect(path, 'The substitution regression requires the seeded recipe').not.toBeNull();
    await expect(page.locator('html')).toHaveAttribute('lang', locale);

    const titleIds: string[] = [];
    for (const item of ['garlic', 'tomato paste']) {
      const triggerName =
        locale === 'en' ? `Substitutions for ${item}` : `Sustituciones para ${item}`;
      const titleName = locale === 'en' ? `Out of ${item}?` : `¿Te quedaste sin ${item}?`;
      const trigger = page.getByRole('button', { name: triggerName, exact: true });
      await trigger.focus();
      await page.keyboard.press('Enter');

      const dialog = page.getByRole('dialog', { name: titleName, exact: true });
      await expect(dialog).toBeVisible();
      const title = dialog.getByText(titleName, { exact: true });
      await expect(title).toBeVisible();
      const titleId = await title.getAttribute('id');
      expect(titleId).toBeTruthy();
      await expect(dialog).toHaveAttribute('aria-labelledby', titleId!);
      await expect(dialog).not.toHaveAttribute('aria-modal', 'true');
      const uniqueTitle = await title.evaluate((element) => {
        const elements = [...document.querySelectorAll('[id]')];
        const matches = elements.filter(({ id }) => id === element.id);
        return document.getElementById(element.id) === element && matches.length === 1;
      });
      expect(uniqueTitle).toBe(true);
      titleIds.push(titleId!);
      await expect(
        dialog.getByRole('group', {
          name:
            locale === 'en'
              ? 'Filter substitutions by dietary need'
              : 'Filtrar sustituciones por necesidad dietética',
          exact: true,
        }),
      ).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    expect(new Set(titleIds).size).toBe(2);
  });

  test(`coexisting substitution presenters retain independent ${locale} titles (#1193)`, async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (!baseURL) throw new Error('The substitution regression requires Playwright baseURL.');
    await context.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: baseURL }]);
    expect(await gotoSeededRecipe(page)).not.toBeNull();
    await expect(page.locator('html')).toHaveAttribute('lang', locale);

    const triggerNames = ['garlic', 'tomato paste'].map((item) =>
      locale === 'en' ? `Substitutions for ${item}` : `Sustituciones para ${item}`,
    );
    const triggers = triggerNames.map((name) => page.getByRole('button', { name, exact: true }));
    for (const trigger of triggers) await expect(trigger).toHaveCount(1);

    const dialogIds: string[] = [];
    const titleIds: string[] = [];
    for (const [index, trigger] of triggers.entries()) {
      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      const dialogId = await trigger.getAttribute('aria-controls');
      expect(dialogId).toBeTruthy();
      const dialog = page.locator(`[id="${dialogId}"]`);
      await expect(dialog).toHaveAttribute('role', 'dialog');
      const name =
        locale === 'en'
          ? `Out of ${index === 0 ? 'garlic' : 'tomato paste'}?`
          : `¿Te quedaste sin ${index === 0 ? 'garlic' : 'tomato paste'}?`;
      await expect(dialog).toHaveAccessibleName(name);
      const title = dialog.getByText(name, { exact: true });
      await expect(title).toBeVisible();
      const titleId = await title.getAttribute('id');
      expect(titleId).toBeTruthy();
      await expect(dialog).toHaveAttribute('aria-labelledby', titleId!);
      await expect(dialog).not.toHaveAttribute('aria-modal', 'true');
      const uniqueTitle = await title.evaluate((element) => {
        const elements = [...document.querySelectorAll('[id]')];
        const matches = elements.filter(({ id }) => id === element.id);
        return document.getElementById(element.id) === element && matches.length === 1;
      });
      expect(uniqueTitle).toBe(true);
      dialogIds.push(dialogId!);
      titleIds.push(titleId!);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    expect(new Set(dialogIds).size).toBe(2);
    expect(new Set(titleIds).size).toBe(2);
    await triggers[0]!.focus();
    await page.keyboard.press('Enter');
    const reopened = page.locator(`[id="${dialogIds[0]}"]`);
    await expect(reopened).toHaveAccessibleName(
      locale === 'en' ? 'Out of garlic?' : '¿Te quedaste sin garlic?',
    );
    await expect(reopened).toHaveAttribute('aria-labelledby', titleIds[0]!);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(triggers[0]!).toBeFocused();
  });
}
