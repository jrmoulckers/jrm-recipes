import { createId } from '@paralleldrive/cuid2';
import { expect, test as base, type Page } from '@playwright/test';
import postgres from 'postgres';

import ar from '../../src/messages/ar.json' with { type: 'json' };
import de from '../../src/messages/de.json' with { type: 'json' };
import en from '../../src/messages/en.json' with { type: 'json' };
import es from '../../src/messages/es.json' with { type: 'json' };

const DEV_IDENTITY_COOKIE = 'heirloom_dev_identity';
const GUEST_IDENTITY = 'e2e_signed_out';
const locales = { en, es, de, ar };
type Locale = keyof typeof locales;
type System = keyof typeof en.ingredientsPanel.system;
type Fixture = { id: string; slug: string; path: string; title: string; key: string };

// Synthetic authored facts, not a production recipe or a production replay.
const carbonara = [
  { item: 'spaghetti', quantity: 400, unit: 'g' },
  { item: 'pancetta', quantity: 150, unit: 'g' },
  { item: 'large eggs', quantity: 4, unit: null },
  { item: 'egg yolks', quantity: 2, unit: null },
  { item: 'parmesan', quantity: 100, unit: 'g' },
  { item: 'salt', quantity: 1, unit: 'tsp' },
] as const;
const authoredAmounts = ['400 g', '150 g', '4', '2', '100 g', '1 tsp'];
const metricAmounts = ['600 g', '225 g', '6', '3', '150 g', '7.4 ml'];

// Frozen inventory: eight locale/viewport handoffs, three other systems, one
// lifecycle, two direct baselines, one recipe-ID isolation case = fifteen.
const handoffs = [
  { locale: 'en', width: 363 },
  { locale: 'en', width: 1194 },
  { locale: 'es', width: 363 },
  { locale: 'es', width: 1194 },
  { locale: 'de', width: 363 },
  { locale: 'de', width: 1194 },
  { locale: 'ar', width: 363 },
  { locale: 'ar', width: 1194 },
] as const;

const test = base.extend<{ carbonara: Fixture }>({
  carbonara: async ({ page, context, baseURL }, provideFixture) => {
    const loopback = ['localhost', '127.0.0.1', '[::1]'];
    const databaseUrl = process.env.DATABASE_URL;
    if (!baseURL || !loopback.includes(new URL(baseURL).hostname)) {
      throw new Error('#1215 requires a loopback E2E server.');
    }
    if (!databaseUrl || !loopback.includes(new URL(databaseUrl).hostname)) {
      throw new Error('#1215 requires a loopback E2E DATABASE_URL.');
    }
    if (process.env.E2E_DISPOSABLE_DATABASE !== '1' || process.env.E2E_IDENTITY_SELECTOR !== '1') {
      throw new Error('#1215 requires disposable database and explicit guest-selector guards.');
    }
    const health = await page.request.get('/api/health');
    expect(health.ok(), '#1215 fixture venue must be healthy before any fixture write').toBe(true);
    expect(await health.json()).toMatchObject({ status: 'ok', db: 'ok' });
    await context.addCookies([{ name: DEV_IDENTITY_COOKIE, value: GUEST_IDENTITY, url: baseURL }]);

    const sql = postgres(databaseUrl, {
      max: 1,
      connect_timeout: 5,
      connection: { statement_timeout: 10_000 },
    });
    const id = createId();
    const slug = `bug-1215-${id}`;
    const title = `Synthetic Carbonara 1215 ${id}`;
    const snapshot = () => sql`
      select r.servings, r.servings_noun, r.prep_minutes, r.cook_minutes,
             r.total_minutes, r.difficulty, i.id, i.position, i.quantity,
             i.quantity_max, i.unit, i.item
      from recipes r join recipe_ingredients i on i.recipe_id = r.id
      where r.id = ${id} and r.slug = ${slug}
      order by i.position
    `;
    try {
      const [owner] = await sql<{ id: string; slug: string }[]>`
        select u.id, u.slug from users u
        join recipes r on r.author_id = u.id where r.id = 'seed_rcp_gravy'
      `;
      if (!owner?.slug) {
        throw new Error('#1215 requires the configured seeded owner; no fixture was substituted.');
      }
      await sql.begin(async (tx) => {
        await tx`
          insert into recipes
            (id, slug, title, author_id, visibility, status, servings,
             servings_noun, prep_minutes, cook_minutes, total_minutes, difficulty)
          values
            (${id}, ${slug}, ${title}, ${owner.id}, 'public', 'published',
             4, 'servings', 10, 20, 30, 'easy')
        `;
        for (const [position, ingredient] of carbonara.entries()) {
          await tx`
            insert into recipe_ingredients (id, recipe_id, position, item, quantity, unit)
            values (${createId()}, ${id}, ${position}, ${ingredient.item},
                    ${ingredient.quantity}, ${ingredient.unit})
          `;
        }
      });
      const authored = await snapshot();
      expect(authored).toHaveLength(6);
      await provideFixture({
        id,
        slug,
        path: `/recipes/${owner.slug}/${slug}`,
        title,
        key: `heirloom:recipe-cooking-selection:${id}`,
      });
      expect(await snapshot(), '#1215 must not change authored recipe/backup facts').toEqual(
        authored,
      );
    } finally {
      try {
        await sql`delete from recipes where id = ${id} and slug = ${slug}`;
      } finally {
        await sql.end();
      }
    }
  },
});

