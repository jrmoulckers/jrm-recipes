import * as React from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Clock3, Play, Star, Users } from 'lucide-react';

import { cn, formatMinutes } from '~/lib/utils';
import { ratingDisplay, ratingSummary, summaryFromAggregates } from '~/lib/ratings';
import { type CardDietaryData } from '~/lib/dietary-presentation';
import { recipeCookPath, recipeDetailPath } from '~/lib/recipe-path';
import { matchFieldLabel, splitHighlight, type RecipeMatchReason } from '~/lib/search-match';
import { Badge } from '~/components/ui/badge';
import { FavoriteButton } from '~/components/collections/favorite-button';
import { RecipeImage } from '~/components/recipe/recipe-image';
import { QuickPlanButton, type QuickPlanDay } from '~/components/recipe/quick-plan-button';
import { CardDietaryBadge, type CardDietaryMember } from '~/components/recipe/card-dietary-badge';
import { CardMacroLine } from '~/components/recipe/card-macro-line';
import { type MacroNutrientKey } from '~/server/recipes/search';
import { type MacroCardSummary } from '~/server/recipes/macro-search';

/**
 * Context for the card-level "add to this week's plan" control (#379). Supplied
 * by browse pages for signed-in users with a database. Omit it and no quick-plan
 * affordance renders.
 */
export type QuickPlanContext = {
  days: QuickPlanDay[];
  defaultDate: string;
};

export type CardRecipe = {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  coverImageUrl: string | null;
  cuisine?: string | null;
  totalMinutes: number | null;
  servings: number | null;
  difficulty: 'easy' | 'medium' | 'hard' | null;
  visibility: string;
  author?: { name: string | null; slug?: string | null } | null;
  tags?: {
    tag: {
      name: string;
      slug?: string;
      category?: 'meal' | 'cuisine' | 'dietary' | 'general';
    };
  }[];
  dietaryFlags?: string[] | null;
  /** Denormalized, owner-excluded rating aggregates (issue #154). Preferred. */
  ratingCount?: number;
  ratingSum?: number;
  /** Legacy raw ratings, used only when aggregates aren't provided. */
  ratings?: { value: number }[];
  dietary?: CardDietaryData;
};

