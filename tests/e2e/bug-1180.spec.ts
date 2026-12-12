import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

const boundsMessage =
  'This target needs fewer than 1 or more than 1000 servings. Change the amount to stay within that range.';

async function checkTargetBounds(surface: Page | Locator) {
  const original = surface
    .getByRole('group', { name: 'Measurement system', exact: true })
    .getByRole('button', { name: 'Original', exact: true });
  await original.click();
  await expect(original).toHaveAttribute('aria-pressed', 'true');
  await expect(surface.getByRole('button', { name: /^400\s*g\s*spaghetti\b/ })).toBeVisible();
  await surface.getByRole('button', { name: 'Scale to…', exact: true }).click();
  const amount = surface.getByRole('spinbutton', { name: 'Target amount', exact: true });
  const apply = surface.getByRole('button', { name: 'Apply', exact: true });
  for (const target of ['50', '99.999', '100000.001']) {
    await amount.fill(target);
    await expect(apply).toBeDisabled();
    await expect(amount).toHaveAttribute('aria-invalid', 'true');
    await expect(amount).toHaveAccessibleDescription(boundsMessage);
    await amount.press('Enter');
    await expect(amount).toHaveValue(target);
    await expect(surface.getByRole('button', { name: /^400\s*g\s*spaghetti\b/ })).toBeVisible();
  }
  await amount.fill('150');
  await expect(apply).toBeEnabled();
  await expect(amount).not.toHaveAttribute('aria-invalid', 'true');
  await expect(surface.getByText('≈ ⅜× the recipe, 1½ servings', { exact: true })).toBeVisible();
  await apply.press('Enter');
  await expect(amount).toHaveCount(0);
  await expect(surface.getByRole('button', { name: /^150\s*g\s*spaghetti\b/ })).toBeVisible();

  await surface.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(surface.getByRole('button', { name: /^400\s*g\s*spaghetti\b/ })).toBeVisible();
}

test('bug #1180: detail and Cook reject unsupported targets and honor valid fractional targets', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.goto('/recipes/new');
  const title = `E2E target bounds ${Date.now()}`;
  await page.getByPlaceholder(/Grandma.*Sunday/i).fill(title);
  await page.getByPlaceholder('e.g. All-purpose flour', { exact: true }).fill('spaghetti');
  await page.getByPlaceholder('e.g. 2 or 1 1/2', { exact: true }).fill('400');
  await page.getByPlaceholder('e.g. cups', { exact: true }).fill('g');
  await page.getByPlaceholder(/Whisk the eggs and sugar/).fill('Cook the spaghetti.');
  try {
    await page.getByRole('button', { name: 'Save recipe', exact: true }).click();
    await expect(page).toHaveURL(/\/recipes\/home-cook\/[^/]+$/);
    const recipePath = new URL(page.url()).pathname;
    await checkTargetBounds(page);

    await page.goto(`${recipePath}/cook`);
    await checkTargetBounds(page);
    await page.getByTestId('cook-mode-start').click();
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'Ingredients list and recipe scaling', exact: true })
      .click();
    await checkTargetBounds(page.getByRole('dialog'));
  } finally {
    if (process.env.RECIPE_CREATE_CI_DIAGNOSTICS === '1') {
      await retainCreateFixtureKey(testInfo, title);
    }
  }
});

export async function retainCreateFixtureKey(
  testInfo: Pick<TestInfo, 'attach' | 'annotations' | 'workerIndex' | 'retry'>,
  title: string,
) {
  if (process.env.RECIPE_CREATE_CI_DIAGNOSTICS !== '1') return;
  const unavailable = (
    reason: 'venue_unavailable' | 'invalid_key' | 'invalid_receipt' | 'capped' | 'capture_error',
  ) => {
    try {
      testInfo.annotations.push({ type: 'recipe-create-ci-key-unavailable', description: reason });
    } catch {
      try {
        console.error('CI fixture-key availability reporting is unavailable.');
      } catch {
        // A failed reporting channel must not change the original journey.
      }
    }
  };
  try {
    const declaration = (name: string): string | undefined => {
      const property = Object.getOwnPropertyDescriptor(process.env, name);
      return property && 'value' in property && typeof property.value === 'string'
        ? property.value
        : undefined;
    };
    if (
      process.env.GITHUB_ACTIONS !== 'true' ||
      process.env.CI !== 'true' ||
      process.env.GITHUB_JOB !== 'e2e' ||
      process.env.E2E_DISPOSABLE_DATABASE !== '1' ||
      process.env.E2E_IDENTITY_SELECTOR !== '1' ||
      declaration('NEXT_PUBLIC_DEV_AUTH_BYPASS') !== '1' ||
      process.env.SKIP_ENV_VALIDATION !== '1' ||
      declaration('NEXT_PUBLIC_APP_URL') !== 'http://localhost:3000' ||
      process.env.VERCEL !== undefined ||
      process.env.VERCEL_ENV !== undefined
    ) {
      unavailable('venue_unavailable');
      return;
    }
    const match = title.length === 31 ? /^E2E target bounds ([1-9][0-9]{12})$/.exec(title) : null;
    if (!match) {
      unavailable('invalid_key');
      return;
    }
    const receipt = {
      schema: 1,
      fixture: 1180,
      fixture_nonce: Number(match[1]),
      worker: testInfo.workerIndex,
      retry: testInfo.retry,
      save: 1,
    };
    const valid =
      Object.keys(receipt).length === 6 &&
      Object.values(receipt).every(Number.isSafeInteger) &&
      receipt.schema === 1 &&
      receipt.fixture === 1180 &&
      receipt.save === 1 &&
      receipt.fixture_nonce === Number(title.slice(18)) &&
      receipt.fixture_nonce >= 1000000000000 &&
      receipt.fixture_nonce <= 9999999999999 &&
      receipt.worker >= 0 &&
      receipt.worker <= 65535 &&
      receipt.retry >= 0 &&
      receipt.retry <= 2;
    if (!valid) {
      unavailable('invalid_receipt');
      return;
    }
    const body = Buffer.from(JSON.stringify(receipt), 'utf8');
    if (body.byteLength > 512) {
      unavailable('capped');
      return;
    }
    await testInfo.attach('recipe-create-ci-fixture-key', {
      body,
      contentType: 'application/json',
    });
  } catch {
    unavailable('capture_error');
  }
}
