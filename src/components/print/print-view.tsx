'use client';

import * as React from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import {
  ArrowLeft,
  ChevronDown,
  Clipboard,
  Download,
  FileText,
  Link2,
  Printer,
  Share2,
  Type,
} from 'lucide-react';
import { toast } from 'sonner';

import { brand } from '~/config/brand';
import { cn } from '~/lib/utils';
import {
  readRecipeCookingSelection,
  type RecipeCookingSelection,
} from '~/lib/recipe-cooking-selection';
import { useUnitPrefsContext } from '~/components/recipe/unit-prefs-context';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { RecipeImage } from '~/components/recipe/recipe-image';
import { ToggleGroup, ToggleGroupItem } from '~/components/ui/toggle-group';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu';
import type { PrintRecipe, PrintRecipeIngredient, PrintRecipeStep } from '~/components/print/types';
import {
  formatIngredientAmount,
  formatIngredientLine,
  formatStepLine,
  formatTimerLabel,
  groupIngredients,
  groupSteps,
  recipeDownloadFilename,
  recipeUrl,
  serializeRecipeMarkdown,
  serializeRecipePlainText,
  serializeShareCaption,
  type IngredientAmountOptions,
} from '~/components/print/export';
import { useRecipeMeta } from '~/components/print/recipe-meta';
import { PrintQr } from '~/components/print/qr-code';
import { selectedPrintRecipe } from '~/components/print/selection';

const FORMAT_ORDER = ['full', 'compact', 'card-4x6', 'card-3x5'] as const;

type PrintFormat = (typeof FORMAT_ORDER)[number];

type FormatDetails = {
  label: string;
  hint: string;
  className: string;
  pageSize: string;
  pageMargin: string;
};

const FORMAT_DETAILS: Record<PrintFormat, FormatDetails> = {
  full: {
    label: 'Full page',
    hint: 'Generous recipe sheet with image, notes, and source.',
    className: 'print-format-full',
    pageSize: 'auto',
    pageMargin: '0.55in',
  },
  compact: {
    label: 'Two-column',
    hint: 'Ingredients sidebar with flowing method.',
    className: 'print-format-compact',
    pageSize: 'auto',
    pageMargin: '0.45in',
  },
  'card-4x6': {
    label: '4×6 card',
    hint: 'Index-card paper size with tight typography.',
    className: 'print-format-card-4x6',
    pageSize: '4in 6in',
    pageMargin: '0.18in',
  },
  'card-3x5': {
    label: '3×5 card',
    hint: 'Smallest card layout for recipe boxes.',
    className: 'print-format-card-3x5',
    pageSize: '3in 5in',
    pageMargin: '0.14in',
  },
};

function printStyles(format: FormatDetails, largePrint: boolean): string {
  // Large-print mode (issue #406): bump body copy to a comfortable size for
  // long-time cooks with low vision, overriding even the compact card sizes.
  const largePrintPrint = largePrint
    ? `
  .print-large .heirloom-print-document,
  .print-large .heirloom-print-document p,
  .print-large .heirloom-print-ingredient,
  .print-large .heirloom-print-step {
    font-size: 14pt !important;
    line-height: 1.6 !important;
  }
`
    : '';
  const largePrintScreen = largePrint
    ? `
.print-large .heirloom-print-document,
.print-large .heirloom-print-document p,
.print-large .heirloom-print-ingredient,
.print-large .heirloom-print-step {
  font-size: 1.2rem;
  line-height: 1.65;
}
`
    : '';
  return `
@media print {
  @page {
    size: ${format.pageSize};
    margin: ${format.pageMargin};
  }

  html,
  body {
    background: white !important;
  }

  body {
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  .heirloom-print-root {
    background: white !important;
    color: black !important;
  }

  .heirloom-print-document {
    border: 0 !important;
    box-shadow: none !important;
    margin: 0 !important;
    max-width: none !important;
    min-height: 0 !important;
    padding: 0 !important;
    width: 100% !important;
  }

  .heirloom-print-section,
  .heirloom-print-ingredient,
  .heirloom-print-step {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  .print-format-compact .print-compact-layout {
    display: grid !important;
    grid-template-columns: 2.15in minmax(0, 1fr);
    gap: 0.32in;
    align-items: start;
  }

  .print-format-card-4x6 .heirloom-print-document,
  .print-format-card-3x5 .heirloom-print-document {
    font-size: 8.5pt;
    line-height: 1.24;
  }

  .print-format-card-4x6 .print-card-body {
    display: grid !important;
    grid-template-columns: 1.35in minmax(0, 1fr);
    gap: 0.16in;
    align-items: start;
  }

  .print-format-card-3x5 .heirloom-print-document {
    font-size: 7.4pt;
    line-height: 1.18;
  }

  .print-format-card-3x5 .print-card-body {
    display: block !important;
  }

  .print-format-card-3x5 .print-card-method {
    margin-top: 0.1in;
  }
${largePrintPrint}
}
${largePrintScreen}
`;
}

