'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { CornerDownLeft, Search } from 'lucide-react';

import { cn } from '~/lib/utils';
import { primaryNav } from '~/config/nav';
import { recipeSearchToQueryString } from '~/server/recipes/search';
import { pathnameWithQuery } from '~/lib/routes';
import { filterNavCommands, wrapIndex } from '~/lib/command-menu';
import { RecipeImage } from '~/components/recipe/recipe-image';
import { OVERLAY_SURFACE } from '~/components/ui/overlay-surface';
import type { CommandRecipeResult } from '~/app/api/recipes/search/route';

/** Debounce before hitting the recipe search API as the user types. */
const SEARCH_DEBOUNCE_MS = 200;
/** Don't query the API for trivially short strings. */
const MIN_QUERY_LENGTH = 2;

type Command =
  | {
      index: number;
      group: 'nav';
      label: string;
      href: string;
      labelKey: string;
    }
  | { index: number; group: 'recipe'; kind: 'all'; label: string }
  | {
      index: number;
      group: 'recipe';
      kind: 'recipe';
      recipe: CommandRecipeResult;
    };

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const source = `${navigator.platform} ${navigator.userAgent}`;
  return /mac|iphone|ipad|ipod/i.test(source);
}

/**
 * Global search + ⌘K command palette (issue #74). Renders the header search
 * affordances (a desktop input-styled button and a mobile search icon) plus the
 * palette overlay itself. ⌘K / Ctrl-K toggles it from anywhere. Escape and the
 * backdrop close it (Radix Dialog owns the focus trap + modal semantics). The
 * option list is a keyboard-navigable combobox/listbox: it lists primary
 * destinations and live recipe matches, and Enter on the "Search all recipes"
 * row hands off to `/recipes?q=…` so results, SSR, and shareable URLs stay
 * consistent with the browse page.
 */
