import { expect, test, type Page } from '@playwright/test';

import { gotoSeededRecipe } from './recipe-paths';

const amounts = (page: Page) => page.locator('button[id^="ingredient-"] span.font-semibold');
const servingCount = (page: Page) =>
  page.getByRole('button', { name: 'More servings' }).locator('..').locator('.min-w-24 span');

const observeMoreHitState = (element: HTMLElement | SVGElement) => {
  const startedAt = performance.now();
  const rect = element.getBoundingClientRect();
  // Sample every original grid point before diagnostic metadata reads, including after a miss.
  const points = [0.1, 0.5, 0.9].flatMap((xFraction) =>
    [0.1, 0.5, 0.9].map((yFraction) => {
      const x = rect.x + rect.width * xFraction;
      const y = rect.y + rect.height * yFraction;
      const hit = document.elementFromPoint(x, y);
      const target = hit === element;
      const contains = !!hit && element.contains(hit);
      return { xFraction, yFraction, x, y, hit, target, contains };
    }),
  );
  const unobscured = [0.1, 0.5, 0.9].every((_, xIndex) =>
    [0.1, 0.5, 0.9].every((_, yIndex) => {
      const point = points[xIndex * 3 + yIndex]!;
      return point.target || point.contains;
    }),
  );
  const rectAfter = element.getBoundingClientRect();
  const hitsCompletedAt = performance.now();
  const bounds = (value: DOMRect) => ({
    x: value.x,
    y: value.y,
    width: value.width,
    height: value.height,
    top: value.top,
    right: value.right,
    bottom: value.bottom,
    left: value.left,
  });
  const identity = (node: Element) => ({
    tag: node.tagName,
    id: node.id,
    role: node.getAttribute('role'),
    label: node.getAttribute('aria-label'),
    classes: (node.getAttribute('class') ?? '').slice(0, 256),
  });
  const ancestors = (node: Element | null) => {
    const result: Element[] = [];
    for (let current = node; current && result.length < 6; current = current.parentElement) {
      result.push(current);
    }
    return result;
  };
  const targetAncestors = ancestors(element);
  const focusedAncestors = ancestors(document.activeElement);
  const chromeCandidates = new Set([
    ...targetAncestors,
    ...points.flatMap(({ hit }) => ancestors(hit)),
    ...Array.from(
      document.querySelectorAll('header, nav, [role="banner"], [role="navigation"]'),
    ).flatMap(ancestors),
  ]);
  const chrome = Array.from(chromeCandidates)
    .map((node) => ({ node, style: getComputedStyle(node) }))
    .filter(
      ({ node, style }) =>
        style.position === 'fixed' ||
        style.position === 'sticky' ||
        node.matches('header, nav, [role="banner"], [role="navigation"]'),
    )
    .slice(0, 12)
    .map(({ node, style }) => ({
      ...identity(node),
      rect: bounds(node.getBoundingClientRect()),
      position: style.position,
      top: style.top,
      bottom: style.bottom,
      zIndex: style.zIndex,
      pointerEvents: style.pointerEvents,
      transform: style.transform,
    }));
  const style = getComputedStyle(element);
  const root = document.scrollingElement;
  const viewport = window.visualViewport;
  const observation = {
    unobscured,
    clock: {
      source: 'browser performance.now(); milliseconds relative to performance.timeOrigin',
      timeOrigin: performance.timeOrigin,
      startedAt,
      hitsCompletedAt,
    },
    target: {
      ...identity(element),
      rectBefore: bounds(rect),
      rectAfter: bounds(rectAfter),
      connected: element.isConnected,
      disabled: element.matches(':disabled'),
      pointerEvents: style.pointerEvents,
      borderRadii: {
        topLeft: style.borderTopLeftRadius,
        topRight: style.borderTopRightRadius,
        bottomRight: style.borderBottomRightRadius,
        bottomLeft: style.borderBottomLeftRadius,
      },
      clip: style.clip,
      clipPath: style.clipPath,
      overflowX: style.overflowX,
      overflowY: style.overflowY,
      transform: style.transform,
      hovered: element.matches(':hover'),
      focusWithin: element.matches(':focus-within'),
      hoveredAncestors: targetAncestors.filter((node) => node.matches(':hover')).map(identity),
      focusedAncestors: focusedAncestors.map(identity),
    },
    points: points.map(({ hit, ...point }) => ({
      ...point,
      hit: hit ? identity(hit) : null,
      ancestors: ancestors(hit).map(identity),
    })),
    viewport: {
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      root: root
        ? {
            ...identity(root),
            scrollTop: root.scrollTop,
            scrollLeft: root.scrollLeft,
            clientWidth: root.clientWidth,
            clientHeight: root.clientHeight,
            scrollWidth: root.scrollWidth,
            scrollHeight: root.scrollHeight,
            scrollBehavior: getComputedStyle(root).scrollBehavior,
          }
        : null,
      documentScrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
      visual: viewport
        ? {
            offsetLeft: viewport.offsetLeft,
            offsetTop: viewport.offsetTop,
            pageLeft: viewport.pageLeft,
            pageTop: viewport.pageTop,
            width: viewport.width,
            height: viewport.height,
            scale: viewport.scale,
          }
        : null,
    },
    fontStatus: document.fonts.status,
    chrome,
    metadataCompletedAt: performance.now(),
  };
  return observation;
};