function previewClass(format: PrintFormat): string {
  if (format === 'card-4x6') return 'max-w-[4in]';
  if (format === 'card-3x5') return 'max-w-[3in]';
  if (format === 'compact') return 'max-w-6xl';
  return 'max-w-5xl';
}

/**
 * A recipe only gets a scannable share QR on print when its URL resolves for
 * anyone, i.e. public or unlisted. Private recipes print without a QR so we
 * never advertise a link that 404s for the reader (issue #350).
 */
function canShareRecipe(visibility: string): boolean {
  return visibility === 'public' || visibility === 'unlisted';
}

function SourceBlock({
  recipe,
  url,
  shareUrl,
  className,
}: {
  recipe: PrintRecipe;
  url: string;
  shareUrl: string | null;
  className?: string;
}) {
  const t = useTranslations('print');
  const attribution =
    !recipe.sourceName && !recipe.sourceUrl ? (
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground print:text-black">
        <span>{brand.name}</span>
        <span>{url}</span>
      </div>
    ) : (
      <div className="flex flex-col gap-1 text-sm text-muted-foreground print:text-black">
        <p>
          <span className="font-medium text-foreground print:text-black">{t('body.source')}</span>{' '}
          {recipe.sourceUrl ? (
            <a
              href={recipe.sourceUrl}
              className="text-primary underline-offset-4 hover:underline print:text-black"
            >
              {recipe.sourceName ?? recipe.sourceUrl}
            </a>
          ) : (
            recipe.sourceName
          )}
        </p>
        <p className="text-xs">
          {brand.name} · {brand.tagline} · {url}
        </p>
      </div>
    );

  return (
    <footer
      className={cn(
        'flex flex-wrap items-end justify-between gap-4 border-t border-border pt-4 print:border-black/30',
        className,
      )}
    >
      <div className="min-w-0 flex-1 wrap-anywhere">{attribution}</div>
      {shareUrl ? <PrintQr url={shareUrl} size={84} /> : null}
    </footer>
  );
}

function MetaPills({ recipe }: { recipe: PrintRecipe }) {
  const t = useTranslations('print');
  const meta = useRecipeMeta(recipe);

  if (meta.length === 0) return null;

  return (
    <dl className="flex flex-wrap gap-2 text-sm text-muted-foreground print:gap-x-3 print:gap-y-1 print:text-black">
      {meta.map((item) => (
        <div
          key={item}
          className="rounded-full border border-border bg-muted px-3 py-1 print:border-black/40 print:bg-white print:px-0 print:py-0"
        >
          <dt className="sr-only">{t('body.recipeDetail')}</dt>
          <dd>{item}</dd>
        </div>
      ))}
    </dl>
  );
}

