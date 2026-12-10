import { expect, test } from '@playwright/test';

for (const label of ['Prep (min)', 'Cook (min)', 'Rest / Inactive Time']) {
  test(`floating summary interprets exponent-form ${label} without saving (#1191)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1194, height: 1030 });
    await page.goto('/recipes/new');
    const summary = page.locator('span', { hasText: /^New recipe$/ }).locator('..');
    await expect(summary).toBeVisible();
    const input = page.getByLabel(label, { exact: true });

    for (const [value, expected] of [
      ['15', '15 min'],
      ['1e2', '1 hr 40 min'],
      ['100', '1 hr 40 min'],
      ['', null],
      ['0', null],
      ['12oops', null],
      ['1e', null],
    ] as const) {
      await input.fill(value);
      await expect(input).toHaveValue(value);
      if (expected === null) {
        await expect(summary.getByText(/\b(?:hr|min)\b/)).toHaveCount(0);
      } else {
        await expect(summary.getByText(expected, { exact: true })).toBeVisible();
      }
    }

    await input.fill('');
    await expect(page).toHaveURL(/\/recipes\/new$/);
  });
}

test('floating summary totals mixed duration fields without saving (#1191)', async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 1030 });
  await page.goto('/recipes/new');
  const summary = page.locator('span', { hasText: /^New recipe$/ }).locator('..');
  await expect(summary).toBeVisible();
  const prep = page.getByLabel('Prep (min)', { exact: true });
  const cook = page.getByLabel('Cook (min)', { exact: true });
  const rest = page.getByLabel('Rest / Inactive Time', { exact: true });

  await prep.fill('1e2');
  await cook.fill('20');
  await rest.fill('5');
  await expect(summary.getByText('2 hr 5 min', { exact: true })).toBeVisible();

  await prep.fill('100');
  await expect(summary.getByText('2 hr 5 min', { exact: true })).toBeVisible();
  await cook.fill('2e1');
  await expect(summary.getByText('2 hr 5 min', { exact: true })).toBeVisible();
  await cook.fill('20oops');
  await expect(summary.getByText('1 hr 45 min', { exact: true })).toBeVisible();
  await prep.fill('');
  await cook.fill('');
  await rest.fill('');
  await expect(summary.getByText(/\b(?:hr|min)\b/)).toHaveCount(0);
  await expect(page).toHaveURL(/\/recipes\/new$/);
});