for (const width of [390, 1194]) {
  for (const entry of ['Cook', 'Cook mode']) {
    test(`${entry} preserves servings and units through Cook and back at ${width}px (#1173)`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 1030 });
      const path = await gotoSeededRecipe(page);
      expect(path, 'The handoff regression requires the public seeded recipe').not.toBeNull();

      const metric = page.getByRole('button', { name: 'Metric', exact: true });
      await metric.click();
      await expect(metric).toHaveAttribute('aria-pressed', 'true');
      const initialServings = Number(await servingCount(page).textContent());
      expect(initialServings).toBeGreaterThan(0);
      const initialAmounts = await amounts(page).allTextContents();
      expect(initialAmounts.length).toBeGreaterThan(0);
      const more = page.getByRole('button', { name: 'More servings' });
      const preparationSamples: {
        increment: number;
        observations: ReturnType<typeof observeMoreHitState>[];
      }[] = [];
      let activeIncrement = 0;
      let phase = 'center target in scroll containers';
      const retainPreparation = async (outcome: 'passed' | 'failed') => {
        await testInfo.attach('more-preparation-hit-state', {
          body: Buffer.from(
            JSON.stringify({
              diagnosticIssue: 1187,
              route: page.url(),
              viewport: page.viewportSize(),
              outcome,
              increment: activeIncrement,
              phase,
              nodeCapturedAt: new Date().toISOString(),
              nodeClock: 'Node wall clock at post-journey attachment; not browser monotonic time',
              observationStatus: preparationSamples.some((sample) => sample.observations.length)
                ? 'Hit observations retained; inspect each increment, boolean and point'
                : 'No hit observations; no poll observation returned',
              timingCaveat:
                'Read-only diagnostics sample all nine points even after a miss; metadata reads and serialization add timing perturbation. Chrome context is bounded to six ancestors and twelve entries; absent entries do not prove absence of obstruction.',
              preparationSamples,
            }),
          ),
          contentType: 'application/json',
        });
      };
      try {
        for (let increment = 1; increment <= 2; increment++) {
          const samples: (typeof preparationSamples)[number] = { increment, observations: [] };
          preparationSamples.push(samples);
          activeIncrement = increment;
          phase = 'center target in scroll containers';
          // Nearest-only scrolling can leave a viewport-contained target under the sticky header.
          await more.evaluate((element) =>
            element.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' }),
          );
          phase = 'full viewport assertion';
          await expect(more).toBeInViewport({ ratio: 1 });
          phase = 'unobscured hit predicate';
          await expect
            .poll(
              async () => {
                const observation = await more.evaluate(observeMoreHitState);
                samples.observations.push(observation);
                return observation.unobscured;
              },
              { message: 'More servings must be unobscured before each native pointer action' },
            )
            .toBe(true);
          phase = 'native More action and servings assertion';
          // Keep the proven hit target; automatic click scrolling can hide it under the header.
          await more.click({ scroll: 'none' });
          await expect(servingCount(page)).toHaveText(String(initialServings + increment));
        }
        phase = 'remaining native Cook journey';
        await expect(servingCount(page)).toHaveText(String(initialServings + 2));
        const selectedAmounts = await amounts(page).allTextContents();
        expect(selectedAmounts).not.toEqual(initialAmounts);
        await expect(metric).toHaveAttribute('aria-pressed', 'true');

        await page.getByRole('link', { name: entry, exact: true }).click();
        await expect(page).toHaveURL(`${path}/cook`);
        await expect(page.getByTestId('cook-mode-start')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Metric', exact: true })).toHaveAttribute(
          'aria-pressed',
          'true',
        );
        await expect(servingCount(page)).toHaveText(String(initialServings + 2));
        await expect(amounts(page)).toHaveText(selectedAmounts);
        await page.getByTestId('cook-mode-start').click();

        const ingredients = page.getByRole('button', {
          name: 'Ingredients list and recipe scaling',
        });
        await ingredients.filter({ visible: true }).first().click();
        await expect(amounts(page)).toHaveText(selectedAmounts);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).not.toBeVisible();
        await ingredients.filter({ visible: true }).first().click();
        await expect(page.getByRole('button', { name: 'Metric', exact: true })).toHaveAttribute(
          'aria-pressed',
          'true',
        );
        await page.getByRole('button', { name: 'More servings' }).click();
        const cookAmounts = await amounts(page).allTextContents();
        await page.keyboard.press('Escape');
        await page.reload();
        await ingredients.filter({ visible: true }).first().click();
        await expect(servingCount(page)).toHaveText(String(initialServings + 3));
        await expect(amounts(page)).toHaveText(cookAmounts);
        await page.keyboard.press('Escape');
        await page.getByRole('link', { name: 'Exit cook mode' }).click();
        await expect(page).toHaveURL(path!);
        await expect(page.getByRole('button', { name: 'Metric', exact: true })).toHaveAttribute(
          'aria-pressed',
          'true',
        );
        await expect(servingCount(page)).toHaveText(String(initialServings + 3));
        await expect(amounts(page)).toHaveText(cookAmounts);
        await page.goBack();
        await ingredients.filter({ visible: true }).first().click();
        await expect(amounts(page)).toHaveText(cookAmounts);
      } catch (failure) {
        try {
          await retainPreparation('failed');
        } catch (attachmentFailure) {
          console.error('More preparation diagnostic attachment failed:', attachmentFailure);
        }
        throw failure;
      }
      phase = 'native journey complete';
      await retainPreparation('passed');
    });
  }
}
