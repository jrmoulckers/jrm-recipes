import { expect, test } from '@playwright/test';

// Matches the test-only selector used by bug-1209.spec.ts.
const DEV_IDENTITY_COOKIE = 'heirloom_dev_identity';
const GUEST_IDENTITY = 'e2e_signed_out';

test.beforeEach(async ({ baseURL, context }) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error('The guided draft regression requires the local E2E server.');
  }
  if (process.env.E2E_IDENTITY_SELECTOR !== '1') {
    throw new Error('The guided draft regression requires E2E_IDENTITY_SELECTOR=1.');
  }
  if (!process.env.DATABASE_URL) {
    throw new Error('The guided draft regression requires a seeded E2E DATABASE_URL.');
  }
  await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: baseURL }]);
});

test('signed-out guided entry truthfully describes unsaved progress after typing (#1192)', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([{ name: DEV_IDENTITY_COOKIE, value: GUEST_IDENTITY, url: baseURL! }]);
  await page.setViewportSize({ width: 363, height: 1029 });
  const actionRequests: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.headers()['next-action']) {
      actionRequests.push(request.url());
    }
  });
  await page.goto('/recipes/new?flow=full');
  const importer = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Import a recipe', exact: true }),
  });
  await expect(importer.getByRole('status')).toContainText('Sign in to import');
  await page.goto('/recipes/new?flow=guided');
  const anonymousDescription = page.getByText(
    "Your progress isn't saved on this device while you're signed out. Keep this tab open to continue working.",
    { exact: true },
  );
  const ownerDescription = page.getByText(
    'Take your time. Your progress is saved on this device.',
    { exact: true },
  );
  await expect(ownerDescription).toHaveCount(0);
  await expect(anonymousDescription).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Unfinished step-by-step recipe', exact: true }),
  ).toHaveCount(0);
  await page.getByLabel('Recipe name').fill('Bug 1192 unsaved guest draft');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByLabel('Recipe name')).toHaveValue('Bug 1192 unsaved guest draft');
  await expect(anonymousDescription).toBeVisible();
  await expect(ownerDescription).toHaveCount(0);
  expect(actionRequests).toEqual([]);
  await test.info().attach('bug-1192-signed-out-truthful-assurance', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });
  await page.getByLabel('Recipe name').clear();
  await page.getByRole('button', { name: 'Back to recipes', exact: true }).click();
  await expect(page).toHaveURL(/\/recipes$/);
});

test('owner-backed guided entry retains its save assurance and device draft (#1192)', async ({
  page,
  context,
}) => {
  await context.clearCookies({ name: DEV_IDENTITY_COOKIE });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/recipes/new?flow=guided');
  await expect(page.locator('header').getByText('HC', { exact: true })).toBeVisible();

  // The existing dev bypass supplies an owner, not an anonymous session.
  await expect(
    page.getByText('Take your time. Your progress is saved on this device.', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Your progress isn't saved on this device while you're signed out. Keep this tab open to continue working.",
      { exact: true },
    ),
  ).toHaveCount(0);
  await page.getByLabel('Recipe name').fill('Bug 1192 local draft');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByLabel('Recipe name')).toHaveValue('Bug 1192 local draft');

  await page.getByRole('button', { name: 'Back to recipes', exact: true }).click();
  await page.getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(page).toHaveURL(/\/recipes$/);
  await page.goto('/recipes/new?flow=guided');
  await expect(
    page.getByRole('region', { name: 'Unfinished step-by-step recipe', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByLabel('Recipe name')).toHaveValue('Bug 1192 local draft');

  await test.info().attach('bug-1192-owner-backed-guided-draft', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });
  await page.getByLabel('Recipe name').clear();
  await page.getByRole('button', { name: 'Back to recipes', exact: true }).click();
  await expect(page).toHaveURL(/\/recipes$/);
});
