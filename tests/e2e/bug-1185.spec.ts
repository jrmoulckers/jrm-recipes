import { createId } from '@paralleldrive/cuid2';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import arMessages from '../../src/messages/ar.json' with { type: 'json' };
import deMessages from '../../src/messages/de.json' with { type: 'json' };
import enMessages from '../../src/messages/en.json' with { type: 'json' };
import esMessages from '../../src/messages/es.json' with { type: 'json' };
import { gotoSeededRecipe } from './recipe-paths';

for (const { locale, messages } of [
  { locale: 'en', messages: enMessages },
  { locale: 'es', messages: esMessages },
  { locale: 'de', messages: deMessages },
  { locale: 'ar', messages: arMessages },
] as const) {
  for (const viewport of [
    { width: 1194, height: 1030 },
    { width: 390, height: 844 },
  ]) {
    test(`visible dietary badge basis survives table toggles (${locale}, ${viewport.width}px, #1185)`, async ({
      page,
      context,
      baseURL,
    }) => {
      test.setTimeout(60_000);
      if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
        throw new Error('The dietary badge regression requires the local E2E server.');
      }
      const databaseUrl = process.env.DATABASE_URL;
      if (!databaseUrl || !['localhost', '127.0.0.1'].includes(new URL(databaseUrl).hostname)) {
        throw new Error('The dietary badge fixture requires a local DATABASE_URL.');
      }
      const seededPath = await gotoSeededRecipe(page);
      expect(
        seededPath,
        'The dietary badge regression requires the seeded database',
      ).not.toBeNull();
      const sql = postgres(databaseUrl, { max: 1 });
      const recipeId = createId();
      const slug = `bug-1185-${recipeId}`;
      const copy = messages.nutritionPanel;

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
              (id, slug, title, author_id, visibility, status, servings, sodium_mg, sugar_grams)
            values
              (${recipeId}, ${slug}, 'Dietary badge basis fixture', ${owner.id},
               'public', 'published', 4, 874, 2)
          `;
          await tx`
            insert into recipe_ingredients (id, recipe_id, position, item)
            values (${createId()}, ${recipeId}, 0, 'Water')
          `;
        });

        await page.setViewportSize(viewport);
        await context.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: baseURL }]);
        await page.goto(`/recipes/${owner.slug}/${slug}`);
        await page.reload();
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        const panel = page.getByRole('region', { name: copy.aria, exact: true });
        const flags = panel.getByRole('list', { name: copy.flagsAria, exact: true });
        const qualifier = panel.getByText(copy.flagsAria, { exact: true });
        const amounts = panel.getByRole('definition');

        const assertBadges = async () => {
          await expect(
            qualifier,
            'Dietary badges need visible per-serving context outside the table toggle (#1185)',
          ).toBeVisible();
          await expect(flags.getByRole('listitem')).toHaveCount(2);
          await expect(flags.getByRole('listitem').nth(0)).toContainText('38%');
          await expect(flags.getByRole('listitem').nth(1)).toContainText('4%');
        };

        await test.step('1. Per serving shows visible badge context and unscaled amounts', async () => {
          await expect(panel).toBeVisible();
          await expect(
            panel.getByRole('button', { name: copy.perServing, exact: true }),
          ).toHaveAttribute('aria-pressed', 'true');
          await assertBadges();
          await expect(panel.getByText(copy.amountsPerServing, { exact: true })).toBeVisible();
          await expect(amounts).toHaveCount(2);
          await expect(amounts.nth(0)).toHaveText('874mg');
          await expect(amounts.nth(1)).toHaveText('2g');
        });
        const initialFlags = await flags.getByRole('listitem').allTextContents();

        await test.step('2. Whole recipe scales only the table, not the badges or qualifier', async () => {
          const whole = panel.getByRole('button', { name: copy.wholeRecipe, exact: true });
          await whole.focus();
          await page.keyboard.press('Enter');
          await expect(whole).toHaveAttribute('aria-pressed', 'true');
          await assertBadges();
          await expect(flags.getByRole('listitem')).toHaveText(initialFlags);
          await expect(panel.getByText(copy.amountsPerServing, { exact: true })).toHaveCount(0);
          await expect(amounts.nth(0)).toHaveText('3,496mg');
          await expect(amounts.nth(1)).toHaveText('8g');
          await test.info().attach(`bug-1185-whole-${locale}-${viewport.width}`, {
            body: await panel.screenshot(),
            contentType: 'image/png',
          });
        });

        await test.step('3. Returning to Per serving restores amounts and keeps visible context', async () => {
          const serving = panel.getByRole('button', { name: copy.perServing, exact: true });
          await serving.focus();
          await page.keyboard.press('Enter');
          await expect(serving).toHaveAttribute('aria-pressed', 'true');
          await assertBadges();
          await expect(flags.getByRole('listitem')).toHaveText(initialFlags);
          await expect(panel.getByText(copy.amountsPerServing, { exact: true })).toBeVisible();
          await expect(amounts.nth(0)).toHaveText('874mg');
          await expect(amounts.nth(1)).toHaveText('2g');
          await test.info().attach(`bug-1185-${locale}-${viewport.width}`, {
            body: await panel.screenshot(),
            contentType: 'image/png',
          });
        });
      } finally {
        try {
          await sql`delete from recipes where id = ${recipeId}`;
        } finally {
          await sql.end();
        }
      }
    });
  }
}
