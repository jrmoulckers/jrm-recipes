import { cleanup, fireEvent, render as rtlRender, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RecipeCard, type CardRecipe } from './recipe-card';
import { useActiveMemberStore } from '~/lib/active-member-store';
import type { ReactElement } from 'react';
import { IntlWrapper } from '~/test/intl';
import { namespacesForPathname, pickMessages } from '~/i18n/messages';
import en from '~/messages/en.json';
import es from '~/messages/es.json';
import de from '~/messages/de.json';
import ar from '~/messages/ar.json';

function render(ui: ReactElement) {
  return rtlRender(<IntlWrapper>{ui}</IntlWrapper>);
}

// RecipeCard imports FavoriteButton, which pulls in a server action + router;
// stub the pieces so the card can render in jsdom.
vi.mock('~/server/collections/actions', () => ({
  toggleFavoriteAction: vi.fn().mockResolvedValue({ ok: true, favorited: true }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  useActiveMemberStore.setState({ activeMemberId: null });
  // A `priority` next/image injects a preload <link> into <head> via React's
  // resource system. Drop them between tests so each asserts a clean head.
  document.head.querySelectorAll('link[rel="preload"][as="image"]').forEach((el) => el.remove());
});

function makeRecipe(overrides: Partial<CardRecipe> = {}): CardRecipe {
  return {
    id: 'r1',
    slug: 'sourdough',
    title: 'Sourdough',
    description: 'Crusty loaf',
    coverImageUrl: 'https://img.test/default.jpg',
    totalMinutes: 120,
    servings: 2,
    difficulty: 'medium',
    visibility: 'public',
    ...overrides,
  };
}

/** Image preload hints (`<link rel="preload" as="image">`) currently in <head>. */
function preloadImageLinks() {
  return Array.from(
    document.head.querySelectorAll<HTMLLinkElement>('link[rel="preload"][as="image"]'),
  );
}

describe.each([
  ['en', en],
  ['es', es],
  ['de', de],
  ['ar', ar],
] as const)('RecipeCard difficulty in %s (#1228)', (locale, messages) => {
  it.each(['easy', 'medium', 'hard'] as const)(
    'translates the %s enum from the real catalog',
    (difficulty) => {
      rtlRender(
        <IntlWrapper locale={locale} messages={messages}>
          <RecipeCard recipe={makeRecipe({ difficulty })} />
        </IntlWrapper>,
      );

      expect(
        screen.getByText(messages.recipeDetail.difficulty[difficulty], { exact: true }),
      ).toBeVisible();
      expect(screen.queryByText(difficulty, { exact: true })).not.toBeInTheDocument();
    },
  );

  it('omits a null difficulty without adding a placeholder', () => {
    rtlRender(
      <IntlWrapper locale={locale} messages={messages}>
        <RecipeCard recipe={makeRecipe({ difficulty: null })} />
      </IntlWrapper>,
    );

    const metadata = screen.getByText(messages.recipe.recipeCard.unrated).parentElement;
    expect(metadata?.children).toHaveLength(3);
    for (const label of Object.values(messages.recipeDetail.difficulty)) {
      expect(screen.queryByText(label, { exact: true })).not.toBeInTheDocument();
    }
  });

  it('preserves authored content, metadata, classifications and keyboard destinations', async () => {
    const user = userEvent.setup();
    const recipe = makeRecipe({
      author: { name: 'Julia', slug: 'julia' },
      ratingCount: 2,
      ratingSum: 9,
      tags: [{ tag: { name: 'Italian', slug: 'italian', category: 'cuisine' } }],
    });
    const original = structuredClone(recipe);
    const { container } = rtlRender(
      <IntlWrapper locale={locale} messages={messages}>
        <RecipeCard
          recipe={recipe}
          canFavorite
          quickPlan={{
            days: [{ value: '2026-09-08', label: 'Tue, Sep 8' }],
            defaultDate: '2026-09-08',
          }}
        />
      </IntlWrapper>,
    );

    expect(screen.getByRole('heading', { name: 'Sourdough' })).toBeVisible();
    expect(screen.getByText('Crusty loaf')).toBeVisible();
    expect(screen.getByText('2 hr', { exact: true })).toBeVisible();
    expect(screen.getByText('2', { exact: true })).toBeVisible();
    expect(screen.getByRole('img', { name: '4.5 out of 5 stars, 2 ratings' })).toBeVisible();
    expect(screen.getByText(messages.classificationNames.italian)).toBeVisible();
    expect(screen.getByText(messages.recipeDetail.difficulty.medium)).toBeVisible();

    const detail = screen.getByRole('link', { name: 'Sourdough' });
    const favorite = screen.getByRole('button', { name: messages.collections.favorite.a11y.save });
    const plan = screen.getByRole('button', { name: messages.recipe.quickPlan.addThisWeek });
    const cook = screen.getByRole('link', {
      name: messages.recipe.recipeCard.cookAria.replace('{title}', recipe.title),
    });
    expect(detail).toHaveAttribute('href', '/recipes/julia/sourdough');
    expect(cook).toHaveAttribute('href', '/recipes/julia/sourdough/cook');
    expect(container.querySelector('a a, a button, button a, button button')).toBeNull();
    for (const control of [detail, favorite, plan, cook]) {
      await user.tab();
      expect(control).toHaveFocus();
    }
    expect(recipe).toEqual(original);
  });

  it.each([
    '/',
    '/collections',
    '/collections/family',
    '/cooks/julia',
    '/discover',
    '/recipes',
    '/recipes/cook-with',
    '/recipes/julia/sourdough',
  ])('delivers the difficulty messages through the scoped provider for %s', (pathname) => {
    const namespaces = namespacesForPathname(pathname);
    expect(namespaces).not.toBeNull();
    expect(namespaces).toContain('recipeDetail');
    rtlRender(
      <IntlWrapper locale={locale} messages={pickMessages(messages, namespaces)}>
        <RecipeCard recipe={makeRecipe()} />
      </IntlWrapper>,
    );

    expect(
      screen.getByText(messages.recipeDetail.difficulty.medium, { exact: true }),
    ).toBeVisible();
  });
});

describe('RecipeCard interactions', () => {
  const quickPlan = {
    days: [{ value: '2026-09-08', label: 'Tue, Sep 8' }],
    defaultDate: '2026-09-08',
  };

  it('uses a named native link with the exact recipe target as the stretched hit area', () => {
    render(
      <RecipeCard
        recipe={makeRecipe({ author: { name: 'Julia', slug: 'julia' } })}
        matchReason={{ field: 'title', term: 'dough' }}
      />,
    );

    const heading = screen.getByRole('heading', { level: 3, name: 'Sourdough' });
    const detailLink = screen.getByRole('link', { name: 'Sourdough' });

    expect(detailLink).toHaveAttribute('href', '/recipes/julia/sourdough');
    expect(detailLink).toHaveAttribute('aria-labelledby', heading.id);
    expect(detailLink).toHaveClass('absolute', 'inset-0', 'focus-visible:ring-2');
    expect(detailLink).not.toContainElement(heading);
  });

  it('exposes the read-only star summary with an image role', () => {
    render(<RecipeCard recipe={makeRecipe({ ratingCount: 2, ratingSum: 9 })} />);

    expect(screen.getByRole('img', { name: '4.5 out of 5 stars, 2 ratings' })).toBeVisible();
  });

  it('keeps links and buttons as siblings in a predictable keyboard order', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <RecipeCard
        recipe={makeRecipe({ author: { name: 'Julia', slug: 'julia' } })}
        canFavorite
        quickPlan={quickPlan}
      />,
    );

    const detailLink = screen.getByRole('link', { name: 'Sourdough' });
    const favoriteButton = screen.getByRole('button', { name: 'Save to favorites' });
    const quickPlanButton = screen.getByRole('button', { name: "Add to this week's plan" });
    const cookLink = screen.getByRole('link', { name: 'Cook Sourdough' });

    expect(container.querySelector('a a, a button, button a, button button')).toBeNull();

    await user.tab();
    expect(detailLink).toHaveFocus();
    await user.tab();
    expect(favoriteButton).toHaveFocus();
    await user.tab();
    expect(quickPlanButton).toHaveFocus();
    await user.tab();
    expect(cookLink).toHaveFocus();
  });

  it('does not activate the detail link when sibling controls are clicked', () => {
    render(
      <RecipeCard
        recipe={makeRecipe({ author: { name: 'Julia', slug: 'julia' } })}
        canFavorite
        quickPlan={quickPlan}
      />,
    );

    const detailLink = screen.getByRole('link', { name: 'Sourdough' });
    const onDetailClick = vi.fn((event: Event) => event.preventDefault());
    detailLink.addEventListener('click', onDetailClick);

    fireEvent.click(screen.getByRole('button', { name: 'Save to favorites' }));
    fireEvent.click(screen.getByRole('button', { name: "Add to this week's plan" }));

    const cookLink = screen.getByRole('link', { name: 'Cook Sourdough' });
    cookLink.addEventListener('click', (event) => event.preventDefault(), { once: true });
    fireEvent.click(cookLink);

    expect(onDetailClick).not.toHaveBeenCalled();
  });

  it('keeps the interactive assessment badge outside the recipe link', () => {
    useActiveMemberStore.setState({ activeMemberId: 'member_1' });
    const { container } = render(
      <RecipeCard
        recipe={makeRecipe({
          dietary: {
            ingredients: [{ id: 'ingredient_1', name: 'tofu' }],
            assessments: [
              {
                ruleId: 'composition:vegan',
                source: 'deterministic',
                verdict: 'meets',
                confidence: 'high',
                recognizedIngredients: 1,
                totalIngredients: 1,
                attentionIngredients: [],
              },
            ],
          },
        })}
        members={[
          {
            id: 'member_1',
            name: 'Ada',
            allergens: [],
            diets: ['vegan'],
            customRestrictions: [],
          },
        ]}
      />,
    );

    const assessment = screen.getByRole('button', { name: /Ada: 1 dietary check/ });
    expect(assessment.closest('a')).toBeNull();
    expect(container.querySelector('a button, button a')).toBeNull();
  });
});