export function CommandMenu() {
  const router = useRouter();
  const t = useTranslations('search');
  const tNav = useTranslations('nav');

  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [results, setResults] = React.useState<CommandRecipeResult[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [unavailable, setUnavailable] = React.useState(false);
  const [retryAttempt, setRetryAttempt] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [isMac, setIsMac] = React.useState(false);

  const listId = React.useId();
  const trimmed = query.trim();

  React.useEffect(() => setIsMac(isMacPlatform()), []);

  // ⌘K / Ctrl-K toggles the palette from anywhere in the app.
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Reset transient state whenever the palette closes so it reopens clean.
  React.useEffect(() => {
    if (!open) {
      setQuery('');
      setResults([]);
      setLoading(false);
      setUnavailable(false);
      setActiveIndex(0);
    }
  }, [open]);

  // Guard every completion, including providers that finish after cancellation.
  React.useEffect(() => {
    if (!open) return;
    setResults([]);
    setUnavailable(false);
    if (trimmed.length < MIN_QUERY_LENGTH) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const controller = new AbortController();
    const handle = window.setTimeout(() => {
      fetch(`/api/recipes/search?q=${encodeURIComponent(trimmed)}`, {
        signal: controller.signal,
      })
        .then((res) => {
          if (!res.ok) throw new Error(`Recipe search failed: HTTP ${res.status}`);
          return res.json();
        })
        .then((data: { items?: CommandRecipeResult[] }) => {
          if (controller.signal.aborted) return;
          if (!Array.isArray(data.items)) throw new Error('Invalid recipe search response');
          setResults(data.items);
          setLoading(false);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setUnavailable(true);
          setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [open, trimmed, retryAttempt]);

  const navItems = React.useMemo(
    () =>
      primaryNav.map((item) => ({
        labelKey: item.labelKey,
        label: tNav(item.labelKey),
        href: item.href,
        icon: item.icon,
      })),
    [tNav],
  );

  const navMatches = React.useMemo(() => filterNavCommands(navItems, query), [navItems, query]);

  // Flat, ordered command list. The source of truth for arrow-key navigation.
  // Render order (Navigate, then Recipes) mirrors these indexes exactly.
  const commands = React.useMemo<Command[]>(() => {
    const out: Command[] = [];
    let index = 0;
    for (const item of navMatches) {
      out.push({
        index: index++,
        group: 'nav',
        label: item.label,
        href: item.href,
        labelKey: item.labelKey,
      });
    }
    if (trimmed.length > 0) {
      out.push({
        index: index++,
        group: 'recipe',
        kind: 'all',
        label: t('allResults', { q: trimmed }),
      });
    }
    for (const recipe of results) {
      out.push({ index: index++, group: 'recipe', kind: 'recipe', recipe });
    }
    return out;
  }, [navMatches, results, trimmed, t]);

  // Keep the active index in range as the list grows/shrinks with the query.
  React.useEffect(() => {
    setActiveIndex((prev) => (commands.length === 0 ? 0 : Math.min(prev, commands.length - 1)));
  }, [commands.length]);

  const optionId = (index: number) => `${listId}-option-${index}`;

  // Scroll the active option into view on keyboard movement.
  React.useEffect(() => {
    if (!open) return;
    const el = document.getElementById(optionId(activeIndex));
    el?.scrollIntoView({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, open]);

  const run = React.useCallback(
    (command: Command | undefined) => {
      if (!command) return;
      if (command.group === 'nav') {
        router.push(pathnameWithQuery(command.href));
      } else if (command.kind === 'all') {
        router.push(pathnameWithQuery('/recipes', recipeSearchToQueryString({ q: trimmed })));
      } else {
        router.push(pathnameWithQuery(`/recipes/${command.recipe.slug}`));
      }
      setOpen(false);
    },
    [router, trimmed],
  );

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => wrapIndex(prev + 1, commands.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => wrapIndex(prev - 1, commands.length));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(commands[activeIndex]);
    }
  };

  const navCommands = commands.filter(
    (c): c is Extract<Command, { group: 'nav' }> => c.group === 'nav',
  );
  const recipeCommands = commands.filter(
    (c): c is Extract<Command, { group: 'recipe' }> => c.group === 'recipe',
  );
  const showEmpty =
    trimmed.length >= MIN_QUERY_LENGTH &&
    !loading &&
    !unavailable &&
    navMatches.length === 0 &&
    results.length === 0;

  const activeDescendant =
    commands.length > 0 && activeIndex >= 0 ? optionId(activeIndex) : undefined;

  return (
    <>
      {/* Search opens the ⌘K command palette. The header keeps a compact icon
          trigger on every breakpoint: a full-width "Search…" bar can't share the
          capped header track with the primary nav and the New-recipe CTA without
          crowding them, so the icon (plus the ⌘K/Ctrl-K shortcut) is the
          affordance and the palette itself carries the real input. */}
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t('triggerAria')}
        aria-keyshortcuts="Meta+K Control+K"
        title={t('triggerTitle', { shortcut: isMac ? '⌘K' : 'Ctrl K' })}
        className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-hidden"
      >
        <Search className="size-5" aria-hidden />
      </button>

      <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-foreground/40 backdrop-blur-xs data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className={cn(
              'fixed inset-x-4 top-[10vh] z-50 mx-auto flex max-h-[70vh] w-auto max-w-xl flex-col overflow-hidden p-0',
              OVERLAY_SURFACE,
              'data-[state=closed]:animate-pop-out data-[state=open]:animate-pop-in',
            )}
          >
            <DialogPrimitive.Title className="sr-only">{t('title')}</DialogPrimitive.Title>

            <div className="flex items-center gap-2 border-b border-border px-4">
              <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <input
                ref={inputRef}
                type="text"
                role="combobox"
                aria-expanded
                aria-controls={listId}
                aria-activedescendant={activeDescendant}
                aria-autocomplete="list"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={onInputKeyDown}
                placeholder={t('placeholder')}
                className="h-12 w-full border-0 bg-transparent text-base outline-hidden placeholder:text-muted-foreground focus:outline-hidden focus-visible:ring-0 md:text-sm"
              />
            </div>

            {/*
              WAI-ARIA APG combobox pattern: the input owns focus and keyboard
              interaction (ArrowUp/ArrowDown/Enter in `onInputKeyDown`) and points at
              the active option with `aria-activedescendant`. The options are
              deliberately not focusable, so a key handler on an <li role="option">
              could never fire — it would be unreachable code, not added coverage.
              Hence the scoped disables on each option below.
            */}
            <ul
              id={listId}
              role="listbox"
              aria-label={t('title')}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
            >
              {navCommands.length > 0 && (
                <li role="presentation">
                  <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                    {t('navHeading')}
                  </p>
                  <ul role="presentation">
                    {navCommands.map((command) => {
                      const item = navItems.find((n) => n.labelKey === command.labelKey);
                      const Icon = item?.icon ?? Search;
                      const active = command.index === activeIndex;
                      return (
                        // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- APG combobox: options are not focusable; see note above.
                        <li
                          key={`nav-${command.labelKey}`}
                          id={optionId(command.index)}
                          role="option"
                          aria-selected={active}
                          onMouseMove={() => setActiveIndex(command.index)}
                          onClick={() => run(command)}
                          className={cn(
                            'flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-sm',
                            active ? 'bg-muted text-foreground' : 'text-foreground/90',
                          )}
                        >
                          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                          <span className="flex-1 truncate">{command.label}</span>
                        </li>
                      );
                    })}
                  </ul>
                  <div className={unavailable ? 'border-t border-border px-4 py-3' : undefined}>
                    <p role="status" className="text-sm text-muted-foreground">
                      {unavailable ? t('unavailable') : ''}
                    </p>
                    {unavailable && (
                      <button
                        type="button"
                        onClick={() => {
                          setRetryAttempt((attempt) => attempt + 1);
                          inputRef.current?.focus();
                        }}
                        className="mt-2 inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                      >
                        {t('retry')}
                      </button>
                    )}
                  </div>
                </li>
              )}

              {(recipeCommands.length > 0 || loading || showEmpty) && (
                <li role="presentation">
                  <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                    {t('recipesHeading')}
                  </p>
                  <ul role="presentation">
                    {recipeCommands.map((command) => {
                      const active = command.index === activeIndex;
                      if (command.kind === 'all') {
                        return (
                          // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- APG combobox: options are not focusable; see note above.
                          <li
                            key="all-results"
                            id={optionId(command.index)}
                            role="option"
                            aria-selected={active}
                            onMouseMove={() => setActiveIndex(command.index)}
                            onClick={() => run(command)}
                            className={cn(
                              'flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-sm',
                              active ? 'bg-muted text-foreground' : 'text-foreground/90',
                            )}
                          >
                            <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                            <span className="flex-1 truncate">{command.label}</span>
                            <CornerDownLeft
                              className="size-3.5 shrink-0 text-muted-foreground"
                              aria-hidden
                            />
                          </li>
                        );
                      }
                      const { recipe } = command;
                      return (
                        // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- APG combobox: options are not focusable; see note above.
                        <li
                          key={`recipe-${recipe.id}`}
                          id={optionId(command.index)}
                          role="option"
                          aria-selected={active}
                          onMouseMove={() => setActiveIndex(command.index)}
                          onClick={() => run(command)}
                          className={cn(
                            'flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm',
                            active ? 'bg-muted text-foreground' : 'text-foreground/90',
                          )}
                        >
                          <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
                            {/* Decorative: the thumbnail repeats the recipe title
                            rendered beside it in the result row. */}
                            <RecipeImage
                              alt=""
                              src={recipe.imageUrl}
                              fallbackKey={recipe.id}
                              fallbackContext={{
                                title: recipe.title,
                                cuisine: recipe.cuisine,
                                tags: recipe.tags,
                              }}
                              width={36}
                              height={36}
                              className="size-9 object-cover"
                            />
                          </span>
                          <span className="flex-1 truncate">{recipe.title}</span>
                        </li>
                      );
                    })}
                    {loading && recipeCommands.length <= 1 && (
                      <li role="presentation" className="px-2 py-2 text-sm text-muted-foreground">
                        {t('loading')}
                      </li>
                    )}
                  </ul>
                </li>
              )}

              {showEmpty && (
                <li
                  role="presentation"
                  className="px-2 py-6 text-center text-sm text-muted-foreground"
                >
                  {t('empty', { q: trimmed })}
                </li>
              )}
            </ul>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
