import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createTranslator } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SUPPORTED_LOCALES, type Locale } from '~/config/i18n';
import { namespacesForPathname, pickMessages } from '~/i18n/messages';
import { DIETARY_TAGS, DIETARY_TAG_LABELS } from '~/lib/substitutions';
import ar from '~/messages/ar.json';
import de from '~/messages/de.json';
import en from '~/messages/en.json';
import es from '~/messages/es.json';
import { parseRecipeSearch } from '~/server/recipes/search';
import { IntlWrapper } from '~/test/intl';
import { RecipeSearchControls } from './recipe-search-controls';

const navigation = vi.hoisted(() => ({
  query: '',
  push: vi.fn<(href: string, options: { scroll: boolean }) => void>(),
}));
vi.mock('next/navigation', () => {
  const router = { push: navigation.push };
  return {
    useRouter: () => router,
    usePathname: () => '/recipes',
    useSearchParams: () => new URLSearchParams(navigation.query),
  };
});
vi.mock('~/components/recipe/saved-searches', () => ({ SavedSearches: () => null }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));

const catalogs = { en, es, de, ar };

function controls(
  locale: Locale,
  names: Record<string, string> = catalogs[locale].classificationNames,
) {
  const params = new URLSearchParams(navigation.query);
  const source = { ...catalogs[locale], classificationNames: names };
  const namespaces = namespacesForPathname('/recipes');
  expect(namespaces).toContain('classificationNames');
  return (
    <IntlWrapper locale={locale} messages={pickMessages(source, namespaces)}>
      <RecipeSearchControls
        search={parseRecipeSearch({
          ...Object.fromEntries(params),
          diet: params.getAll('diet'),
        })}
        facets={{ cuisines: [], meals: [], tags: [] }}
      />
    </IntlWrapper>
  );
}

function lastParams() {
  return new URL(navigation.push.mock.lastCall![0], 'https://example.com').searchParams;
}

beforeEach(() => {
  navigation.query = '';
  navigation.push.mockClear();
});
afterEach(cleanup);

describe.each(SUPPORTED_LOCALES)('dietary active chips in %s (#1230)', (locale) => {
  const catalog = catalogs[locale];
  const t = createTranslator({ locale, messages: catalog, namespace: 'recipeSearch' });

  it.each(DIETARY_TAGS)('uses the real route-scoped catalog for %s', (diet) => {
    navigation.query = `diet=${diet}`;
    render(controls(locale));
    const value = catalog.classificationNames[diet];
    expect(value).toBeTruthy();
    const chips = screen.getByRole('list', { name: t('activeFiltersAria') });
    expect(within(chips).getByRole('button')).toHaveTextContent(t('chip.diet', { value }));
    expect(screen.getByRole('status')).toHaveTextContent(value);
    fireEvent.click(
      screen.getByRole('button', {
        name: t('facetAriaAll', { label: t('field.dietary'), count: 1 }),
      }),
    );
    expect(screen.getByRole('checkbox', { name: value, exact: true })).toBeChecked();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it.each(['all', 'any'] as const)(
    'removes only the chosen chip and clears filters in %s mode without translating IDs',
    (mode) => {
      navigation.query = `q=soup&diet=vegetarian&diet=dairy-free&diet=vegan&dietMatch=${mode}&maxTime=30`;
      const { rerender } = render(controls(locale));
      const chips = screen.getByRole('list', { name: t('activeFiltersAria') });
      fireEvent.click(
        within(chips).getByRole('button', {
          name: `${t('chip.diet', { value: catalog.classificationNames.vegetarian })} ${t('removeFilter')}`,
          exact: true,
        }),
      );
      expect(lastParams().getAll('diet')).toEqual(['dairy-free', 'vegan']);
      expect(lastParams().get('dietMatch')).toBe(mode);
      expect(lastParams().get('q')).toBe('soup');
      expect(lastParams().get('maxTime')).toBe('30');
      navigation.query = lastParams().toString();
      rerender(controls(locale));
      expect(
        within(chips).getByText(
          t('chip.diet', { value: catalog.classificationNames['dairy-free'] }),
        ),
      ).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: t('clear'), exact: true }));
      expect(navigation.push.mock.lastCall![0]).toBe('/recipes');
      navigation.query = '';
      rerender(controls(locale));
      expect(screen.queryByRole('list', { name: t('activeFiltersAria') })).not.toBeInTheDocument();
    },
  );

  it('uses domain fallbacks when classification names are absent', () => {
    navigation.query = DIETARY_TAGS.map((diet) => `diet=${diet}`).join('&');
    render(controls(locale, {}));
    const chips = screen.getByRole('list', { name: t('activeFiltersAria') });
    for (const diet of DIETARY_TAGS) {
      expect(
        within(chips).getByText(t('chip.diet', { value: DIETARY_TAG_LABELS[diet] })),
      ).toBeVisible();
    }
  });
});