describe('RecipeCard LCP priority', () => {
  it('lazy-loads the cover image by default (below-the-fold cards)', () => {
    const { container } = render(
      <RecipeCard recipe={makeRecipe({ coverImageUrl: 'https://img.test/lazy-card.jpg' })} />,
    );

    const img = container.querySelector('img');
    expect(img).toHaveAttribute('loading', 'lazy');
    expect(
      preloadImageLinks().some((l) => l.getAttribute('imagesrcset')?.includes('lazy-card.jpg')),
    ).toBe(false);
  });

  it('eagerly loads and preloads the cover image when priority is set (LCP)', () => {
    const { container } = render(
      <RecipeCard
        recipe={makeRecipe({
          coverImageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/lcp-card.jpg',
        })}
        priority
      />,
    );

    const img = container.querySelector('img');
    // next/image omits the loading attribute for priority images (eager).
    expect(img).not.toHaveAttribute('loading', 'lazy');
    // The prioritized image gets a preload hint so it isn't blocked by hydration.
    expect(
      preloadImageLinks().some((l) => l.getAttribute('imagesrcset')?.includes('lcp-card.jpg')),
    ).toBe(true);
  });

  it('eagerly loads a bundled fallback when the recipe has no cover', () => {
    const { container } = render(
      <RecipeCard
        recipe={makeRecipe({
          coverImageUrl: null,
          title: 'Blueberry Buttermilk Pancakes',
        })}
        priority
      />,
    );

    const img = container.querySelector('img');
    expect(decodeURIComponent(img?.getAttribute('src') ?? '')).toMatch(
      /\/img\/recipe-fallbacks\/breakfast-/,
    );
    expect(img).toHaveAttribute('data-fallback');
    expect(img).toHaveClass('scale-[1.02]');
    expect(preloadImageLinks()).toHaveLength(1);
  });
});