test.describe.configure({ retries: 0 });

const detailAmounts = (page: Page) => page.locator('button[id^="ingredient-"] span.font-semibold');
const printable = (page: Page) => page.locator('.heirloom-print-document');
const printRows = (page: Page) => printable(page).locator('.heirloom-print-ingredient');
const servingCount = (page: Page, locale: Locale) =>
  page
    .getByRole('button', { name: locales[locale].ingredientsPanel.moreServings, exact: true })
    .locator('..')
    .locator('.min-w-24 span');
const localizedAmounts = (locale: Locale) =>
  metricAmounts.map((amount) =>
    amount.replace(/[\d.]+/, (value) =>
      new Intl.NumberFormat(locale === 'ar' ? 'ar-u-nu-arab' : locale, {
        useGrouping: false,
      }).format(Number(value)),
    ),
  );
const lines = (amounts: readonly string[]) =>
  amounts.map((amount, index) => `${amount} ${carbonara[index]!.item}`);

async function enterDetail(page: Page, fixture: Fixture, locale: Locale) {
  const response = await page.goto(fixture.path);
  expect(response?.ok(), '#1215 owned canonical detail must render on its first request').toBe(
    true,
  );
  expect(new URL(page.url()).pathname).toBe(fixture.path);
  await expect(page.getByRole('heading', { name: fixture.title, exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
  await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
  await expect(servingCount(page, locale)).toHaveText(locale === 'ar' ? '٤' : '4');
  await expect(
    page.getByRole('button', {
      name: locales[locale].ingredientsPanel.system.metric,
      exact: true,
    }),
  ).toBeEnabled();
}

async function selectSix(page: Page, locale: Locale, system: System = 'metric') {
  const copy = locales[locale].ingredientsPanel;
  const systemButton = page.getByRole('button', { name: copy.system[system], exact: true });
  await systemButton.click();
  await expect(systemButton).toHaveAttribute('aria-pressed', 'true');
  const more = page.getByRole('button', { name: copy.moreServings, exact: true });
  await more.click();
  await more.click();
  await expect(servingCount(page, locale)).toHaveText(locale === 'ar' ? '٦' : '6');
  if (system === 'metric') {
    await expect(
      detailAmounts(page),
      '#1215 original-shape selected detail precondition',
    ).toHaveText(localizedAmounts(locale));
  }
}

async function openPrint(page: Page, fixture: Fixture, locale: Locale) {
  await page
    .getByRole('button', { name: locales[locale].recipe.actions.moreActions, exact: true })
    .click();
  await page
    .getByRole('link', { name: locales[locale].recipeDetail.actions.print, exact: true })
    .click();
  await expect(page).toHaveURL(`${fixture.path}/print`);
  await expect(printable(page)).toHaveAttribute('aria-busy', 'false');
  await expect(
    page.getByRole('button', { name: locales[locale].print.actions.print, exact: true }),
  ).toBeEnabled();
}

async function assertPrint(page: Page, amounts: readonly string[], servings: number) {
  await expect(
    printRows(page),
    '#1215 selected quantities must reach the printable consumer',
  ).toHaveText(lines(amounts), { useInnerText: true });
  await expect(printable(page)).toContainText(`${servings} servings`);
}

for (const { locale, width } of handoffs) {
  test(`synthetic Carbonara native Metric handoff ${locale} ${width}px (#1215)`, async ({
    page,
    context,
    baseURL,
    carbonara: fixture,
  }) => {
    await context.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: baseURL! }]);
    await page.setViewportSize({ width, height: 1029 });
    await enterDetail(page, fixture, locale);
    await selectSix(page, locale);
    const selected = await page.evaluate((key) => sessionStorage.getItem(key), fixture.key);
    expect(JSON.parse(selected!)).toEqual({ servings: 6, system: 'metric' });
    await openPrint(page, fixture, locale);
    const copy = locales[locale].print;
    const minute = new Intl.NumberFormat(locale, {
      style: 'unit',
      unit: 'minute',
      unitDisplay: 'short',
    }).format(30);
    const total = copy.meta.total.replace('{time}', minute);
    for (const format of Object.values(copy.formats)) {
      await page.emulateMedia({ media: 'screen' });
      await page.getByRole('button', { name: format.label, exact: true }).click();
      for (const large of [false, true]) {
        await page.emulateMedia({ media: 'screen' });
        const toggle = page.getByRole('button', { name: copy.largePrint.label, exact: true });
        if ((await toggle.getAttribute('aria-pressed')) !== String(large)) await toggle.click();
        for (const media of ['screen', 'print'] as const) {
          await page.emulateMedia({ media });
          await assertPrint(page, localizedAmounts(locale), 6);
          await expect(printable(page)).toContainText(total);
          await expect(printable(page)).toContainText(locales[locale].recipeDetail.difficulty.easy);
          await expect(printable(page).locator('footer')).toContainText(`/recipes/${fixture.slug}`);
          await expect(page.locator('html')).toHaveAttribute(
            'dir',
            locale === 'ar' ? 'rtl' : 'ltr',
          );
        }
      }
    }
    expect(await page.evaluate((key) => sessionStorage.getItem(key), fixture.key)).toBe(selected);
  });
}

