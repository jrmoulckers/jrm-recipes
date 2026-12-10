import { expect, test, type Locator, type Page } from '@playwright/test';

import ar from '../../src/messages/ar.json' with { type: 'json' };
import de from '../../src/messages/de.json' with { type: 'json' };

import { gotoSeededRecipe } from './recipe-paths';

async function ingredientBounds(page: Page) {
  const grid = page.getByRole('tabpanel').locator(':scope > .grid');
  const column = grid.locator(':scope > div').first();
  const columnBox = await column.boundingBox();
  const contentBox = await grid.boundingBox();
  expect(columnBox).not.toBeNull();
  expect(contentBox).not.toBeNull();
  const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
  const left = Math.max(0, columnBox!.x, contentBox!.x);
  const right = Math.min(
    columnBox!.x + columnBox!.width,
    contentBox!.x + contentBox!.width,
    clientWidth,
  );
  expect(right).toBeGreaterThan(left);
  return { left, right };
}

async function expectUnitControlsContained(page: Page, metric: Locator) {
  const { left, right } = await ingredientBounds(page);
  const group = metric.locator('..');
  await expect(group.getByRole('button')).toHaveCount(4);
  const boxes = await group.evaluate((element) =>
    [element, ...element.children].map((child) => {
      const box = child.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(child);
      return {
        label: child.getAttribute('aria-label') ?? child.textContent,
        button: child.tagName === 'BUTTON',
        left: box.left,
        right: box.right,
        width: box.width,
        height: box.height,
        text: Array.from(range.getClientRects(), (line) => ({
          left: line.left,
          right: line.right,
        })),
      };
    }),
  );
  for (const box of boxes) {
    expect
      .soft(box.left, `${box.label}: unit control left boundary`)
      .toBeGreaterThanOrEqual(left - 1);
    expect
      .soft(box.right, `${box.label}: unit control right boundary`)
      .toBeLessThanOrEqual(right + 1);
    if (box.button) {
      expect.soft(box.width, `${box.label}: unit target width`).toBeGreaterThanOrEqual(44);
      expect.soft(box.height, `${box.label}: unit target height`).toBeGreaterThanOrEqual(44);
      expect(box.text.length).toBeGreaterThan(0);
      for (const line of box.text) {
        expect.soft(line.left, `${box.label}: unit text left`).toBeGreaterThanOrEqual(box.left - 1);
        expect.soft(line.right, `${box.label}: unit text right`).toBeLessThanOrEqual(box.right + 1);
      }
    }
  }
}

async function expectEmptyPieceErrorContained(metric: Locator) {
  const panel = metric.locator('..').locator('..').locator('..');
  const error = panel.locator('p[aria-live="polite"][aria-atomic="true"]');
  await expect(error).toHaveCount(1);
  await expect(error).toBeEmpty();
  const box = await error.boundingBox();
  expect(box).not.toBeNull();
  expect.soft(box!.width, 'Empty piece-count live region: width').toBeLessThanOrEqual(1);
  expect.soft(box!.height, 'Empty piece-count live region: height').toBeLessThanOrEqual(1);
}

