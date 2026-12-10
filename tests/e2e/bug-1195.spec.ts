import { expect, test } from '@playwright/test';

import { LOCALE_COOKIE } from '../../src/config/i18n';

test.use({ viewport: { width: 1280, height: 720 } });

test('bug #1195: filter purpose names survive real selections from the 15-minute quick pick', async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL) throw new Error('The filter naming regression requires the local E2E server.');
  await context.addCookies([{ name: LOCALE_COOKIE, value: 'en', url: baseURL }]);
  await page.goto('/recipes');
  await page.getByRole('button', { name: '≤15 min', exact: true }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/recipes' &&
      url.searchParams.size === 2 &&
      url.searchParams.get('maxTime') === '15' &&
      url.searchParams.get('sort') === 'quickest',
  );
  const updating = page.getByRole('status', { name: /^Updating results/ });
  await expect(updating).toHaveCount(0);
  const resultLinks = page.getByRole('main').locator('a[aria-labelledby]');
  const resultHeading = page.getByRole('heading', { name: /^(?:Results|No matches)$/ });
  await expect(resultHeading).toBeVisible();
  const originalHeading = await resultHeading.innerText();
  const originalResults = await resultLinks.evaluateAll((links) =>
    links.map((link) => link.getAttribute('href')),
  );
  const originalURL = page.url();
  const filters = page.getByRole('button', { name: /^Filters(?:\s*\d+)?$/ });
  if ((await filters.getAttribute('aria-expanded')) === 'true') await filters.click();
  await expect(filters).toHaveAttribute('aria-expanded', 'false');
  await filters.click();
  await expect(filters).toHaveAttribute('aria-expanded', 'true');
  await expect(page).toHaveURL(originalURL);
  await expect(resultHeading).toHaveText(originalHeading);
  expect(
    await resultLinks.evaluateAll((links) => links.map((link) => link.getAttribute('href'))),
  ).toEqual(originalResults);

  const fieldNames = ['Difficulty', 'Max time', 'Min protein', 'Max calories', 'Max carbs'];
  for (const name of fieldNames) {
    await expect(page.getByRole('combobox', { name, exact: true })).toBeVisible();
  }
  for (const name of ['Min protein', 'Max calories', 'Max carbs']) {
    await expect(page.getByRole('combobox', { name, exact: true })).toHaveText('Any amount');
  }
  await expect(page.getByRole('combobox', { name: 'Sort', exact: true })).toHaveText('Quickest');
  await expect(page.getByRole('searchbox', { name: 'Search recipes', exact: true })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Filter by ingredient', exact: true })).toBeVisible();

  const selections = [
    { name: 'Difficulty', option: 'Easy', key: 'difficulty', value: 'easy' },
    { name: 'Min protein', option: '20 g or more', key: 'minProtein', value: '20' },
    { name: 'Max calories', option: '400 kcal or less', key: 'maxCalories', value: '400' },
    { name: 'Max carbs', option: '30 g or less', key: 'maxCarbs', value: '30' },
    { name: 'Max time', option: '30 min or less', key: 'maxTime', value: '30' },
  ];
  const expectedParams = new URLSearchParams('maxTime=15&sort=quickest');
  for (const selection of selections) {
    const selector = page.getByRole('combobox', { name: selection.name, exact: true });
    await selector.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('option', { name: selection.option, exact: true }).click();
    expectedParams.set(selection.key, selection.value);
    await expect(page).toHaveURL((url) => {
      const actual = [...url.searchParams].sort();
      const expected = [...expectedParams].sort();
      return url.pathname === '/recipes' && JSON.stringify(actual) === JSON.stringify(expected);
    });
    await expect(updating).toHaveCount(0);
    await expect(resultHeading).toBeVisible();
    await expect(selector).toHaveText(selection.option);
    await expect(selector).toBeFocused();
    for (const name of fieldNames) {
      await expect(page.getByRole('combobox', { name, exact: true })).toBeVisible();
    }
  }

  const selectedURL = page.url();
  const selectedHeading = await resultHeading.innerText();
  const selectedResults = await resultLinks.evaluateAll((links) =>
    links.map((link) => link.getAttribute('href')),
  );
  await page.reload();
  await expect(page).toHaveURL(selectedURL);
  await expect(resultHeading).toHaveText(selectedHeading);
  await expect
    .poll(() => resultLinks.evaluateAll((links) => links.map((link) => link.getAttribute('href'))))
    .toEqual(selectedResults);
  for (const selection of selections) {
    await expect(page.getByRole('combobox', { name: selection.name, exact: true })).toHaveText(
      selection.option,
    );
  }
  await expect(page.getByRole('combobox', { name: 'Sort', exact: true })).toHaveText('Quickest');
});
