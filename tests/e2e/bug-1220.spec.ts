import { expect, test } from '@playwright/test';

test('ordinary editor retains malformed quantities with correction feedback before Preview (#1220)', async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error('The quantity regression requires the local E2E server.');
  }
  await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: baseURL }]);
  await page.setViewportSize({ width: 363, height: 1029 });
  await page.goto('/recipes/new');
  await expect(page.locator('span').filter({ hasText: /^New recipe$/ })).toBeVisible();
  const ingredient = page.getByRole('textbox', { name: 'Ingredient', exact: true }).first();
  await ingredient.fill('Bug loop flour control');
  const quantity = page.getByRole('textbox', { name: 'Quantity', exact: true }).first();
  const preview = page.getByRole('button', { name: 'Preview', exact: true });
  const edit = page.getByRole('button', { name: 'Edit', exact: true });
  const feedback = 'Enter a valid number or fraction, or leave the quantity blank.';
  const notice = 'A preview of how this recipe will appear to cooks. Nothing is saved yet.';
  const previewIngredient = page
    .getByRole('listitem')
    .filter({ hasText: 'Bug loop flour control' });

  await quantity.fill('1 1/2');
  await preview.click();
  await expect(previewIngredient).toHaveCount(1);
  await expect(previewIngredient).toContainText('1½');
  await edit.click();
  await expect(quantity).toHaveValue('1 1/2');

  await quantity.fill('1..2');
  await preview.click();

  await expect(edit, 'Malformed nonblank quantity must not enter Preview').toHaveAttribute(
    'data-state',
    'on',
  );
  await expect(quantity).toHaveValue('1..2');
  await expect(quantity).toHaveAttribute('aria-invalid', 'true');
  await expect(quantity).toHaveAccessibleDescription(feedback);
  const errorId = await quantity.getAttribute('aria-describedby');
  expect(errorId).toBeTruthy();
  await expect(page.locator(`[id="${errorId}"]`)).toBeVisible();
  await expect(quantity).toBeFocused();
  await expect(edit).toHaveAttribute('data-state', 'on');
  await expect(page.getByText(notice, { exact: true })).toHaveCount(0);
  await test.info().attach('bug-1220-malformed-quantity-feedback', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });

  await quantity.fill('1 1/2');
  await expect(quantity).not.toHaveAttribute('aria-invalid');
  await expect(quantity).not.toHaveAttribute('aria-describedby');
  await preview.click();
  await expect(page.getByText(notice, { exact: true })).toBeVisible();
  await expect(previewIngredient).toHaveCount(1);
  await expect(previewIngredient).toContainText('1½');
  await edit.click();
  await expect(quantity).toHaveValue('1 1/2');

  await page.getByRole('button', { name: 'More options', exact: true }).first().click();
  const upper = page.getByRole('textbox', { name: 'Max quantity', exact: true }).first();
  await upper.fill('2..3');
  await preview.click();
  await expect(upper).toHaveValue('2..3');
  await expect(upper).toHaveAttribute('aria-invalid', 'true');
  await expect(upper).toHaveAccessibleDescription(feedback);
  await expect(upper).toBeFocused();
  await expect(edit).toHaveAttribute('data-state', 'on');
  await upper.fill('2 1/2');
  await expect(upper).not.toHaveAttribute('aria-invalid');
  await expect(upper).not.toHaveAttribute('aria-describedby');
  await preview.click();
  await expect(previewIngredient).toContainText('1½–2½');
  await edit.click();
  await expect(upper).toHaveValue('2 1/2');

  for (const [lower, maximum, expected] of [
    ['0', '0', '0–0'],
    ['1.25', '2.75', '1¼–2¾'],
  ] as const) {
    await quantity.fill(lower);
    await upper.fill(maximum);
    await preview.click();
    await expect(previewIngredient).toContainText(expected);
    await edit.click();
    await expect(quantity).toHaveValue(lower);
    await expect(upper).toHaveValue(maximum);
  }

  await upper.fill('');
  await quantity.fill('');
  await preview.click();
  await expect(previewIngredient).toHaveText('Bug loop flour control');
  await edit.click();
  await expect(quantity).toHaveValue('');
  await expect(quantity).not.toHaveAttribute('aria-invalid');
  await expect(upper).toHaveValue('');
});
