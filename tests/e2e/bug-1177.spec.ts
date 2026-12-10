import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1194, height: 1030 } });

test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error('Search fault injection requires the loopback E2E server.');
  }
});

for (const failure of ['HTTP error', 'network rejection'] as const) {
  test(`bug #1177: search distinguishes ${failure} from empty and retries without losing focus`, async ({
    page,
    baseURL,
  }) => {
    await page.goto('/');
    const searchRoute = `${baseURL}/api/recipes/search?*`;
    let requests = 0;
    await page.route(searchRoute, async (route) => {
      requests += 1;
      if (requests === 1) {
        if (failure === 'HTTP error') await route.fulfill({ status: 503, body: '' });
        else await route.abort('failed');
      } else {
        await route.fulfill({
          json: {
            items: [
              {
                id: 'carbonara',
                title: 'Spaghetti Carbonara',
                slug: 'spaghetti-carbonara',
                imageUrl: null,
                cuisine: null,
                tags: [],
              },
            ],
          },
        });
      }
    });
    try {
      await page.getByRole('button', { name: 'Search recipes and pages' }).click();
      const dialog = page.getByRole('dialog');
      const input = dialog.getByRole('combobox');
      await input.fill('Carbonara');
      await expect(dialog.getByRole('status')).toHaveText(
        'Recipe search is unavailable. Try again.',
      );
      await expect(dialog.getByText('No results for “Carbonara”')).toHaveCount(0);
      await expect(input).toHaveValue('Carbonara');
      await expect(input).toBeFocused();
      await expect(
        dialog.getByRole('option', { name: 'Search all recipes for “Carbonara”' }),
      ).toBeVisible();
      await page.setViewportSize({ width: 375, height: 667 });
      const retry = dialog.getByRole('button', { name: 'Try again' });
      await expect(retry).toBeVisible();
      const bounds = await retry.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(667);
      await input.press('Tab');
      await expect(retry).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog.getByRole('option', { name: 'Spaghetti Carbonara' })).toBeVisible();
      await expect(input).toBeFocused();
      await expect(dialog.getByRole('status')).toBeEmpty();
      expect(requests).toBe(2);
      await input.press('Escape');
      await expect(dialog).toHaveCount(0);
    } finally {
      await page.unroute(searchRoute);
    }
  });
}

test('bug #1177: successful empty response preserves search-all keyboard handoff', async ({
  page,
  baseURL,
}) => {
  await page.goto('/');
  const searchRoute = `${baseURL}/api/recipes/search?*`;
  await page.route(searchRoute, (route) => route.fulfill({ json: { items: [] } }));
  try {
    await page.getByRole('button', { name: 'Search recipes and pages' }).click();
    const dialog = page.getByRole('dialog');
    const input = dialog.getByRole('combobox');
    await input.fill('Carbonara unavailable');
    await expect(dialog.getByText('No results for “Carbonara unavailable”')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await input.press('Enter');
    await expect(page).toHaveURL((url) => url.searchParams.get('q') === 'Carbonara unavailable');
  } finally {
    await page.unroute(searchRoute);
  }
});

for (const copy of [
  {
    locale: 'de',
    trigger: 'Rezepte und Seiten suchen',
    unavailable: 'Die Rezeptsuche ist nicht verfügbar. Versuche es erneut.',
    retry: 'Erneut versuchen',
    empty: 'Keine Ergebnisse für „Carbonara“',
  },
  {
    locale: 'es',
    trigger: 'Buscar recetas y páginas',
    unavailable: 'La búsqueda de recetas no está disponible. Inténtalo de nuevo.',
    retry: 'Reintentar',
    empty: 'Sin resultados para «Carbonara»',
  },
  {
    locale: 'ar',
    trigger: 'ابحث في الوصفات والصفحات',
    unavailable: 'البحث عن الوصفات غير متاح. حاول مرة أخرى.',
    retry: 'أعد المحاولة',
    empty: 'لا نتائج لـ »Carbonara«',
  },
] as const) {
  test(`bug #1177: ${copy.locale} localizes unavailable feedback and recovery on mobile`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([
      { name: 'NEXT_LOCALE', value: copy.locale, url: new URL('/', baseURL).href },
    ]);
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', copy.locale);
    if (copy.locale === 'ar') await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const searchRoute = `${baseURL}/api/recipes/search?*`;
    let requests = 0;
    await page.route(searchRoute, async (route) => {
      requests += 1;
      if (requests === 1) await route.fulfill({ status: 503, body: '' });
      else await route.fulfill({ json: { items: [] } });
    });
    try {
      await page.getByRole('button', { name: copy.trigger }).click();
      const dialog = page.getByRole('dialog');
      const input = dialog.getByRole('combobox');
      await input.fill('Carbonara');
      await expect(dialog.getByRole('status')).toHaveText(copy.unavailable);
      await expect(dialog.getByText('Recipe search is unavailable. Try again.')).toHaveCount(0);
      const retry = dialog.getByRole('button', { name: copy.retry });
      await expect(retry).toBeInViewport();
      await retry.click();
      await expect(dialog.getByText(copy.empty)).toBeVisible();
      await expect(dialog.getByRole('status')).toBeEmpty();
      await expect(input).toHaveValue('Carbonara');
      await expect(input).toBeFocused();
      expect(requests).toBe(2);
    } finally {
      await page.unroute(searchRoute);
    }
  });
}
