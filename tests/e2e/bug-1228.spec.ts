import { randomBytes } from 'node:crypto';
import { expect, test as base, type Locator, type Page } from '@playwright/test';
import postgres from 'postgres';

import ar from '../../src/messages/ar.json' with { type: 'json' };
import de from '../../src/messages/de.json' with { type: 'json' };
import en from '../../src/messages/en.json' with { type: 'json' };
import { PUBLIC_RECIPES_REVALIDATE_SECONDS } from '../../src/server/recipes/cache';

const description =
  'The Roman classic — silky egg-and-cheese sauce, crisp pancetta, and plenty of black pepper. No cream, ever.';
const feedRefreshTimeout = (PUBLIC_RECIPES_REVALIDATE_SECONDS + 30) * 1000;

function loopbackOrigin(baseURL: string | undefined) {
  if (!baseURL) throw new Error('Run only against an explicitly selected loopback server.');
  const origin = new URL(baseURL);
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(origin.hostname);
  expect(origin.protocol).toBe('http:');
  return origin;
}

const test = base.extend<{ carbonaraSlug: string }>({
  carbonaraSlug: async ({ baseURL }, provide) => {
    const origin = loopbackOrigin(baseURL);
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error('#1228 requires a disposable loopback DATABASE_URL.');
    const target = new URL(databaseUrl);
    const database = target.pathname.slice(1);
    expect(['postgres:', 'postgresql:']).toContain(target.protocol);
    expect(['localhost', '127.0.0.1', '[::1]']).toContain(target.hostname);
    expect(target.search, 'Connection overrides are not allowed for this fixture.').toBe('');
    expect(database).toMatch(/^[a-z][a-z0-9_]*$/);
    expect(
      process.env.E2E_DISPOSABLE_DATABASE,
      'Requires an explicitly owned disposable local database; never use a tunnel or production DB.',
    ).toBe('1');
    expect(process.env.NEXT_PUBLIC_APP_URL).toBe(origin.origin);
    expect(process.env.E2E_IDENTITY_SELECTOR, 'Requires the enabled signed-out fixture.').toBe('1');

    const ownerId = randomBytes(12).toString('hex');
    const recipeId = randomBytes(12).toString('hex');
    const slug = `bug-1228-carbonara-${recipeId}`;
    const sql = postgres(databaseUrl, {
      max: 1,
      connect_timeout: 5,
      connection: { statement_timeout: 10_000 },
    });
    try {
      const createdTagIds = await sql.begin(async (tx) => {
        await tx`
          insert into users (id, slug, name)
          values (${ownerId}, ${`bug-1228-${ownerId}`}, 'Carbonara fixture cook')
        `;
        await tx`
          insert into recipes (
            id, slug, title, description, author_id, visibility, status,
            servings, prep_minutes, cook_minutes, total_minutes, difficulty, cuisine, published_at
          ) values (
            ${recipeId}, ${slug}, 'Spaghetti Carbonara', ${description}, ${ownerId},
            'public', 'published', 4, 10, 20, 30, 'medium', 'Italian', now()
          )
        `;
        const insertedIds: string[] = [];
        for (const [tagSlug, name, category] of [
          ['dinner', 'Dinner', 'meal'],
          ['italian', 'Italian', 'cuisine'],
        ] as const) {
          const inserted = await tx<{ id: string }[]>`
            insert into tags (id, slug, name, category)
            values (${randomBytes(12).toString('hex')}, ${tagSlug}, ${name}, ${category})
            on conflict (slug) do nothing returning id
          `;
          insertedIds.push(...inserted.map((tag) => tag.id));
          const tags = await tx<{ id: string; category: string }[]>`
            select id, category from tags where slug = ${tagSlug}
          `;
          expect(tags).toHaveLength(1);
          const tag = tags[0];
          if (!tag) throw new Error(`Missing Carbonara classification prerequisite: ${tagSlug}.`);
          expect(tag.category).toBe(category);
          await tx`
            insert into recipe_tags (recipe_id, tag_id) values (${recipeId}, ${tag.id})
          `;
        }
        return insertedIds;
      });
      try {
        await provide(slug);
      } finally {
        await sql.begin(async (tx) => {
          await tx`delete from recipes where id = ${recipeId} and author_id = ${ownerId}`;
          for (const tagId of createdTagIds) {
            await tx`
              delete from tags where id = ${tagId}
                and not exists (select 1 from recipe_tags where tag_id = ${tagId})
            `;
          }
          await tx`delete from users where id = ${ownerId}`;
        });
      }
    } finally {
      await sql.end();
    }
  },
});

test.describe.configure({ retries: 0 });

test.use({
  viewport: { width: 363, height: 1029 },
  deviceScaleFactor: 1.25,
  locale: 'en-US',
  serviceWorkers: 'block',
});

type Catalog = typeof en | typeof de | typeof ar;