async function expectServingsContained(
  page: Page,
  cluster = page.getByRole('button', { name: 'More servings' }).locator('..'),
) {
  await cluster.evaluate(async (element) => {
    await Promise.all(
      element.getAnimations({ subtree: true }).map((animation) => animation.finished),
    );
  });
  const { left, right } = await ingredientBounds(page);
  const boxes = await cluster.evaluate((element) =>
    [element, ...element.children].map((child) => {
      const box = child.getBoundingClientRect();
      return {
        label: child.getAttribute('aria-label') ?? child.textContent,
        button: child.tagName === 'BUTTON',
        count: child.classList.contains('min-w-24'),
        clientWidth: child.clientWidth,
        scrollWidth: child.scrollWidth,
        left: box.left,
        right: box.right,
        width: box.width,
        height: box.height,
      };
    }),
  );

  expect(boxes.length).toBeGreaterThan(3);
  for (const box of boxes) {
    expect(box.left, `${box.label}: left content boundary`).toBeGreaterThanOrEqual(left - 1);
    expect(box.right, `${box.label}: right content boundary`).toBeLessThanOrEqual(right + 1);
    if (box.button) {
      expect(box.width, `${box.label}: target width`).toBeGreaterThanOrEqual(44);
      expect(box.height, `${box.label}: target height`).toBeGreaterThanOrEqual(44);
    }
    if (box.count) {
      expect(box.width, 'The count and noun retain their readable minimum').toBeGreaterThanOrEqual(
        96,
      );
      expect(box.scrollWidth, 'The count and noun fit without clipping').toBeLessThanOrEqual(
        box.clientWidth + 1,
      );
    }
  }
  const text = await cluster.locator('.min-w-24').evaluate((count) => {
    const number = count.querySelector('span')!;
    const clip = number.parentElement!;
    const noun = count.lastElementChild!;
    const range = document.createRange();
    range.selectNodeContents(noun);
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
    };
    return {
      number: rect(number),
      clip: rect(clip),
      noun: rect(noun),
      nounLines: Array.from(range.getClientRects(), (box) => ({
        left: box.left,
        right: box.right,
      })),
    };
  });
  expect(text.number.left, 'Numeric text fits its clipping ancestor').toBeGreaterThanOrEqual(
    text.clip.left - 1,
  );
  expect(text.number.right, 'Numeric text fits its clipping ancestor').toBeLessThanOrEqual(
    text.clip.right + 1,
  );
  expect(text.number.top).toBeGreaterThanOrEqual(text.clip.top - 1);
  expect(text.number.bottom).toBeLessThanOrEqual(text.clip.bottom + 1);
  expect(text.nounLines.length).toBeGreaterThan(0);
  for (const line of text.nounLines) {
    expect(line.left, 'Noun text remains readable').toBeGreaterThanOrEqual(text.noun.left - 1);
    expect(line.right, 'Noun text remains readable').toBeLessThanOrEqual(text.noun.right + 1);
  }
}

async function expectActionUsable(action: Locator) {
  await expect(action).toBeVisible();
  await expect(action).toBeEnabled();
  const box = await action.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await action.click({ trial: true });
}

async function clickPreparedMore(more: Locator) {
  await more.evaluate((button) =>
    button.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' }),
  );
  await expect(more).toBeInViewport({ ratio: 1 });
  await more.click({ scroll: 'none' });
}

