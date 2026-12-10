import { expect, test } from '@playwright/test';
import { createTranslator } from 'next-intl';

import { LOCALE_COOKIE } from '../../src/config/i18n';
import enMessages from '../../src/messages/en.json' with { type: 'json' };
import esMessages from '../../src/messages/es.json' with { type: 'json' };
import deMessages from '../../src/messages/de.json' with { type: 'json' };
import arMessages from '../../src/messages/ar.json' with { type: 'json' };
import { gotoSeededRecipe } from './recipe-paths';

const catalogs = [
  { locale: 'en', messages: enMessages },
  { locale: 'es', messages: esMessages },
  { locale: 'de', messages: deMessages },
  { locale: 'ar', messages: arMessages },
] as const;

for (const { locale, messages } of catalogs) {
  test(`${locale} localizes real Cook step navigation statuses (#1194)`, async ({ page }) => {
    const recipePath = await gotoSeededRecipe(page);
    if (!recipePath)
      throw new Error('The announcement regression requires the public seeded recipe');
    await page
      .context()
      .addCookies([{ name: LOCALE_COOKIE, value: locale, url: new URL(page.url()).origin }]);
    await page.goto(`${recipePath}/cook`);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await page.getByTestId('cook-mode-start').click();

    const t = createTranslator({ locale, messages, namespace: 'cook' });
    const title = page.locator('#current-step-title');
    const status = page.locator('p.sr-only[role="status"][aria-live="polite"]');
    await expect(title).toBeVisible();
    await expect(status).toHaveText('');
    await expect(title).not.toBeFocused();
    const firstInstruction = await title.innerText();
    expect(firstInstruction.length).toBeGreaterThan(0);

    await page.getByRole('button', { name: t('overview.button'), exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const steps = dialog.locator('ol > li > button');
    const total = await steps.count();
    expect(total).toBeGreaterThan(1);
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();

    await page.getByRole('button', { name: t('nav.next'), exact: true }).click();
    await expect(status).toHaveText(t('step.announcement', { current: 2, total }));
    await expect(title).not.toHaveText(firstInstruction);
    await expect(title).toBeFocused();
    await page.getByRole('button', { name: t('nav.previous'), exact: true }).click();
    await expect(status).toHaveText(t('step.announcement', { current: 1, total }));
    await expect(title).toHaveText(firstInstruction);
    await expect(title).toBeFocused();

    await page.keyboard.press('ArrowRight');
    await expect(status).toHaveText(t('step.announcement', { current: 2, total }));
    await expect(title).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(status).toHaveText(t('step.announcement', { current: 1, total }));
    await expect(title).toBeFocused();

    await page.getByRole('button', { name: t('overview.button'), exact: true }).click();
    const lastInstruction = await steps
      .nth(total - 1)
      .locator('span.block.text-base')
      .innerText();
    await steps.nth(total - 1).click();
    await expect(dialog).not.toBeVisible();
    await expect(status).toHaveText(t('step.announcement', { current: total, total }));
    await expect(title).toHaveText(lastInstruction);
    const resumedInstruction = await title.innerText();
    await page.reload();
    await expect(title).toHaveText(resumedInstruction);
    await expect(status).toHaveText('');
    await expect(title).not.toBeFocused();
  });
}
