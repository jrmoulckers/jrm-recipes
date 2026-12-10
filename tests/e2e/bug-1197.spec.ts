import { expect, test } from '@playwright/test';

import enMessages from '../../src/messages/en.json' with { type: 'json' };

test.use({ viewport: { width: 1280, height: 720 }, locale: 'en-US' });

test('header Settings keeps its localized name through the nested dialog journey (#1197)', async ({
  page,
}) => {
  const settingsName = enMessages.nav.settings;
  const trigger = page.getByRole('banner').getByRole('button', {
    name: settingsName,
    exact: true,
  });
  const settings = page.getByRole('dialog', { name: settingsName, exact: true });
  const accessibilityTrigger = settings.getByRole('button', {
    name: enMessages.profile.preferences.accessibility,
    exact: true,
  });
  const child = page.getByRole('dialog', {
    name: enMessages.accessibilityMenu.dialogTitle,
    exact: true,
  });
  let titleId: string | null = null;

  await test.step('1. Open the actual header Settings popover by keyboard', async () => {
    const response = await page.goto('/recipes');
    expect(response?.ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await trigger.focus();
    await trigger.press('Enter');
    await expect(settings).toBeVisible();
    await expect(settings).toHaveAccessibleName(settingsName);
    await expect(settings).not.toHaveAttribute('aria-modal', 'true');
    const title = settings.getByText(settingsName, { exact: true });
    await expect(title).toBeVisible();
    titleId = await title.getAttribute('id');
    expect(titleId).toBeTruthy();
    await expect(settings).toHaveAttribute('aria-labelledby', titleId!);
  });

  await test.step('2. Open the real Accessibility & comfort child without changing preferences', async () => {
    await accessibilityTrigger.focus();
    await accessibilityTrigger.press('Enter');
    await expect(child).toBeVisible();
    await expect(child).toHaveAccessibleName(enMessages.accessibilityMenu.dialogTitle);
  });

  await test.step('3. Close the child and restore focus to the still-named parent', async () => {
    await child.getByRole('button', { name: enMessages.common.close, exact: true }).click();
    await expect(child).not.toBeVisible();
    await expect(settings).toBeVisible();
    await expect(settings).toHaveAccessibleName(settingsName);
    await expect(settings).toHaveAttribute('aria-labelledby', titleId!);
    await expect(accessibilityTrigger).toBeFocused();
  });

  await test.step('4. Dismiss and reopen Settings with its stable title association', async () => {
    await page.keyboard.press('Escape');
    await expect(settings).not.toBeVisible();
    await expect(trigger).toBeFocused();
    await trigger.press('Enter');
    await expect(settings).toBeVisible();
    await expect(settings).toHaveAccessibleName(settingsName);
    await expect(settings).toHaveAttribute('aria-labelledby', titleId!);
    await expect(settings.getByText(settingsName, { exact: true })).toHaveAttribute('id', titleId!);
    await expect(accessibilityTrigger).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(settings).not.toBeVisible();
    await expect(trigger).toBeFocused();
  });
});
