import { createId } from '@paralleldrive/cuid2';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { gotoSeededRecipe } from './recipe-paths';

test('German nutrient names stay localized in both recipe bases (#1196)', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(60_000);
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error('The nutrition fixture requires the local E2E server.');
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  const seededPath = await gotoSeededRecipe(page);
  expect(seededPath, 'The nutrition regression requires the seeded database').not.toBeNull();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl || !['localhost', '127.0.0.1'].includes(new URL(databaseUrl).hostname)) {
    throw new Error('The nutrition fixture requires a local DATABASE_URL.');
  }

  const sql = postgres(databaseUrl, { max: 1 });
  const recipeId = createId();
  const slug = `bug-1196-${recipeId}`;
  const title = 'Family nutrition fixture';
  const ingredient = 'Family pantry ingredient';
  const ingredientButton = page.getByRole('button', { name: `1 ${ingredient}`, exact: true });

  try {
    const [owner] = await sql<{ id: string; slug: string }[]>`
      select u.id, u.slug
      from users u
      join recipes r on r.author_id = u.id
      where r.id = 'seed_rcp_gravy'
    `;
    if (!owner) throw new Error('The seeded recipe owner is missing.');
    await sql.begin(async (tx) => {
      await tx`
        insert into recipes
          (id, slug, title, author_id, visibility, status, servings, servings_noun,
           calories, fat_grams, saturated_fat_grams, sodium_mg, carbs_grams,
           fiber_grams, sugar_grams, protein_grams)
        values
          (${recipeId}, ${slug}, ${title}, ${owner.id}, 'public', 'published', 4, 'plates',
           501, 12.34, 4.56, 1380, 44.44, 7.89, 0.5, 20.25)
      `;
      await tx`
        insert into recipe_ingredients (id, recipe_id, position, quantity, item)
        values (${createId()}, ${recipeId}, 0, 1, ${ingredient})
      `;
    });

    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'de', url: baseURL }]);
    await page.goto(`/recipes/${owner.slug}/${slug}`);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(ingredientButton).toBeVisible();
    const panel = page.getByRole('region', { name: 'Nährwertangaben', exact: true });
    await expect(panel).toBeVisible();
    const labels = [
      'Kalorien',
      'Fett',
      'Gesättigte Fettsäuren',
      'Natrium',
      'Kohlenhydrate',
      'Ballaststoffe',
      'Zucker gesamt',
      'Eiweiß',
    ];
    await expect(panel.locator('dt')).toHaveText(labels);
    const values = () =>
      panel
        .locator('dd')
        .evaluateAll((nodes) => nodes.map((node) => node.textContent!.replace(/\s+/g, '')));
    const flags = panel.getByRole('list', { name: 'Ernährungshinweise pro Portion' });
    const qualifier = panel.getByText('Ernährungshinweise pro Portion', { exact: true });
    const expectedFlags = ['Hoch Natrium · 60% TB', 'Niedrig Zucker gesamt · 1% TB'];
    await expect(flags.getByRole('listitem')).toHaveText(expectedFlags);
    await expect(qualifier).toBeVisible();
    expect(await values()).toEqual([
      '501kcal',
      '12.3g',
      '4.6g',
      '1,380mg',
      '44.4g',
      '7.9g',
      '0.5g',
      '20.3g',
    ]);
    await test.info().attach('bug-1196-german-per-serving', {
      body: await panel.screenshot(),
      contentType: 'image/png',
    });

    await panel.getByRole('button', { name: 'Ganzes Rezept', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Ganzes Rezept', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(panel.locator('dt')).toHaveText(labels);
    await expect(panel.getByText('Ganzes Rezept · 4 plates', { exact: true })).toBeVisible();
    await expect(flags.getByRole('listitem')).toHaveText(expectedFlags);
    await expect(qualifier).toBeVisible();
    expect(await values()).toEqual([
      '2,004kcal',
      '49.4g',
      '18.2g',
      '5,520mg',
      '177.8g',
      '31.6g',
      '2g',
      '81g',
    ]);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(ingredientButton).toBeVisible();
    await test.info().attach('bug-1196-german-whole-recipe', {
      body: await panel.screenshot(),
      contentType: 'image/png',
    });
  } finally {
    try {
      await sql`delete from recipes where id = ${recipeId}`;
    } finally {
      await sql.end();
    }
  }
});
