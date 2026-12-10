'use client';

import { useTranslations } from 'next-intl';

import { useActiveMemberStore } from '~/lib/active-member-store';
import type { DietaryAssessmentView } from '~/lib/dietary-presentation';
import { DietaryAssessmentBadge } from './dietary-assessment-badge';

const RULE_LABEL_KEYS: Readonly<Record<string, string>> = {
  'allergen:peanut': 'allergenPeanut',
  'allergen:tree-nut': 'allergenTreeNut',
  'allergen:dairy': 'allergenDairy',
  'allergen:egg': 'allergenEgg',
  'allergen:soy': 'allergenSoy',
  'allergen:wheat': 'allergenWheat',
  'allergen:fish': 'allergenFish',
  'allergen:shellfish': 'allergenShellfish',
  'allergen:sesame': 'allergenSesame',
  'composition:vegan': 'vegan',
  'composition:vegetarian': 'vegetarian',
  'composition:pescatarian': 'pescatarian',
  'confirmation:celiac-safe': 'celiacSafe',
  'confirmation:kosher': 'kosher',
  'confirmation:halal': 'halal',
};

function badgeStatus(assessment: DietaryAssessmentView): 'suitability' | 'conflict' | 'review' {
  if (assessment.source !== 'author-confirmed') return 'review';
  if (assessment.verdict === 'conflicts') return 'conflict';
  if (assessment.verdict === 'unknown' || assessment.confidence === 'medium') return 'review';
  return 'suitability';
}

function focusIngredientCorrection(ingredientId: string): boolean {
  const focusTarget = () => {
    const target = document.getElementById(`dietary-correction-${ingredientId}`);
    if (!(target instanceof HTMLElement)) return false;
    const disclosure = target.closest('details');
    if (disclosure) disclosure.open = true;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({
      block: 'center',
      behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
    return true;
  };
  if (focusTarget()) return true;
  const recipeTab = document.getElementById('recipe-tab-trigger');
  if (!(recipeTab instanceof HTMLButtonElement)) return false;
  recipeTab.focus({ preventScroll: true });
  window.setTimeout(() => {
    if (!focusTarget()) recipeTab.focus();
  });
  return true;
}

function AssessmentBadge({
  assessment,
  canReview,
  signedIn,
  canUseAdvancedAnalysis,
}: {
  assessment: DietaryAssessmentView;
  canReview: boolean;
  signedIn: boolean;
  canUseAdvancedAnalysis: boolean;
}) {
  const t = useTranslations('dietary.assessments');
  const labelKey = RULE_LABEL_KEYS[assessment.ruleId];
  const label = labelKey && t.has(`rules.${labelKey}`) ? t(`rules.${labelKey}`) : assessment.ruleId;
  const provenance =
    assessment.source === 'author-confirmed'
      ? ({ kind: 'author-confirmed', source: t('authorSource') } as const)
      : ({
          kind: 'ingredient-analyzed',
          confidence: assessment.confidence ?? 'needs-review',
        } as const);

  return (
    <DietaryAssessmentBadge
      label={label}
      status={badgeStatus(assessment)}
      provenance={provenance}
      recognizedIngredients={assessment.recognizedIngredients}
      totalIngredients={assessment.totalIngredients}
      attentionIngredients={assessment.attentionIngredients}
      action={
        canReview && assessment.attentionIngredients[0]
          ? {
              kind: assessment.verdict === 'conflicts' ? 'correct' : 'review',
              restoreFocus: false,
              onSelect: () =>
                focusIngredientCorrection(assessment.attentionIngredients[0]!.ingredientId),
            }
          : assessment.attentionIngredients[0] &&
              badgeStatus(assessment) === 'review' &&
              signedIn &&
              !canUseAdvancedAnalysis
            ? { kind: 'upgrade', href: '/pricing' }
            : undefined
      }
    />
  );
}

export function RecipeDietaryAssessments({
  assessments,
  limitPublicInferred = false,
  canReview = false,
  signedIn = false,
  canUseAdvancedAnalysis = false,
}: {
  assessments: DietaryAssessmentView[];
  limitPublicInferred?: boolean;
  canReview?: boolean;
  signedIn?: boolean;
  canUseAdvancedAnalysis?: boolean;
}) {
  const t = useTranslations('dietary.assessments');
  const activeProfileId = useActiveMemberStore((state) => state.activeMemberId);
  const viewerAssessments = assessments.filter(
    (assessment) =>
      assessment.scope == null ||
      assessment.scope === 'canonical' ||
      assessment.scope === 'personal' ||
      (assessment.scope === 'profile' && assessment.profileId === activeProfileId),
  );
  const visibleAssessments = limitPublicInferred
    ? viewerAssessments.filter(
        (assessment) =>
          assessment.source === 'author-confirmed' ||
          (assessment.confidence === 'high' && assessment.verdict !== 'unknown'),
      )
    : viewerAssessments;
  if (visibleAssessments.length === 0) return null;

  const confirmed = visibleAssessments.filter(
    (assessment) => assessment.source === 'author-confirmed',
  );
  const inferred = visibleAssessments.filter(
    (assessment) => assessment.source !== 'author-confirmed',
  );
  const primary = confirmed.slice(0, 3);
  const remaining = confirmed.slice(3);
  return (
    <section className="flex flex-col gap-3" aria-labelledby="dietary-assessments-heading">
      <div>
        <h2 id="dietary-assessments-heading" className="font-display text-xl font-bold">
          {t('title')}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {primary.map((assessment) => (
          <AssessmentBadge
            key={assessment.ruleId}
            assessment={assessment}
            canReview={canReview}
            signedIn={signedIn}
            canUseAdvancedAnalysis={canUseAdvancedAnalysis}
          />
        ))}
      </div>
      {remaining.length > 0 && (
        <details className="group">
          <summary className="min-h-11 w-fit cursor-pointer content-center rounded-md px-2 text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden">
            {t('more', { count: remaining.length })}
          </summary>
          <div className="mt-2 flex flex-wrap gap-2">
            {remaining.map((assessment) => (
              <AssessmentBadge
                key={assessment.ruleId}
                assessment={assessment}
                canReview={canReview}
                signedIn={signedIn}
                canUseAdvancedAnalysis={canUseAdvancedAnalysis}
              />
            ))}
          </div>
        </details>
      )}
      {inferred.length > 0 && (
        <details className="group rounded-lg border border-border">
          <summary className="min-h-11 cursor-pointer content-center rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden">
            {t('automatedReview', { count: inferred.length })}
          </summary>
          <p className="border-t border-border px-3 pt-3 text-xs leading-relaxed text-muted-foreground">
            {t('automatedDescription')}
          </p>
          <div className="flex flex-wrap gap-2 px-3 pt-3 pb-4">
            {inferred.map((assessment) => (
              <AssessmentBadge
                key={assessment.ruleId}
                assessment={assessment}
                canReview={canReview}
                signedIn={signedIn}
                canUseAdvancedAnalysis={canUseAdvancedAnalysis}
              />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
