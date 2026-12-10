import { createId } from '@paralleldrive/cuid2';
import { expect, test, type Locator, type Page } from '@playwright/test';
import postgres from 'postgres';

import { dietaryIngredientFingerprint } from '../../src/lib/dietary-fingerprint';
import { DIETARY_ALGORITHM_VERSION, dietaryRulesetVersion } from '../../src/lib/dietary-rules';
import en from '../../src/messages/en.json' with { type: 'json' };
import { gotoSeededRecipe } from './recipe-paths';

test.describe.configure({ retries: 0 });

async function expectSelectedPanel(page: Page, tab: Locator) {
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { selected: true })).toHaveCount(1);
  const panel = page.getByRole('tabpanel');
  await expect(panel).toHaveCount(1);
  await expect(panel).toBeVisible();
  const association = await tab.evaluate((trigger) => {
    const controls = trigger.getAttribute('aria-controls')?.trim().split(/\s+/) ?? [];
    const target = controls.length === 1 ? document.getElementById(controls[0]!) : null;
    const labelIds = target?.getAttribute('aria-labelledby')?.trim().split(/\s+/) ?? [];
    const labels = labelIds.map((id) => document.getElementById(id));
    const identifiedElements = [...document.querySelectorAll('[id]')];
    return {
      triggerUnique:
        trigger.id !== '' &&
        identifiedElements.filter((node) => node.id === trigger.id).length === 1,
      panelUnique:
        target !== null &&
        identifiedElements.filter((node) => node.id === target.id).length === 1,
      panelRole: target?.getAttribute('role'),
      panelId: target?.id,
      labelsResolve: labels.length > 0 && labels.every((label) => label !== null),
      labelsActualTrigger: labels.length === 1 && labels[0] === trigger,
      labelText: labels.map((label) => label?.textContent?.trim()).join(' '),
      triggerText: trigger.textContent?.trim(),
    };
  });
  expect(association.triggerUnique).toBe(true);
  expect(association.panelUnique).toBe(true);
  expect(association.panelRole).toBe('tabpanel');
  expect(association.labelsResolve, 'Every panel label IDREF resolves').toBe(true);
  expect(association.labelsActualTrigger, 'The panel is labelled by its actual tab').toBe(true);
  expect(association.labelText).toBe(association.triggerText);
  await expect(panel).toHaveAttribute('id', association.panelId!);
  await expect(panel).toHaveAccessibleName(association.triggerText!);
}

test('all four recipe tabs have reciprocal DOM associations after native activation (#1250)', async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Recipe association regression requires baseURL.');
  await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: baseURL }]);
  const path = await gotoSeededRecipe(page);
  expect(path, 'Recipe association regression requires the seeded database').not.toBeNull();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  const labels = (['recipe', 'timeline', 'cooked', 'discussion'] as const).map(
    (value) => en.recipeDetail.tabs[value],
  );
  const list = page.getByRole('tablist').filter({
    has: page.getByRole('tab', { name: labels[0], exact: true }),
  });
  const tabs = list.getByRole('tab');
  await expect(tabs).toHaveText(labels);
  await expectSelectedPanel(page, tabs.first());
  for (let index = 0; index < labels.length; index += 1) {
    const tab = tabs.nth(index);
    await expect(tab.locator('svg')).toHaveCount(1);
    await tab.click();
    await expectSelectedPanel(page, tab);
  }
  await tabs.last().focus();
  await page.keyboard.press('Home');
  await expect(tabs.first()).toBeFocused();
  await expectSelectedPanel(page, tabs.first());
  for (let index = 1; index < labels.length; index += 1) {
    await page.keyboard.press('ArrowRight');
    await expect(tabs.nth(index)).toBeFocused();
    await expectSelectedPanel(page, tabs.nth(index));
  }
  await page.keyboard.press('ArrowLeft');
  await expect(tabs.nth(2)).toBeFocused();
  await expectSelectedPanel(page, tabs.nth(2));
  await page.keyboard.press('End');
  await expect(tabs.last()).toBeFocused();
  await expectSelectedPanel(page, tabs.last());
});

