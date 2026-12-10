import { expect, test } from '@playwright/test';

import { gotoSeededRecipe } from './recipe-paths';

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-01-01T00:00:00Z'));
  const recipePath = await gotoSeededRecipe(page);
  expect(recipePath, 'This regression requires the existing seeded CI recipe').not.toBeNull();
  await page.goto(`${recipePath}/cook`);
  const start = page.getByTestId('cook-mode-start');
  const title = page.locator('#current-step-title');
  await start.or(title).first().waitFor({ state: 'visible' });
  if (await start.isVisible()) await start.click();
  await expect(title).toBeVisible();
});

for (const [minuteDraft, secondDraft, countdown] of [
  ['1e2', '0', '1:40:00'],
  ['2e1', '0', '20:00'],
  ['100', '2e1', '1:40:20'],
  ['100', '20', '1:40:20'],
  ['2', '', '2:00'],
  ['', '50', '0:50'],
] as const) {
  test(`custom timer ${minuteDraft}:${secondDraft} submits as ${countdown} (#1183)`, async ({
    page,
  }) => {
    const panel = page.getByRole('region', { name: 'Timers', exact: true });
    const minutes = panel.getByLabel('Minutes', { exact: true });
    const seconds = panel.getByLabel('Seconds', { exact: true });
    const label = panel.getByLabel('Timer label', { exact: true });
    const add = panel.getByRole('button', { name: 'Add', exact: true });
    const timerName = `QA1183 ${minuteDraft}:${secondDraft}`;
    await label.fill(timerName);
    await minutes.fill(minuteDraft);
    await seconds.fill(secondDraft);
    expect(await minutes.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(true);
    expect(await seconds.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(true);
    await expect(add).toBeEnabled();
    await add.evaluate((button: HTMLButtonElement) => button.form!.requestSubmit());
    const timer = panel.getByRole('listitem').filter({ hasText: timerName });
    try {
      await expect(timer.locator('.font-mono')).toHaveText(countdown);
      await expect(label).toHaveValue('');
      await expect(minutes).toHaveValue('');
      await expect(seconds).toHaveValue('');
      await timer.getByRole('button', { name: 'Pause', exact: true }).click();
      await timer.getByRole('button', { name: 'Reset', exact: true }).click();
      await expect(timer.locator('.font-mono')).toHaveText(countdown);
      await expect(timer.getByRole('button', { name: 'Start', exact: true })).toBeVisible();
    } finally {
      await timer.getByRole('button', { name: `Dismiss ${timerName}`, exact: true }).click();
    }
    await expect(panel.getByRole('listitem')).toHaveCount(0);
  });
}

test('invalid timer drafts create nothing and recover without losing the label (#1183)', async ({
  page,
}) => {
  const panel = page.getByRole('region', { name: 'Timers', exact: true });
  const minutes = panel.getByLabel('Minutes', { exact: true });
  const seconds = panel.getByLabel('Seconds', { exact: true });
  const label = panel.getByLabel('Timer label', { exact: true });
  const add = panel.getByRole('button', { name: 'Add', exact: true });
  await label.fill('Keep this draft');
  for (const [minuteDraft, secondDraft] of [
    ['', ''],
    ['-1', '20'],
    ['1.5', '0'],
    ['1', '60'],
    ['1', '2.5'],
    ['1', '-1'],
    ['1e308', '0'],
    ['1e306', '0'],
  ] as const) {
    await minutes.fill(minuteDraft);
    await seconds.fill(secondDraft);
    await expect(add).toBeDisabled();
    await add.evaluate((button: HTMLButtonElement) =>
      button.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    );
    await expect(panel.getByRole('listitem')).toHaveCount(0);
    await expect(label).toHaveValue('Keep this draft');
    await expect(minutes).toHaveValue(minuteDraft);
    await expect(seconds).toHaveValue(secondDraft);
  }
  await minutes.fill('2');
  await seconds.fill('');
  await seconds.pressSequentially('e');
  expect(await seconds.evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(true);
  await expect(add).toBeDisabled();
  await label.fill('Keep this invalid draft');
  await expect(add).toBeDisabled();
  await add.evaluate((button: HTMLButtonElement) =>
    button.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  await expect(panel.getByRole('listitem')).toHaveCount(0);
  await expect(label).toHaveValue('Keep this invalid draft');
  await expect(minutes).toHaveValue('2');

  await seconds.fill('0');
  await expect(add).toBeEnabled();
  await add.evaluate((button: HTMLButtonElement) => button.form!.requestSubmit());
  const timer = panel.getByRole('listitem').filter({ hasText: 'Keep this invalid draft' });
  await expect(timer.locator('.font-mono')).toHaveText('2:00');
  await timer.getByRole('button', { name: 'Dismiss Keep this invalid draft', exact: true }).click();
  await expect(panel.getByRole('listitem')).toHaveCount(0);
});
