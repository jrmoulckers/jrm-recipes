'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';

import { cn } from '~/lib/utils';
import { formatQuantity } from '~/lib/units';
import { Badge } from '~/components/ui/badge';
import { ToggleGroup, ToggleGroupItem } from '~/components/ui/toggle-group';
import { useActiveMemberStore } from '~/lib/active-member-store';
import {
  caloriePercentOfGoal,
  formatNutrient,
  hasNutrition,
  nutritionFlags,
  nutritionRows,
  scaleNutrition,
  type Nutrition,
  type NutrientLevel,
} from '~/lib/nutrition';
import type { UnresolvedLine } from '~/lib/food-grams';

type Basis = 'serving' | 'whole';

/** Toggle order for the per-serving / whole-recipe basis switch. */
const BASIS_OPTIONS = ['serving', 'whole'] as const;

/** A family member whose effective daily calorie target a serving can be framed against. */
export type CalorieMember = {
  id: string;
  name: string;
  calorieTarget: number | null;
};

/** Badge variant + level key for each dietary band (issue #416). */
const LEVEL_STYLE: Record<NutrientLevel, { variant: 'success' | 'secondary' | 'warning' }> = {
  low: { variant: 'success' },
  moderate: { variant: 'secondary' },
  high: { variant: 'warning' },
};

/**
 * A compact Nutrition Facts panel driven by a recipe's stored *per-serving*
 * numbers (issue #414/#415). Per-serving values are invariant as the cook
 * scales the recipe. That's the whole point, since a calorie goal is
 * per-serving, while the "Whole recipe" toggle multiplies them by the current
 * serving count. Because it reads the same `servings` the ingredients panel
 * scales with, the two never disagree and nothing is double-counted.
 *
 * Renders nothing when the recipe has no nutrition data, so callers can drop it
 * in unconditionally.
 */
