import { expect, test } from '@playwright/test';

test.describe.configure({ retries: 0 });
test.use({ locale: 'en-US', serviceWorkers: 'block' });

test('German shared-link metadata follows the Profile language choice (#1226)', async ({
  page,
  baseURL,
}) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error('The shared-link regression requires the local E2E server.');
  }
  await page.setViewportSize({ width: 363, height: 1029 });
  await page.goto('/profile');
  await page.getByRole('button', { name: 'Language', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Deutsch', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');

  const response = await page.goto('/r/bug-1226-invalid-share');
  if (!response) throw new Error('The shared route did not return a response.');
  expect([200, 404]).toContain(response.status());
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(
    page.getByRole('heading', { name: 'Wir konnten diese Seite nicht finden', exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle('Geteiltes Rezept nicht gefunden · Heirloom');
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    'content',
    'Dieser Link zu einem geteilten Rezept ist auf Heirloom nicht verfügbar.',
  );
  const robots = await page
    .locator('meta[name="robots"]')
    .evaluateAll((elements) =>
      elements.map((element) => element.getAttribute('content') ?? '').join(','),
    );
  expect(robots).toMatch(/\bnoindex\b/);
  expect(robots).toMatch(/\bnofollow\b/);
});