for (const width of [320, 363, 390, 1194]) {
  test(`servings actions stay inside content with Reset visible at ${width}px (#1214)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1029 });
    const path = await gotoSeededRecipe(page);
    expect(path, 'The layout regression requires the public seeded recipe').not.toBeNull();
    const more = page.getByRole('button', { name: 'More servings' });
    const count = more.locator('..').locator('.min-w-24 span');
    const metric = page.getByRole('button', { name: 'Metric', exact: true });
    const amounts = page.locator('button[id^="ingredient-"] span.font-semibold');
    await metric.click();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await expectUnitControlsContained(page, metric);
    const base = Number(await count.textContent());
    expect(base).toBeGreaterThan(0);
    const originalAmounts = await amounts.allTextContents();
    expect(originalAmounts.length).toBeGreaterThan(0);
    await clickPreparedMore(more);
    await clickPreparedMore(more);
    await expect(count).toHaveText(String(base + 2));
    await expect(page.getByRole('button', { name: 'Reset', exact: true })).toBeVisible();
    await expectServingsContained(page);
    expect(await amounts.allTextContents()).not.toEqual(originalAmounts);
    await expect(metric).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Fewer servings' }).click();
    await expect(count).toHaveText(String(base + 1));
    await expectServingsContained(page);

    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(count).toHaveText(String(base));
    await expect(amounts).toHaveText(originalAmounts);
    await expect(metric).toHaveAttribute('aria-pressed', 'true');
    await expectServingsContained(page);
  });
}

for (const [locale, catalog] of [
  ['de', de],
  ['ar', ar],
] as const) {
  for (const width of [320, 363]) {
    test(`${locale} baker actions and Scale to stay usable at ${width}px (#1214)`, async ({
      page,
      context,
      baseURL,
    }) => {
      if (!baseURL) throw new Error('The locale fixture requires Playwright baseURL.');
      await context.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: baseURL }]);
      await page.setViewportSize({ width, height: 1029 });
      expect(await gotoSeededRecipe(page), 'The seeded database is required').not.toBeNull();
      const sitemap = await page.request.get('/sitemap.xml');
      expect(sitemap.ok(), 'The baking recipe must resolve through the public sitemap').toBe(true);
      const locs = [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)];
      const recipe = locs.find((match) =>
        new URL(match[1]!).pathname.endsWith('/rosemary-focaccia'),
      );
      if (!recipe) throw new Error('The public seeded rosemary-focaccia recipe is missing.');
      await page.goto(new URL(recipe[1]!).pathname);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Rosemary Focaccia');
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const labels = catalog.ingredientsPanel;
      const more = page.getByRole('button', { name: labels.moreServings, exact: true });
      const cluster = more.locator('..');
      const count = cluster.locator('.min-w-24 span');
      const number = new Intl.NumberFormat(locale === 'ar' ? 'ar-u-nu-arab' : locale);
      const metric = page.getByRole('button', { name: labels.system.metric, exact: true });
      const reset = cluster.getByRole('button', { name: labels.reset, exact: true });
      const scale = cluster.getByRole('button', { name: labels.scaleTo, exact: true });
      const bakers = cluster.getByRole('button', { name: labels.bakersPercent, exact: true });
      const amounts = page.locator('button[id^="ingredient-"] span.font-semibold');
      await metric.click();
      await expectUnitControlsContained(page, metric);
      await expectEmptyPieceErrorContained(metric);
      await expect(count).toHaveText(number.format(12));
      const originalAmounts = await amounts.allTextContents();
      expect(originalAmounts.length).toBeGreaterThan(0);
      await expect(reset).toHaveCount(0);
      await expect(bakers).toBeVisible();
      await expectServingsContained(page, cluster);

      await clickPreparedMore(more);
      await clickPreparedMore(more);
      await expect(count).toHaveText(number.format(14));
      for (const action of [reset, scale, bakers]) await expectActionUsable(action);
      await expectServingsContained(page, cluster);
      const scaledAmounts = await amounts.allTextContents();
      expect(scaledAmounts).not.toEqual(originalAmounts);
      await bakers.click();
      await expect(bakers).toHaveAttribute('aria-pressed', 'true');
      await expectUnitControlsContained(page, metric);
      await expectEmptyPieceErrorContained(metric);
      await expectServingsContained(page, cluster);
      await expect(amounts).toHaveText(scaledAmounts);
      await expect(metric).toHaveAttribute('aria-pressed', 'true');

      await scale.click();
      await expect(scale).toHaveAttribute('aria-expanded', 'true');
      const target = page.getByRole('spinbutton', { name: labels.targetAmount, exact: true });
      const ingredient = page.getByRole('combobox', { name: labels.ingredient, exact: true });
      await expect(ingredient.locator('option:checked')).toHaveText('bread flour');
      const unit = page.getByRole('textbox', { name: labels.unit, exact: true });
      await expect(unit).toHaveValue('cup');
      await ingredient.selectOption({ label: 'bread flour' });
      await unit.fill('cup');
      await target.fill('8');
      const apply = page.getByRole('button', { name: labels.apply, exact: true });
      await expectActionUsable(apply);
      await apply.click();
      await expect(target).toHaveCount(0);
      await expect(count).toHaveText(number.format(24));
      await expect(bakers).toHaveAttribute('aria-pressed', 'true');
      await expect(metric).toHaveAttribute('aria-pressed', 'true');
      expect(await amounts.allTextContents()).not.toEqual(scaledAmounts);
      await expectServingsContained(page, cluster);

      await cluster.getByRole('button', { name: labels.fewerServings, exact: true }).click();
      await expect(count).toHaveText(number.format(23));
      await expectServingsContained(page, cluster);
      await reset.click();
      await expect(count).toHaveText(number.format(12));
      await expect(reset).toHaveCount(0);
      await bakers.click();
      await expect(bakers).toHaveAttribute('aria-pressed', 'false');
      await expect(amounts).toHaveText(originalAmounts);
      await expect(metric).toHaveAttribute('aria-pressed', 'true');
      await expectServingsContained(page, cluster);
    });
  }
}
