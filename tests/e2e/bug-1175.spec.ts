import { expect, test } from '@playwright/test';

import { gotoSeededRecipe } from './recipe-paths';

test.describe.configure({ retries: 0 });
test.use({
  viewport: { width: 1194, height: 1030 },
  serviceWorkers: 'block',
  trace: 'on',
});

test.beforeEach(async ({ page }) => {
  const path = await gotoSeededRecipe(page);
  expect(path, 'This regression requires the existing seeded E2E database').not.toBeNull();
  await page.getByRole('tab', { name: 'Timeline', exact: true }).click();
  const comparison = page.getByRole('region', { name: 'Compare recipe versions' });
  await expect(comparison).toBeVisible();
  const from = comparison.getByRole('combobox', { name: 'Compare from version' });
  await from.click();
  await page.getByRole('option', { name: 'v1 · Created', exact: true }).click();
  await expect(from).toContainText('v1 · Created');
});

for (const side of ['from', 'to']) {
  test(`bug #1175: changing ${side} removes the previous comparison until Compare is pressed`, async ({
    page,
  }) => {
    const comparison = page.getByRole('region', { name: 'Compare recipe versions' });
    const result = comparison.locator('[aria-live="polite"]');
    const button = comparison.getByRole('button', { name: 'Compare', exact: true });
    await button.click();
    await expect(result).toBeVisible();
    await expect(button).toBeEnabled();
    const selection = comparison.getByRole('combobox', { name: `Compare ${side} version` });
    await selection.click();
    await page
      .getByRole('option', {
        name: side === 'from' ? 'Current recipe' : 'v1 · Created',
        exact: true,
      })
      .click();
    await expect(result).toHaveCount(0);
    await expect(selection).toContainText(side === 'from' ? 'Current recipe' : 'v1 · Created');
    await button.click();
    await expect(result.getByText('No differences', { exact: true })).toBeVisible();
    await expect(
      result.getByText('These two versions are identical.', { exact: true }),
    ).toBeVisible();
  });
}

test('bug #1175: a late response cannot restore a comparison after changing away and back', async ({
  page,
}) => {
  const comparison = page.getByRole('region', { name: 'Compare recipe versions' });
  const result = comparison.locator('[aria-live="polite"]');
  const button = comparison.getByRole('button', { name: 'Compare', exact: true });
  const selection = comparison.getByRole('combobox', { name: 'Compare from version' });
  let release!: () => void;
  let responseReady = false;
  let requests = 0;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/recipes/**', async (route) => {
    if (route.request().method() !== 'POST' || !route.request().headers()['next-action']) {
      await route.continue();
      return;
    }
    requests += 1;
    const response = await route.fetch();
    responseReady = true;
    await gate;
    await route.fulfill({ response });
  });
  try {
    await button.click();
    await expect.poll(() => responseReady).toBe(true);
    await expect(button).toBeDisabled();
    await selection.click();
    await page.getByRole('option', { name: 'Current recipe', exact: true }).click();
    await selection.focus();
    await selection.press('ArrowDown');
    await page.getByRole('option', { name: 'v1 · Created', exact: true }).click();
    release();
    await expect(button).toBeEnabled();
    await expect(selection).toContainText('v1 · Created');
    await expect(result).toHaveCount(0);
    expect(requests).toBe(1);
    await button.click();
    await expect(result).toBeVisible();
    expect(requests).toBe(2);
  } finally {
    release();
  }
});