export function RecipeCard({
  recipe,
  favorited = false,
  canFavorite = false,
  quickPlan,
  priority = false,
  matchReason,
  members,
  macro,
  macroNutrients,
}: {
  recipe: CardRecipe;
  /** Initial favorited state for the heart overlay. */
  favorited?: boolean;
  /** Show the favorite (heart) toggle over the cover image. */
  canFavorite?: boolean;
  /**
   * When set, renders a quick "add to this week's plan" control over the card
   * (#379). Only supplied for signed-in users when a database is configured.
   */
  quickPlan?: QuickPlanContext;
  /**
   * Prioritize the cover image for LCP: render it eagerly with
   * `fetchpriority="high"` and a preload hint instead of lazy-loading. Only set
   * this for genuinely above-the-fold cards (e.g. the first row of the grid).
   */
  priority?: boolean;
  /**
   * Optional "why this matched" hint for search results. When set, the matched
   * term is highlighted in the title and a subtle reason line is shown for
   * non-title matches. Omitted on browse/discover/collection cards.
   */
  matchReason?: RecipeMatchReason | null;
  /**
   * Family members to power the "safe for [name]" badge (#431). When supplied
   * and one is active, the card shows an allergen safety signal. Omit it (the
   * default) and no badge renders.
   */
  members?: CardDietaryMember[];
  signedIn?: boolean;
  /**
   * Per-serving figures behind a macro-filtered result, with the provenance and
   * confidence that make them honest (#1047). Only supplied by search when the
   * viewer actually ranked on nutrition; omitted everywhere else.
   */
  macro?: MacroCardSummary | null;
  /** Which nutrients the macro line prints — the ones the search ranked on. */
  macroNutrients?: MacroNutrientKey[];
}) {
  const t = useTranslations('recipe');
  const tNames = useTranslations('classificationNames');
  const tDifficulty = useTranslations('recipeDetail.difficulty');
  const summary =
    recipe.ratingCount != null && recipe.ratingSum != null
      ? summaryFromAggregates(recipe.ratingCount, recipe.ratingSum)
      : ratingSummary(recipe.ratings ?? []);
  const rating = ratingDisplay(summary);
  const titleSegments = matchReason ? splitHighlight(recipe.title, matchReason.term) : null;
  const titleId = React.useId();
  const classificationTags = (recipe.tags ?? []).map(({ tag }) => tag);
  const cardClassifications = [
    ...classificationTags.filter((tag) => tag.category === 'meal'),
    ...classificationTags.filter((tag) => tag.category === 'cuisine'),
  ].slice(0, 2);

  return (
    <div className="group/card group relative h-full rounded-xl transition-transform duration-200 hover:-translate-y-0.5 motion-reduce:transition-none">
      {/* Keep the detail destination as a native, card-sized link while visible
          content and controls remain its siblings. This preserves link browser
          affordances without nesting future interactive card controls. */}
      <Link
        href={recipeDetailPath({
          id: recipe.id,
          slug: recipe.slug,
          cook: recipe.author?.slug,
        })}
        aria-labelledby={titleId}
        className="absolute inset-0 z-1 rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-hidden"
      />
      {canFavorite && (
        <FavoriteButton
          recipeId={recipe.id}
          recipeSlug={recipe.slug}
          initialFavorited={favorited}
          className="absolute inset-e-2 top-2 z-10"
        />
      )}
      {quickPlan && (
        <QuickPlanButton
          recipeId={recipe.id}
          recipeTitle={recipe.title}
          days={quickPlan.days}
          defaultDate={quickPlan.defaultDate}
          className={cn(
            'absolute inset-s-2 top-2 z-10',
            recipe.visibility !== 'public' && 'top-11',
          )}
        />
      )}
      {/* One-tap Cook (#118): a real, focusable link that jumps straight to the
          immersive cook route. Kept a sibling of the card link (never nested) to
          avoid anchor-in-anchor. Overlays the image region via a pointer-events
          gate. Always visible on touch, hover/focus-revealed on desktop. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 aspect-16/10">
        <Link
          href={recipeCookPath({
            id: recipe.id,
            slug: recipe.slug,
            cook: recipe.author?.slug,
          })}
          aria-label={t('recipeCard.cookAria', { title: recipe.title })}
          className="pointer-events-auto absolute inset-e-2 bottom-2 inline-flex items-center gap-1 rounded-full bg-background/90 px-2.5 py-1 text-xs font-semibold text-foreground shadow-token backdrop-blur-sm transition-[opacity,transform,background-color] duration-200 hover:bg-background hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-hidden motion-reduce:transition-none sm:opacity-0 sm:group-focus-within/card:opacity-100 sm:group-hover/card:opacity-100"
        >
          <Play className="size-3.5" aria-hidden />
          {t('common.cook')}
        </Link>
      </div>
      <div className="flex h-full flex-col overflow-hidden rounded-xl border border-border bg-card shadow-token transition-[box-shadow,background-color,border-color] duration-200 group-hover/card:shadow-token-lg group-active/card:bg-muted/40 group-active/card:shadow-token">
        <div className="relative aspect-16/10 overflow-hidden">
          {/* Decorative: the adjacent recipe title names the stretched link. */}
          <RecipeImage
            alt=""
            src={recipe.coverImageUrl}
            fallbackKey={recipe.id}
            fallbackContext={{
              title: recipe.title,
              cuisine: recipe.cuisine,
              tags: recipe.tags?.map(({ tag }) => tag.name),
            }}
            fill
            priority={priority}
            sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
            className="object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
          {recipe.visibility !== 'public' && (
            <span className="absolute inset-s-2 top-2">
              <Badge variant="muted" className="capitalize backdrop-blur-sm">
                {recipe.visibility}
              </Badge>
            </span>
          )}
        </div>

        <div className="flex flex-1 flex-col gap-2 p-4">
          <h3
            id={titleId}
            className="line-clamp-1 font-display text-lg leading-tight font-semibold wrap-break-word"
          >
            {titleSegments
              ? titleSegments.map((seg, i) =>
                  seg.hit ? (
                    <mark key={i} className="rounded bg-primary/15 px-0.5 text-foreground">
                      {seg.text}
                    </mark>
                  ) : (
                    <React.Fragment key={i}>{seg.text}</React.Fragment>
                  ),
                )
              : recipe.title}
          </h3>
          {matchReason && matchReason.field !== 'title' && (
            <p className="text-xs text-muted-foreground">
              {t('recipeCard.matches', {
                field: t(`recipeCard.matchField.${matchFieldLabel(matchReason.field)}`),
              })}{' '}
              <span className="font-medium text-foreground/80">{matchReason.term}</span>
            </p>
          )}
          {macro && macroNutrients && macroNutrients.length > 0 && (
            <CardMacroLine macro={macro} nutrients={macroNutrients} />
          )}
          {recipe.description && (
            <p className="line-clamp-2 text-sm wrap-break-word text-muted-foreground">
              {recipe.description}
            </p>
          )}
          {cardClassifications.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {cardClassifications.map((item) => (
                <Badge
                  key={`${item.category}:${item.slug ?? item.name}`}
                  variant={item.category === 'meal' ? 'default' : 'secondary'}
                >
                  {item.slug && tNames.has(item.slug) ? tNames(item.slug) : item.name}
                </Badge>
              ))}
            </div>
          )}
          {recipe.dietary && (
            // This is the sibling slot for dietary UI. The current read-only
            // badge passes pointer input through to the card link; native
            // links/buttons added here remain independently operable.
            <div className="pointer-events-none relative z-10 w-fit [&_a]:pointer-events-auto [&_button]:pointer-events-auto">
              <CardDietaryBadge
                members={members ?? []}
                dietary={recipe.dietary}
                signedIn={canFavorite}
              />
            </div>
          )}
          <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-muted-foreground">
            {recipe.totalMinutes != null && (
              <span className="inline-flex items-center gap-1">
                <Clock3 className="size-3.5" /> {formatMinutes(recipe.totalMinutes)}
              </span>
            )}
            {recipe.servings != null && (
              <span className="inline-flex items-center gap-1">
                <Users className="size-3.5" /> {recipe.servings}
              </span>
            )}
            {rating.unrated ? (
              <span className="text-muted-foreground">{t('recipeCard.unrated')}</span>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <StarRating filled={rating.filled} label={rating.label} />
                <span className="tabular-nums">
                  {rating.average.toFixed(1)}
                  <span className="text-muted-foreground"> ({rating.count})</span>
                </span>
              </span>
            )}
            {recipe.difficulty && <span>{tDifficulty(recipe.difficulty)}</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Compact, read-only 5-star row summarising a recipe's average rating. */
function StarRating({ filled, label }: { filled: number; label: string }) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={label} role="img">
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          aria-hidden
          className={cn(
            'size-3.5',
            n <= filled ? 'fill-warning text-warning' : 'fill-transparent text-muted-foreground/40',
          )}
        />
      ))}
    </span>
  );
}