function TagRow({ recipe }: { recipe: PrintRecipe }) {
  if (recipe.tags.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-2 print:hidden">
      {recipe.tags.map(({ tag }) => (
        <Badge key={tag.name} variant="muted">
          {tag.category === 'general' ? `#${tag.name}` : tag.name}
        </Badge>
      ))}
    </div>
  );
}

function IngredientsList({
  ingredients,
  dense = false,
  amountOptions,
}: {
  ingredients: PrintRecipeIngredient[];
  dense?: boolean;
  amountOptions?: IngredientAmountOptions;
}) {
  const t = useTranslations('print');
  if (ingredients.length === 0) {
    return <p className="text-muted-foreground print:text-black">{t('body.noIngredients')}</p>;
  }

  return (
    <div className={cn('space-y-4', dense && 'space-y-2')}>
      {groupIngredients(ingredients).map((group) => (
        <section
          key={group.section ?? 'main'}
          className="heirloom-print-section break-inside-avoid"
        >
          {group.section && (
            <h3
              className={cn(
                'mb-2 font-display text-sm font-semibold text-muted-foreground print:text-black',
                dense && 'mb-1 text-xs',
              )}
            >
              {group.section}
            </h3>
          )}
          <ul className={cn('space-y-2', dense && 'space-y-1')}>
            {group.items.map((ingredient) => {
              const amount = formatIngredientAmount(ingredient, amountOptions);

              return (
                <li
                  key={ingredient.id}
                  className={cn(
                    'heirloom-print-ingredient rounded-lg border border-border bg-card px-3 py-2 print:border-0 print:border-b print:border-black/20 print:bg-white print:px-0 print:py-1',
                    dense && 'rounded-none border-0 bg-transparent px-0 py-0 text-sm',
                  )}
                >
                  <span className="font-medium text-foreground tabular-nums print:text-black">
                    {amount}
                    {amount ? ' ' : ''}
                  </span>
                  <span>{ingredient.item}</span>
                  {ingredient.note && (
                    <span className="text-muted-foreground print:text-black">
                      {' '}
                      . {ingredient.note}
                    </span>
                  )}
                  {ingredient.optional && (
                    <span className="ms-1 text-xs text-muted-foreground print:text-black">
                      {t('body.optional')}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function StepsList({ steps, dense = false }: { steps: PrintRecipeStep[]; dense?: boolean }) {
  const t = useTranslations('print');
  if (steps.length === 0) {
    return <p className="text-muted-foreground print:text-black">{t('body.noSteps')}</p>;
  }

  let stepNumber = 1;

  return (
    <div className={cn('space-y-5', dense && 'space-y-2')}>
      {groupSteps(steps).map((group) => (
        <section
          key={group.section ?? 'main'}
          className="heirloom-print-section break-inside-avoid"
        >
          {group.section && (
            <h3
              className={cn(
                'mb-2 font-display text-sm font-semibold text-muted-foreground print:text-black',
                dense && 'mb-1 text-xs',
              )}
            >
              {group.section}
            </h3>
          )}
          <ol className={cn('space-y-4', dense && 'space-y-2')}>
            {group.items.map((step) => {
              const currentStep = stepNumber;
              stepNumber += 1;

              return (
                <li
                  key={step.id}
                  className={cn(
                    'heirloom-print-step flex break-inside-avoid gap-3',
                    dense && 'gap-2 text-sm',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/12 font-display font-semibold text-primary print:size-auto print:min-w-5 print:bg-white print:text-black',
                      dense && 'size-6 text-sm',
                    )}
                  >
                    {currentStep}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="leading-relaxed print:leading-snug">{step.instruction}</p>
                    {(step.timerSeconds != null ||
                      (step.techniques && step.techniques.length > 0)) && (
                      <p className="mt-1 text-xs text-muted-foreground print:text-black">
                        {[
                          step.timerSeconds != null ? formatTimerLabel(step.timerSeconds) : null,
                          step.techniques && step.techniques.length > 0
                            ? step.techniques.join(', ')
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}

function FullPage({
  recipe,
  url,
  shareUrl,
  amountOptions,
}: {
  recipe: PrintRecipe;
  url: string;
  shareUrl: string | null;
  amountOptions?: IngredientAmountOptions;
}) {
  const t = useTranslations('print');
  return (
    <article className="space-y-8 print:space-y-5">
      <header className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] print:block">
        <div className="space-y-4">
          <p className="text-sm font-medium text-muted-foreground print:text-black">
            {t('body.recipeSheet', { brand: brand.name })}
          </p>
          <div className="space-y-3">
            <h1 className="max-w-3xl font-display text-4xl leading-tight font-bold tracking-tight text-foreground print:text-3xl print:text-black">
              {recipe.title}
            </h1>
            {recipe.description && (
              <p className="max-w-2xl text-lg leading-relaxed text-muted-foreground print:text-base print:text-black">
                {recipe.description}
              </p>
            )}
          </div>
          <MetaPills recipe={recipe} />
          <TagRow recipe={recipe} />
        </div>

        {recipe.coverImageUrl && (
          <div className="relative aspect-4/3 overflow-hidden rounded-2xl border border-border bg-muted print:mb-4 print:max-h-[2.2in] print:rounded-none print:border-black/30">
            {/* Decorative unless the author described it: the cover sits
                directly above the recipe title in the printed header. */}
            <RecipeImage
              alt={recipe.coverImageAlt ?? ''}
              src={recipe.coverImageUrl}
              fallbackKey={recipe.id}
              fallbackContext={{
                title: recipe.title,
                cuisine: recipe.cuisine,
                tags: recipe.tags.map(({ tag }) => tag.name),
              }}
              fill
              sizes="(max-width: 1024px) 100vw, 18rem"
              className="object-cover"
            />
          </div>
        )}
      </header>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] print:grid-cols-2 print:gap-8">
        <section className="heirloom-print-section space-y-4">
          <h2 className="font-display text-2xl font-bold tracking-tight print:text-xl print:text-black">
            {t('body.ingredients')}
          </h2>
          <IngredientsList ingredients={recipe.ingredients} amountOptions={amountOptions} />
        </section>

        <section className="heirloom-print-section space-y-4">
          <h2 className="font-display text-2xl font-bold tracking-tight print:text-xl print:text-black">
            {t('body.method')}
          </h2>
          <StepsList steps={recipe.steps} />
        </section>
      </div>

      {recipe.notes && (
        <section className="heirloom-print-section rounded-2xl border border-border bg-card p-5 print:rounded-none print:border-black/30 print:bg-white print:p-0 print:pt-4">
          <h2 className="font-display text-xl font-bold print:text-lg print:text-black">
            {t('body.notes')}
          </h2>
          <p className="mt-2 leading-relaxed whitespace-pre-line text-muted-foreground print:text-black">
            {recipe.notes}
          </p>
        </section>
      )}

      <SourceBlock recipe={recipe} url={url} shareUrl={shareUrl} />
    </article>
  );
}

function CompactPage({
  recipe,
  url,
  shareUrl,
  amountOptions,
}: {
  recipe: PrintRecipe;
  url: string;
  shareUrl: string | null;
  amountOptions?: IngredientAmountOptions;
}) {
  const t = useTranslations('print');
  return (
    <article className="space-y-6 print:space-y-4">
      <header className="space-y-3 border-b border-border pb-5 print:border-black/30 print:pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm font-medium text-muted-foreground print:text-black">{brand.name}</p>
          <MetaPills recipe={recipe} />
        </div>
        <h1 className="max-w-4xl font-display text-4xl leading-tight font-bold tracking-tight print:text-2xl print:text-black">
          {recipe.title}
        </h1>
        {recipe.description && (
          <p className="max-w-3xl text-muted-foreground print:text-black">{recipe.description}</p>
        )}
      </header>

      <div className="print-compact-layout grid gap-8 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <aside className="space-y-5">
          <section className="heirloom-print-section space-y-3">
            <h2 className="font-display text-xl font-bold print:text-base print:text-black">
              {t('body.ingredients')}
            </h2>
            <IngredientsList
              ingredients={recipe.ingredients}
              dense
              amountOptions={amountOptions}
            />
          </section>

          {recipe.notes && (
            <section className="heirloom-print-section space-y-2 rounded-xl border border-border bg-card p-4 print:rounded-none print:border-black/30 print:bg-white print:p-0 print:pt-3">
              <h2 className="font-display text-lg font-bold print:text-sm print:text-black">
                {t('body.notes')}
              </h2>
              <p className="text-sm whitespace-pre-line text-muted-foreground print:text-black">
                {recipe.notes}
              </p>
            </section>
          )}
        </aside>

        <section className="heirloom-print-section space-y-4">
          <h2 className="font-display text-xl font-bold print:text-base print:text-black">
            {t('body.method')}
          </h2>
          <StepsList steps={recipe.steps} dense />
        </section>
      </div>

      <SourceBlock recipe={recipe} url={url} shareUrl={shareUrl} />
    </article>
  );
}

function IndexCard({
  recipe,
  url,
  shareUrl,
  amountOptions,
}: {
  recipe: PrintRecipe;
  url: string;
  shareUrl: string | null;
  amountOptions?: IngredientAmountOptions;
}) {
  const t = useTranslations('print');
  const meta = useRecipeMeta(recipe);

  return (
    <article className="space-y-4 print:space-y-2">
      <header className="space-y-2 border-b border-border pb-3 print:border-black/30 print:pb-2">
        <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground print:text-black">
          <span>{brand.name}</span>
          {recipe.author?.name && <span>{t('body.byAuthor', { name: recipe.author.name })}</span>}
        </div>
        <h1 className="font-display text-2xl leading-tight font-bold tracking-tight print:text-[15pt] print:text-black">
          {recipe.title}
        </h1>
        {meta.length > 0 && (
          <p className="text-xs text-muted-foreground print:text-black">{meta.join(' · ')}</p>
        )}
      </header>

      <div className="print-card-body grid gap-4 sm:grid-cols-[0.9fr_1.1fr]">
        <section className="heirloom-print-section space-y-2">
          <h2 className="font-display text-sm font-bold print:text-[9pt] print:text-black">
            {t('body.ingredients')}
          </h2>
          {recipe.ingredients.length === 0 ? (
            <p className="text-xs text-muted-foreground print:text-black">
              {t('body.noIngredients')}
            </p>
          ) : (
            <ul className="space-y-1">
              {recipe.ingredients.map((ingredient) => (
                <li
                  key={ingredient.id}
                  className="heirloom-print-ingredient text-xs leading-snug print:text-inherit"
                >
                  {formatIngredientLine(ingredient, amountOptions)}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="print-card-method heirloom-print-section space-y-2">
          <h2 className="font-display text-sm font-bold print:text-[9pt] print:text-black">
            {t('body.method')}
          </h2>
          {recipe.steps.length === 0 ? (
            <p className="text-xs text-muted-foreground print:text-black">{t('body.noSteps')}</p>
          ) : (
            <ol className="space-y-1">
              {recipe.steps.map((step, index) => (
                <li
                  key={step.id}
                  className="heirloom-print-step text-xs leading-snug print:text-inherit"
                >
                  <span className="font-semibold tabular-nums">{index + 1}.</span>{' '}
                  {formatStepLine(step)}
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <footer className="flex items-end justify-between gap-3 border-t border-border pt-2 text-[0.7rem] text-muted-foreground print:border-black/30 print:text-black">
        <span className="min-w-0 flex-1 wrap-anywhere">
          {recipe.sourceName ?? brand.tagline} · {url}
        </span>
        {shareUrl ? <PrintQr url={shareUrl} size={64} caption={null} /> : null}
      </footer>
    </article>
  );
}

export function PrintView({ recipe }: { recipe: PrintRecipe }) {
  const t = useTranslations('print');
  const locale = useLocale();
  const { prefs, customs } = useUnitPrefsContext();
  const [storedSelection, setStoredSelection] = React.useState<{
    recipeId: string;
    selection: RecipeCookingSelection;
  } | null>(null);
  const selectionReady = storedSelection?.recipeId === recipe.id;
  const selection = selectionReady ? storedSelection.selection : undefined;
  const presentation = React.useMemo(
    () => {
      selectedPrintRecipe(recipe, selection ?? {}, prefs, customs);
      return recipe;
    },
    [recipe, selection, prefs, customs],
  );
  const amountOptions =
    selection?.servings != null || selection?.system != null
      ? { unitPrecision: true, locale }
      : undefined;
  const [format, setFormat] = React.useState<PrintFormat>('full');
  const [largePrint, setLargePrint] = React.useState(false);
  const [canNativeShare, setCanNativeShare] = React.useState(false);
  const formatCopy: Record<PrintFormat, Pick<FormatDetails, 'label' | 'hint'>> = {
    full: {
      label: t('formats.full.label'),
      hint: t('formats.full.hint'),
    },
    compact: {
      label: t('formats.compact.label'),
      hint: t('formats.compact.hint'),
    },
    'card-4x6': {
      label: t('formats.card4x6.label'),
      hint: t('formats.card4x6.hint'),
    },
    'card-3x5': {
      label: t('formats.card3x5.label'),
      hint: t('formats.card3x5.hint'),
    },
  };
  const activeFormat = { ...FORMAT_DETAILS[format], ...formatCopy[format] };
  const url = recipeUrl(recipe);
  const shareUrl = canShareRecipe(recipe.visibility) ? url : null;

  React.useEffect(() => {
    setCanNativeShare(typeof navigator.share === 'function');
  }, []);

  React.useEffect(() => {
    setStoredSelection({
      recipeId: recipe.id,
      selection: readRecipeCookingSelection(recipe.id),
    });
  }, [recipe.id]);

  async function copyToClipboard(text: string, successMessage: string) {
    if (!navigator.clipboard) {
      toast.error(t('toasts.clipboardUnavailable'));
      return;
    }

    try {
      await navigator.clipboard.writeText(text);
      toast.success(successMessage);
    } catch {
      toast.error(t('toasts.copyFailed'));
    }
  }

  async function handleNativeShare() {
    if (typeof navigator.share !== 'function') {
      await copyToClipboard(url, t('toasts.linkCopied'));
      return;
    }

    try {
      await navigator.share({
        title: recipe.title,
        text: recipe.description ?? undefined,
        url,
      });
    } catch {
      // The user may dismiss the share sheet.
    }
  }

  function downloadText(contents: string, filename: string, type: string) {
    const blob = new Blob([contents], { type });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');

    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
    toast.success(t('toasts.downloaded', { filename }));
  }

  return (
    <div
      className={cn(
        'heirloom-print-root min-h-dvh bg-muted/30 text-foreground print:bg-white print:text-black',
        activeFormat.className,
        largePrint && 'print-large',
      )}
    >
      <style>{printStyles(activeFormat, largePrint)}</style>

      <div className="border-b border-border bg-background print:hidden">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <Button asChild variant="ghost" size="sm" className="-ms-2">
                <Link href={`/recipes/${recipe.slug}`}>
                  <ArrowLeft /> {t('actions.back')}
                </Link>
              </Button>
              <div className="min-w-0">
                <h1 className="truncate font-display text-xl font-bold">{t('title')}</h1>
                <p className="truncate text-sm text-muted-foreground">{recipe.title}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                disabled={!selectionReady}
                onClick={() => window.print()}
                className="shrink-0"
              >
                <Printer /> {t('actions.print')}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  void copyToClipboard(url, t('toasts.linkCopied'));
                }}
              >
                <Link2 /> {t('actions.copyLink')}
              </Button>
              {canNativeShare && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    void handleNativeShare();
                  }}
                >
                  <Share2 /> {t('actions.share')}
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline">
                    <FileText /> {t('actions.export')} <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuLabel>{t('menus.copy')}</DropdownMenuLabel>
                  <DropdownMenuItem
                    onSelect={() => {
                      void copyToClipboard(
                        serializeRecipePlainText(recipe),
                        t('toasts.plainTextCopied'),
                      );
                    }}
                  >
                    <Clipboard /> {t('actions.copyPlainText')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      void copyToClipboard(
                        serializeRecipeMarkdown(recipe),
                        t('toasts.markdownCopied'),
                      );
                    }}
                  >
                    <Clipboard /> {t('actions.copyMarkdown')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      void copyToClipboard(
                        serializeShareCaption(recipe),
                        t('toasts.shareCaptionCopied'),
                      );
                    }}
                  >
                    <Share2 /> {t('actions.copyShareCaption')}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>{t('menus.download')}</DropdownMenuLabel>
                  <DropdownMenuItem
                    onSelect={() =>
                      downloadText(
                        serializeRecipeMarkdown(recipe),
                        recipeDownloadFilename(recipe, 'md'),
                        'text/markdown;charset=utf-8',
                      )
                    }
                  >
                    <Download /> {t('actions.downloadMarkdown')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      downloadText(
                        serializeRecipePlainText(recipe),
                        recipeDownloadFilename(recipe, 'txt'),
                        'text/plain;charset=utf-8',
                      )
                    }
                  >
                    <Download /> {t('actions.downloadText')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <ToggleGroup
                aria-label={t('formatAria')}
                className="h-auto flex-wrap justify-start rounded-xl p-1"
                value={format}
                onValueChange={(next) => setFormat(next as PrintFormat)}
              >
                {FORMAT_ORDER.map((formatId) => (
                  <ToggleGroupItem
                    key={formatId}
                    value={formatId}
                    className="flex-none rounded-lg px-3"
                  >
                    {formatCopy[formatId].label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <button
                type="button"
                aria-pressed={largePrint}
                onClick={() => setLargePrint((on) => !on)}
                className={cn(
                  'inline-flex items-center justify-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium whitespace-nowrap ring-offset-background transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden',
                  largePrint
                    ? 'border-transparent bg-card text-foreground shadow-token'
                    : 'border-border text-muted-foreground hover:text-foreground',
                )}
              >
                <Type aria-hidden="true" className="size-4" /> {t('largePrint.label')}
              </button>
            </div>
            <p className="text-sm text-muted-foreground">
              {largePrint ? t('largePrint.hint') : activeFormat.hint}
            </p>
          </div>
        </div>
      </div>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 print:block print:max-w-none print:p-0">
        <div
          aria-busy={!selectionReady}
          className={cn(
            'heirloom-print-document mx-auto rounded-3xl border border-border bg-card p-6 shadow-token-lg sm:p-8 print:bg-white print:text-black',
            previewClass(format),
          )}
        >
          {format === 'full' && (
            <FullPage
              recipe={presentation}
              url={url}
              shareUrl={shareUrl}
              amountOptions={amountOptions}
            />
          )}
          {format === 'compact' && (
            <CompactPage
              recipe={presentation}
              url={url}
              shareUrl={shareUrl}
              amountOptions={amountOptions}
            />
          )}
          {(format === 'card-4x6' || format === 'card-3x5') && (
            <IndexCard
              recipe={presentation}
              url={url}
              shareUrl={shareUrl}
              amountOptions={amountOptions}
            />
          )}
        </div>
      </main>
    </div>
  );
}