for (const system of ['original', 'us', 'grams'] as const) {
  test(`synthetic Carbonara native ${system} handoff (#1215)`, async ({
    page,
    carbonara: fixture,
  }) => {
    await enterDetail(page, fixture, 'en');
    await selectSix(page, 'en', system);
    const amounts = (await detailAmounts(page).allTextContents()).map((amount) => amount.trim());
    expect(amounts).toHaveLength(6);
    expect(amounts[2]).toBe('6');
    expect(amounts[3]).toBe('3');
    if (system === 'original')
      expect(amounts).toEqual(['600 g', '225 g', '6', '3', '150 g', '1½ tsp']);
    if (system === 'us') expect(amounts[0]).toMatch(/oz|lb/);
    if (system === 'grams') expect(amounts[5]).toMatch(/ g$/);
    await openPrint(page, fixture, 'en');
    for (const format of Object.values(en.print.formats)) {
      await page.getByRole('button', { name: format.label, exact: true }).click();
      await assertPrint(page, amounts, 6);
    }
  });
}

test('synthetic Carbonara reload, actual Back and reentry do not double-scale (#1215)', async ({
  page,
  carbonara: fixture,
}) => {
  await enterDetail(page, fixture, 'en');
  await selectSix(page, 'en');
  await openPrint(page, fixture, 'en');
  await assertPrint(page, metricAmounts, 6);
  const response = await page.reload();
  expect(response?.ok()).toBe(true);
  await expect(printable(page)).toHaveAttribute('aria-busy', 'false');
  await assertPrint(page, metricAmounts, 6);
  await page.getByRole('link', { name: en.print.actions.back, exact: true }).click();
  await expect(page).toHaveURL(fixture.path);
  await expect(servingCount(page, 'en')).toHaveText('6');
  await expect(
    page.getByRole('button', { name: en.ingredientsPanel.system.metric, exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(detailAmounts(page)).toHaveText(metricAmounts);
  const detailResponse = await page.reload();
  expect(detailResponse?.ok(), '#1215 selected detail reload must render').toBe(true);
  await expect(servingCount(page, 'en')).toHaveText('6');
  await expect(
    page.getByRole('button', { name: en.ingredientsPanel.system.metric, exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(detailAmounts(page)).toHaveText(metricAmounts);
  await openPrint(page, fixture, 'en');
  await assertPrint(page, metricAmounts, 6);
  expect(
    JSON.parse((await page.evaluate((key) => sessionStorage.getItem(key), fixture.key))!),
  ).toEqual({ servings: 6, system: 'metric' });
});

for (const raw of [null, '{"servings":0,"system":"invalid"}'] as const) {
  test(`synthetic Carbonara direct authored baseline ${raw === null ? 'absent' : 'malformed'} (#1215)`, async ({
    page,
    carbonara: fixture,
  }) => {
    await page.goto('/');
    await page.evaluate(
      ({ key, raw }) => {
        if (raw === null) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, raw);
      },
      { key: fixture.key, raw },
    );
    const response = await page.goto(`${fixture.path}/print`);
    expect(response?.ok(), '#1215 direct owned print must render').toBe(true);
    await expect(printable(page)).toHaveAttribute('aria-busy', 'false');
    await assertPrint(page, authoredAmounts, 4);
    expect(await page.evaluate((key) => sessionStorage.getItem(key), fixture.key)).toBe(raw);
  });
}

test('synthetic Carbonara ignores another recipe selection (#1215)', async ({
  page,
  carbonara: fixture,
}) => {
  await page.goto('/');
  await page.evaluate((key) => {
    sessionStorage.setItem(`${key}-other`, '{"servings":6,"system":"metric"}');
  }, fixture.key);
  const response = await page.goto(`${fixture.path}/print`);
  expect(response?.ok()).toBe(true);
  await expect(printable(page)).toHaveAttribute('aria-busy', 'false');
  await assertPrint(page, authoredAmounts, 4);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), fixture.key)).toBeNull();
  expect(await page.evaluate((key) => sessionStorage.getItem(`${key}-other`), fixture.key)).toBe(
    '{"servings":6,"system":"metric"}',
  );
});
