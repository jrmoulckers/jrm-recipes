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
  let primaryFailed = false;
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
  } catch (error) {
    primaryFailed = true;
    throw error;
  } finally {
    if (process.env.RECIPE_CREATE_CI_DIAGNOSTICS === '1') {
      try {
        await retainCreateFixtureKey(testInfo, title);
      } catch (error) {
        if (!primaryFailed) throw error;
        console.error('CI fixture-key receipt failed; preserving the original test failure.');
      }
    }
  }
});

async function retainCreateFixtureKey(testInfo: TestInfo, title: string) {
  const declaration = (name: string) => Object.getOwnPropertyDescriptor(process.env, name)?.value;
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
    throw new Error('CI fixture-key receipt requires the owned synthetic venue.');
  }

  await test.step('CI #1312 receipt binds the existing Save key', async () => {
    const match = title.length === 31 ? /^E2E target bounds ([1-9][0-9]{12})$/.exec(title) : null;
    if (!match) throw new Error('CI fixture-key grammar is unavailable.');
    const expected = {
      schema: 1,
      fixture: 1180,
      fixture_nonce: Number(title.slice(18)),
      worker: testInfo.workerIndex,
      retry: testInfo.retry,
      save: 1,
    };
    const receipt = { ...expected, fixture_nonce: Number(match[1]) };
    const valid =
      Object.values(expected).every(Number.isSafeInteger) &&
      expected.fixture_nonce >= 1000000000000 &&
      expected.fixture_nonce <= 9999999999999 &&
      expected.worker >= 0 &&
      expected.worker <= 65535 &&
      expected.retry >= 0 &&
      expected.retry <= 2;
    expect(valid, 'CI #1312 receipt has bounded numeric fields').toBe(true);
    const keys = Object.keys(expected) as (keyof typeof expected)[];
    const select = (candidates: readonly unknown[]) => {
      if (candidates.length !== 1) return;
      const candidate = candidates[0];
      if (
        typeof candidate !== 'object' ||
        candidate === null ||
        Reflect.ownKeys(candidate).length !== keys.length
      ) {
        return;
      }
      for (const key of keys) {
        const property = Object.getOwnPropertyDescriptor(candidate, key);
        if (!property || !('value' in property) || property.value !== expected[key]) return;
      }
      return expected;
    };
    const selected = select([receipt]);
    expect(Boolean(selected), 'CI #1312 receipt matches the existing Save key').toBe(true);
    const other = expected.fixture_nonce === 1000000000000 ? 1000000000001 : 1000000000000;
    expect(
      select([{ ...receipt, fixture_nonce: other }]),
      'CI #1312 rejects a substituted Save key',
    ).toBeUndefined();
    const missing = Object.fromEntries(
      Object.entries(receipt).filter(([key]) => key !== 'fixture_nonce'),
    );
    expect(select([missing]), 'CI #1312 rejects a missing Save key').toBeUndefined();
    expect(select([receipt, receipt]), 'CI #1312 rejects duplicate key receipts').toBeUndefined();
    if (!selected) throw new Error('CI fixture-key receipt is unavailable.');
    const body = Buffer.from(JSON.stringify(selected), 'utf8');
    expect(body.byteLength <= 512, 'CI #1312 receipt is at most 512 UTF-8 bytes').toBe(true);
    await testInfo.attach('recipe-create-ci-fixture-key', { body, contentType: 'application/json' });
  });
}
