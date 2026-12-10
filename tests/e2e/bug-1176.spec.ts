import { createId } from '@paralleldrive/cuid2';
import { expect, test as base, type Page } from '@playwright/test';
import postgres from 'postgres';

import { gotoSeededRecipe } from './recipe-paths';

const cookName = 'Navigation fixture cook';
const recipeTitle = 'Navigation regression recipe';

const test = base.extend<{ profilePath: string }>({
  profilePath: async ({ baseURL }, provideProfilePath) => {
    if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
      throw new Error('The navigation regression requires the local E2E server.');
    }
    const databaseUrl = process.env.DATABASE_URL;
    if (
      process.env.E2E_DISPOSABLE_DATABASE !== '1' ||
      !databaseUrl ||
      !['localhost', '127.0.0.1'].includes(new URL(databaseUrl).hostname)
    ) {
      throw new Error('The navigation fixture requires a disposable local E2E DATABASE_URL.');
    }
    const sql = postgres(databaseUrl, { max: 1 });
    const cookId = createId();
    const recipeId = createId();
    const handle = `cookbook-${cookId}`;

    try {
      await sql.begin(async (tx) => {
        await tx`
          insert into users (id, name, handle, slug, public_activity_opt_in)
          values (${cookId}, ${cookName}, ${handle}, ${handle}, true)
        `;
        await tx`
          insert into recipes (id, slug, title, author_id, visibility, status)
          values (${recipeId}, 'print', ${recipeTitle}, ${cookId}, 'public', 'published')
        `;
      });
      await provideProfilePath(`/cooks/${handle}`);
    } finally {
      try {
        await sql`delete from recipes where id = ${recipeId} and author_id = ${cookId}`;
        await sql`delete from users where id = ${cookId} and handle = ${handle}`;
      } finally {
        await sql.end();
      }
    }
  },
});

async function expectBottomTabs(page: Page) {
  const nav = page.getByRole('navigation', { name: 'Primary mobile', exact: true });
  await expect(nav).toBeVisible();
  const links = nav.getByRole('link');
  await expect(links).toHaveCount(5);
  for (const [index, href] of ['/', '/recipes', '/plan', '/shopping', '/profile'].entries()) {
    await expect(links.nth(index)).toHaveAttribute('href', href);
  }
  for (const name of ['Home', 'Recipes', 'Plan', 'Shopping']) {
    await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
  }
  await expect(nav.getByRole('link', { name: /Profile$/ })).toBeVisible();
  return nav;
}

for (const width of [1194, 739]) {
  test(`bug-1176: ordinary cook routes retain bottom tabs at ${width}px`, async ({
    page,
    profilePath,
  }) => {
    await page.setViewportSize({ width, height: 1030 });
    await page.goto('/pricing');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const nav = await expectBottomTabs(page);
    await nav.getByRole('link', { name: 'Recipes', exact: true }).click();
    await expect(page).toHaveURL(/\/recipes$/);
    await expectBottomTabs(page);

    await page.goto(profilePath);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(cookName);
    await expectBottomTabs(page);

    // A document reload would reset this marker; the bottom tabs must update in
    // the persistent app shell rather than only on a fresh page load.
    await page.evaluate(() => {
      document.documentElement.dataset.navigationRegression = '1176';
    });
    for (const name of ['Followers', 'Following']) {
      await page.locator('main').getByRole('link', { name: new RegExp(name, 'i') }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
      await expectBottomTabs(page);
      await page.getByRole('link', { name: cookName, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(cookName);
      await expectBottomTabs(page);
    }
    await page.locator('main').getByRole('link', { name: recipeTitle, exact: true }).click();
    await expect(page).toHaveURL(/\/recipes\/cookbook-[^/]+\/print$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(recipeTitle);
    await expectBottomTabs(page);
    await page.locator('main').getByRole('link', { name: cookName, exact: true }).click();
    await expect(page).toHaveURL(profilePath);
    await expectBottomTabs(page);
    await nav.getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL('/');
    await expectBottomTabs(page);
    await page.goBack();
    await expect(page).toHaveURL(profilePath);
    await expectBottomTabs(page);
    await expect(page.locator('html')).toHaveAttribute('data-navigation-regression', '1176');

    await page.goto('/recipes/cook-with');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectBottomTabs(page);
  });
}

test('bug-1176: genuine recipe Cook Mode and print pages remain focused', async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 1030 });
  const recipePath = await gotoSeededRecipe(page);
  expect(recipePath, 'This regression requires the existing CI-seeded recipe').not.toBeNull();
  await expectBottomTabs(page);

  await page.goto(`${recipePath}/cook`);
  await expect(
    page.getByTestId('cook-mode-start').or(page.locator('#current-step-title')).first(),
  ).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary mobile', exact: true })).toHaveCount(0);

  await page.goto(`${recipePath}/print`);
  await expect(page.getByRole('heading', { name: /ingredients/i })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary mobile', exact: true })).toHaveCount(0);
  await page.goBack();
  await page.goBack();
  await expectBottomTabs(page);
});