export function NutritionPanel({
  nutrition,
  servings,
  servingsNoun,
  className,
  members,
  estimated = false,
  sourced,
  total,
  unresolved,
}: {
  /** Per-serving nutrition as stored on the recipe. */
  nutrition: Nutrition;
  /** The current (possibly scaled) serving count driving whole-recipe totals. */
  servings: number;
  servingsNoun?: string | null;
  className?: string;
  /**
   * Optional family members (issue #430). When any carry a calorie target, the
   * panel frames the shown calories against the active member's target.
   */
  members?: CalorieMember[];
  /**
   * When true, the numbers were auto-estimated from the ingredient list (via the
   * food graph) rather than entered by the cook, so the panel labels them as an
   * estimate. `sourced`/`total` add a "based on N of M ingredients" caveat when
   * some ingredients couldn't be matched.
   */
  estimated?: boolean;
  /** Ingredient lines that fed the estimate (for the coverage caveat). */
  sourced?: number;
  /** Ingredient lines considered (for the coverage caveat). */
  total?: number;
  /**
   * The lines that contributed nothing, named (issue #1027). Shown so the cook
   * sees *which* ingredient is missing — that is fixable by editing one unit,
   * where a bare "estimated from 2 of 5" is not.
   */
  unresolved?: readonly UnresolvedLine[];
}) {
  const t = useTranslations('nutritionPanel');
  const nutrientName = useTranslations('recipeEditor.nutrition');
  const [basis, setBasis] = React.useState<Basis>('serving');
  const activeMemberId = useActiveMemberStore((s) => s.activeMemberId);
  const setActiveMemberId = useActiveMemberStore((s) => s.setActiveMemberId);

  if (!hasNutrition(nutrition)) return null;

  const wholeServings = Number.isFinite(servings) && servings > 0 ? servings : 1;
  const scaled = basis === 'whole' ? scaleNutrition(nutrition, wholeServings) : nutrition;
  const rows = nutritionRows(scaled);

  const noun = servingsNoun ?? t('servingsNoun');
  const flags = nutritionFlags(nutrition);

  // Name the lines that contributed nothing, split by why (#1027). An empty
  // label means the caller had no ingredient text to show, so it is counted in
  // the estimate but cannot be listed here.
  const named = (reason: UnresolvedLine['reason']) =>
    (unresolved ?? []).filter((u) => u.reason === reason && u.label.trim()).map((u) => u.label);
  const unweighed = named('weight');
  const unknownFoods = named('facts');

  // The scaled whole-recipe total for the current (possibly reader-scaled)
  // serving count, shown alongside the per-serving figures so the cook sees both
  // "per serving" and "makes this much in total" at once, and the total tracks
  // the servings stepper live.
  const wholeCalories = scaleNutrition(nutrition, wholeServings).calories;

  // Only members with a usable goal can produce a percentage. The active
  // selection falls back to the first such member so an indicator shows without
  // the cook having to pick one.
  const calorieCandidates = (members ?? []).filter(
    (m): m is CalorieMember & { calorieTarget: number } =>
      typeof m.calorieTarget === 'number' && m.calorieTarget > 0,
  );
  const activeMember =
    calorieCandidates.find((m) => m.id === activeMemberId) ?? calorieCandidates[0] ?? null;
  const caloriePercent = activeMember
    ? caloriePercentOfGoal(scaled.calories, activeMember.calorieTarget)
    : null;

  return (
    <section
      aria-label={t('aria')}
      className={cn('rounded-xl border border-border bg-surface/50 p-4', className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-sm font-semibold tracking-wide uppercase">
          {t('heading')}
        </h3>
        <ToggleGroup
          aria-label={t('basisAria')}
          className="text-xs"
          value={basis}
          onValueChange={(next) => setBasis(next as Basis)}
        >
          {BASIS_OPTIONS.map((b) => (
            <ToggleGroupItem key={b} value={b} className="px-2 py-1">
              {b === 'serving' ? t('perServing') : t('wholeRecipe')}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <p className="mt-1 text-xs text-muted-foreground">
        {basis === 'whole'
          ? t('wholeRecipeBasis', {
              servings: formatQuantity(wholeServings),
              noun,
            })
          : t('amountsPerServing')}
      </p>

      {basis === 'serving' &&
        typeof wholeCalories === 'number' &&
        Number.isFinite(wholeCalories) && (
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t.rich('wholeRecipeTotal', {
              servings: formatQuantity(wholeServings),
              noun,
              calories: formatNutrient(wholeCalories, 0),
              value: (chunks) => (
                <span className="font-medium text-foreground tabular-nums">{chunks}</span>
              ),
            })}
          </p>
        )}

      {caloriePercent != null && activeMember && (
        <p className="mt-3 flex flex-wrap items-center gap-1.5 rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
          <span>
            ≈ <span className="font-semibold text-foreground tabular-nums">{caloriePercent}%</span>{' '}
            {t('ofDailyCaloriesFor')}
          </span>
          {calorieCandidates.length > 1 ? (
            <select
              aria-label={t('memberSelectAria')}
              value={activeMember.id}
              onChange={(e) => setActiveMemberId(e.target.value)}
              className="rounded-md border border-border bg-surface px-1.5 py-0.5 font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-hidden"
            >
              {calorieCandidates.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="font-medium text-foreground">{activeMember.name}</span>
          )}
          {basis === 'whole' ? <span>{t('wholeRecipeSuffix')}</span> : null}
        </p>
      )}

      {flags.length > 0 && (
        <div className="mt-3">
          <p className="text-xs text-muted-foreground">{t('flagsAria')}</p>
          <ul aria-label={t('flagsAria')} className="mt-1 flex flex-wrap gap-1.5">
            {flags.map((flag) => {
              const style = LEVEL_STYLE[flag.level];
              return (
                <li key={flag.key}>
                  <Badge variant={style.variant}>
                    {t('flag', {
                      level: t(`level.${flag.level}`),
                      nutrient: nutrientName(flag.key),
                      percent: flag.percentDV,
                    })}
                  </Badge>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <dl className="mt-3 flex flex-col">
        {rows.map((row, i) => (
          <div
            key={row.key}
            className={cn(
              'flex items-baseline justify-between gap-3 py-1.5',
              i > 0 && 'border-t border-border/60',
              row.key === 'calories' && 'font-semibold',
            )}
          >
            <dt
              className={cn(
                'text-sm',
                row.key === 'calories' ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {nutrientName(row.key)}
            </dt>
            <dd className="text-sm tabular-nums">
              {formatNutrient(row.value, row.decimals)}
              <span className="ms-1 text-muted-foreground">{row.unit}</span>
            </dd>
          </div>
        ))}
      </dl>

      <p className="mt-3 text-xs text-muted-foreground">
        {estimated
          ? typeof sourced === 'number' && typeof total === 'number' && total > 0 && sourced < total
            ? t('estimatedPartial', { sourced, total })
            : t('estimated')
          : t('entered')}
      </p>

      {estimated && unweighed.length > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">
          {t('couldNotWeigh', { items: unweighed.join(', ') })}
        </p>
      )}

      {estimated && unknownFoods.length > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">
          {t('noNutritionData', { items: unknownFoods.join(', ') })}
        </p>
      )}
    </section>
  );
}
