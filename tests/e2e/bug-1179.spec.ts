import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1194, height: 1030 } });

const pantry = [
  'spaghetti',
  'eggs',
  'parmesan',
  'pancetta',
  'salt',
  'pepper',
  'flour',
  'milk',
  'butter',
  'rice',
  'chicken',
  'spinach',
  'tomatoes',
  'onion',
  'garlic',
];

test('bug #1179: capacity preserves rejected drafts, consistent URLs and recoverable feedback', async ({
  page,
  context,
}) => {
  const belowLimit = pantry.filter((item) => item !== 'rice');
  await page.goto(`/recipes/cook-with?${new URLSearchParams({ have: belowLimit.join(',') })}`);
  const input = page.getByRole('textbox', { name: 'Add an ingredient you have' });
  const chips = page.getByRole('button', { name: /^Remove / });
  await expect(chips).toHaveCount(14);
  await input.pressSequentially('rice');
  await expect(input).toHaveJSProperty('defaultValue', 'rice');
  await input.press('Enter');
  const accepted = belowLimit.concat('rice');
  await expect(page).toHaveURL((url) => url.searchParams.get('have') === accepted.join(','));
  await expect(chips).toHaveCount(15);
  await expect(input).toHaveValue('');
  const fullUrl = page.url();
  await input.pressSequentially('olive oil');
  await input.press('Enter');
  await expect(input, 'the rejected sixteenth ingredient must remain editable').toHaveValue(
    'olive oil',
  );
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveAccessibleDescription(/15 ingredients.*Remove an ingredient/i);
  await input.press('Enter');
  await input.press('Tab');
  await expect(input).toHaveValue('olive oil');
  await expect(page).toHaveURL(fullUrl);
  await expect(chips).toHaveCount(15);
  await expect(page.getByRole('button', { name: 'Remove olive oil', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Remove rice', exact: true }).click();
  await expect(chips).toHaveCount(14);
  await expect(page).toHaveURL((url) => url.searchParams.get('have') === belowLimit.join(','));
  await expect(input).toHaveValue('olive oil');
  await input.press('Enter');
  await expect(page).toHaveURL(
    (url) => url.searchParams.get('have') === belowLimit.concat('olive oil').join(','),
  );
  await expect(input).toHaveValue('');
  await expect(chips).toHaveCount(15);
  await expect(page.getByRole('button', { name: 'Remove olive oil', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove rice', exact: true })).toHaveCount(0);

  const fresh = await context.newPage();
  try {
    await fresh.goto(page.url());
    await expect(fresh.getByRole('button', { name: /^Remove / })).toHaveCount(15);
    await expect(fresh.getByRole('button', { name: 'Remove olive oil' })).toBeVisible();
  } finally {
    await fresh.close();
  }
  await input.pressSequentially('lemon');
  await input.press('Enter');
  await expect(input).toHaveValue('lemon');
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(page).toHaveURL((url) => !url.searchParams.has('have'));
  await expect(input).toHaveValue('');
  await expect(chips).toHaveCount(0);
  await input.pressSequentially('lemon');
  await input.press(',');
  await expect(page).toHaveURL((url) => url.searchParams.get('have') === 'lemon');
  await expect(page.getByRole('button', { name: 'Remove lemon', exact: true })).toBeVisible();
});

test('bug #1179: overflowing batch from an empty pantry retains its tail', async ({
  page,
  context,
}) => {
  await page.goto('/recipes/cook-with');
  const input = page.getByRole('textbox', { name: 'Add an ingredient you have' });
  const batch = pantry.concat('olive oil', 'lemon', 'OLIVE OIL', '', 'EGGS').join(', ');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((text) => navigator.clipboard.writeText(text), batch);
  await input.focus();
  await input.press('ControlOrMeta+V');
  await expect(input).toHaveValue(batch);
  await expect(input).toHaveJSProperty('defaultValue', batch);
  await input.press(',');
  await expect(page).toHaveURL((url) => url.searchParams.get('have') === pantry.join(','));
  await expect(input).toHaveValue('olive oil, lemon');
  await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(15);
  await input.press('Enter');
  await input.press('Tab');
  await expect(input).toHaveValue('olive oil, lemon');
  await expect(page).toHaveURL((url) => url.searchParams.get('have') === pantry.join(','));
});