test('dietary correction returns from another tab to the actual ingredient (#1250)', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(60_000);
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error('The dietary focus fixture requires the local E2E server.');
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (
    !databaseUrl ||
    !['localhost', '127.0.0.1'].includes(new URL(databaseUrl).hostname) ||
    process.env.E2E_DISPOSABLE_DATABASE !== '1'
  ) {
    throw new Error('The dietary focus fixture requires an explicitly disposable local database.');
  }
  await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: baseURL }]);
  const path = await gotoSeededRecipe(page);
  expect(path, 'Dietary focus regression requires the seeded database').not.toBeNull();
  const sql = postgres(databaseUrl, { max: 1 });
  const recipeId = createId();
  const ingredientId = createId();
  const assessmentId = createId();
  const slug = `bug-1250-${recipeId}`;
  const fingerprint = dietaryIngredientFingerprint([
    {
      ingredientId,
      item: 'milk',
      amount: null,
      amountMax: null,
      unit: null,
      prep: null,
      linkedFood: null,
    },
  ]);
  try {
    const [owner] = await sql<{ id: string; slug: string }[]>`
      select u.id, u.slug from users u
      join recipes r on r.author_id = u.id where r.id = 'seed_rcp_gravy'
    `;
    if (!owner) throw new Error('The seeded recipe owner is missing.');
    await sql.begin(async (tx) => {
      await tx`
        insert into recipes (id, slug, title, author_id, visibility, status)
        values (${recipeId}, ${slug}, 'Dietary focus fixture', ${owner.id}, 'public', 'published')
      `;
      await tx`
        insert into recipe_ingredients (id, recipe_id, item)
        values (${ingredientId}, ${recipeId}, 'milk')
      `;
      await tx`
        insert into dietary_assessments
          (id, recipe_id, rule_id, scope, source, verdict, confidence,
           ingredient_fingerprint, analyzer_version, ruleset_version)
        values
          (${assessmentId}, ${recipeId}, 'allergen:dairy', 'canonical', 'deterministic',
           'conflicts', 'high', ${fingerprint}, ${`deterministic-${DIETARY_ALGORITHM_VERSION}`},
           ${dietaryRulesetVersion()})
      `;
      await tx`
        insert into dietary_evidence (id, assessment_id, ingredient_id, finding, source)
        values (${createId()}, ${assessmentId}, ${ingredientId}, 'present', 'text-match')
      `;
    });
    await page.goto(`/recipes/${owner.slug}/${slug}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dietary focus fixture');
    const recipeTab = page.getByRole('tab', { name: en.recipeDetail.tabs.recipe, exact: true });
    const timelineTab = page.getByRole('tab', {
      name: en.recipeDetail.tabs.timeline,
      exact: true,
    });
    const target = page.locator(`[id="dietary-correction-${ingredientId}"]`);
    const disclosure = page.locator('details').filter({ has: target });
    await expect(disclosure).not.toHaveAttribute('open');
    await timelineTab.click();
    await expectSelectedPanel(page, timelineTab);
    await expect(target).toHaveCount(0);
    await page.getByText('Review 1 automated finding', { exact: true }).click();
    await page.getByRole('button', { name: /^Dairy-free\. Status: Review suggested/ }).click();
    const popover = page.getByRole('dialog', { name: 'Dairy-free dietary assessment' });
    await expect(popover).toBeVisible();
    await page.getByRole('button', { name: 'Correct assessment', exact: true }).click();
    await expect(popover).toBeHidden();
    await expect(target, 'Dietary correction focuses its ingredient from Timeline').toBeFocused();
    await expectSelectedPanel(page, recipeTab);
    await expect(disclosure).toHaveAttribute('open', '');
    await expect(target).toHaveText('milk');
  } finally {
    try {
      await sql`delete from recipes where id = ${recipeId}`;
    } finally {
      await sql.end();
    }
  }
});