function carbonaraCard(page: Page, messages: Catalog, slug: string) {
  return page
    .locator('section')
    .filter({
      has: page.getByRole('heading', { name: messages.recipe.library.discover, exact: true }),
    })
    .locator('.group\\/card')
    .filter({
      has: page.getByRole('heading', { name: 'Spaghetti Carbonara', exact: true }),
    })
    .filter({
      has: page.locator(`a[href="/recipes/${slug}"]`),
    });
}

async function preservedContent(card: Locator) {
  return {
    title: await card.getByRole('heading').innerText(),
    description: await card.locator('p').first().innerText(),
    detailHref: await card
      .getByRole('link', { name: 'Spaghetti Carbonara', exact: true })
      .getAttribute('href'),
    cookHref: await card.locator('a[href$="/cook"]').getAttribute('href'),
    metadata: await card.locator('.mt-auto > span:nth-child(-n+2)').allTextContents(),
  };
}

async function changeLanguage(
  page: Page,
  current: Catalog,
  next: Catalog,
  endonym: string,
  locale: string,
) {
  await page
    .getByRole('navigation', { name: current.nav.landmarks.primaryMobile, exact: true })
    .getByRole('link', { name: current.nav.profile, exact: true })
    .click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(
    page.getByRole('heading', { name: current.profile.guest, exact: true }),
    'The original journey requires a signed-out local visitor, not the default signed-in auth bypass.',
  ).toBeVisible();
  await page
    .getByRole('button', { name: current.profile.preferences.language, exact: true })
    .click();
  await page.getByRole('menuitemradio', { name: endonym, exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
  await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page
    .getByRole('navigation', { name: next.nav.landmarks.primaryMobile, exact: true })
    .getByRole('link', { name: next.nav.recipes, exact: true })
    .click();
  await expect(page).toHaveURL(/\/recipes$/);
}

test('bug #1228: signed-out Discover difficulty follows the actual Profile Language menu', async ({
  page,
  context,
  baseURL,
  carbonaraSlug,
}, testInfo) => {
  test.setTimeout(feedRefreshTimeout + 90_000);
  const origin = loopbackOrigin(baseURL);

  await context.route('**/*', async (route) => {
    if (new URL(route.request().url()).origin !== origin.origin) {
      await route.abort('blockedbyclient');
      return;
    }
    await route.continue();
  });

  await context.addCookies([
    { name: 'heirloom_dev_identity', value: 'e2e_signed_out', url: origin.origin },
  ]);

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (/MISSING_MESSAGE|IntlError|recipeDetail\.difficulty/.test(message.text())) {
      errors.push(message.text());
    }
  });

  await page.goto('/recipes');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  let card = carbonaraCard(page, en, carbonaraSlug);
  // Raw fixture writes do not invalidate Next's public-feed cache. Wait for
  // its real expiry rather than adding a test-only cache-bypass endpoint.
  await expect(async () => {
    await page.reload();
    await expect(card).toHaveCount(1);
  }).toPass({ timeout: feedRefreshTimeout, intervals: [1000, 5000] });
  await expect(card).toBeVisible();
  const original = await preservedContent(card);
  expect(original.title).toBe('Spaghetti Carbonara');
  expect(original.description).toBe(description);
  expect(original.detailHref).toBe(`/recipes/${carbonaraSlug}`);
  expect(original.cookHref).toBe(`/recipes/${carbonaraSlug}/cook`);
  expect(original.metadata.map((item) => item.trim())).toEqual(['30 min', '4']);

  let current: Catalog = en;
  for (const [locale, endonym, messages] of [
    ['de', 'Deutsch', de],
    ['en', 'English', en],
    ['ar', 'العربية', ar],
  ] as const) {
    await changeLanguage(page, current, messages, endonym, locale);
    card = carbonaraCard(page, messages, carbonaraSlug);
    await expect(card).toHaveCount(1);
    await expect(
      card.getByText(messages.classificationNames.dinner, { exact: true }),
    ).toBeVisible();
    await expect(
      card.getByText(messages.classificationNames.italian, { exact: true }),
    ).toBeVisible();
    await expect(card.locator('.mt-auto > span').nth(2)).toHaveText(
      messages.recipe.recipeCard.unrated,
    );
    await expect(card.locator('.mt-auto > span').last()).toHaveText(
      messages.recipeDetail.difficulty.medium,
    );
    await expect(card.getByText('medium', { exact: true })).toHaveCount(0);
    await expect(card.getByText('recipeDetail.difficulty.medium', { exact: true })).toHaveCount(0);
    expect(await preservedContent(card)).toEqual(original);
    await expect(page.locator('#__next-route-announcer__')).toHaveText(await page.title());
    await expect(
      page.getByRole('alert').and(page.locator(':not(#__next-route-announcer__)')),
    ).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    expect(errors).toEqual([]);
    await card.scrollIntoViewIfNeeded();
    await testInfo.attach(`bug-1228-${locale}-card`, {
      body: await card.screenshot(),
      contentType: 'image/png',
    });
    await testInfo.attach(`bug-1228-${locale}-viewport`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    current = messages;
  }
});
