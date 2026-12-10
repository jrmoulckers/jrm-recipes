import { Home, RotateCcw, TriangleAlert } from 'lucide-react';

import { cn } from '~/lib/utils';
import { Button, buttonVariants } from '~/components/ui/button';

/* eslint-disable i18next/no-literal-string --
 * Deliberately not localized. This panel is the last-resort error boundary: it
 * renders from `global-error.tsx`, which REPLACES the root layout and therefore
 * runs with no NextIntlClientProvider above it. Calling `useTranslations` here
 * would throw inside the boundary that exists to catch throws, turning a handled
 * error into a blank page.
 *
 * The English strings below are the fallback of last resort. Callers that do
 * have i18n context (the route-level `error.tsx` boundaries) can and should pass
 * localized title, description, and recovery/reference labels instead.
 */

/**
 * Shared, themed "something went wrong" panel used by both the route-level
 * error boundary (`error.tsx`) and the root boundary (`global-error.tsx`).
 *
 * Purely presentational: it never renders the raw error message or stack.
 * only a friendly message plus an optional opaque `digest` reference. So we
 * don't leak internals to the UI.
 */
export function ErrorState({
  title = 'Something went wrong',
  description = "A hiccup in the kitchen. We couldn't finish loading this page. You can try again, or head back home.",
  retryLabel = 'Try again',
  homeLabel = 'Go home',
  referenceLabel = 'Reference:',
  digest,
  onReset,
  className,
  as: Wrapper = 'main',
}: {
  title?: string;
  description?: string;
  retryLabel?: string;
  homeLabel?: string;
  referenceLabel?: string;
  /** Opaque Next.js error digest, safe to surface for support/debugging. */
  digest?: string;
  /** When provided, renders a "Try again" button wired to this callback. */
  onReset?: () => void;
  className?: string;
  /**
   * Root element. Defaults to `main` for the root/global boundaries that own the
   * page's only landmark. Segment boundaries that render *inside* a layout's
   * existing `<main>` pass `"div"` to avoid nesting a second `main` landmark.
   */
  as?: 'main' | 'div';
}) {
  return (
    <Wrapper
      className={cn(
        'relative flex min-h-dvh flex-col items-center justify-center overflow-hidden px-6 py-16 text-center',
        className,
      )}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(60%_55%_at_50%_0%,hsl(var(--destructive)/0.10),transparent),radial-gradient(45%_50%_at_50%_100%,hsl(var(--primary)/0.08),transparent)]"
      />

      <div className="flex w-full max-w-md flex-col items-center gap-6">
        <span className="inline-flex size-16 items-center justify-center rounded-2xl bg-destructive/12 text-destructive">
          <TriangleAlert className="size-8" aria-hidden="true" />
        </span>

        <div className="flex flex-col gap-2">
          <h1 className="font-display text-3xl font-bold tracking-tight text-balance sm:text-4xl">
            {title}
          </h1>
          <p className="text-pretty text-muted-foreground">{description}</p>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-3">
          {onReset && (
            <Button onClick={onReset} size="lg">
              <RotateCcw /> {retryLabel}
            </Button>
          )}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- deliberate hard navigation: this renders in error boundaries (incl. global-error, where the router context may be gone), so a full reload to a clean home state is safer than client-side routing. */}
          <a
            href="/"
            className={cn(
              buttonVariants({
                variant: onReset ? 'outline' : 'default',
                size: 'lg',
              }),
            )}
          >
            <Home /> {homeLabel}
          </a>
        </div>

        {digest && (
          <p className="text-xs text-muted-foreground">
            {referenceLabel}{' '}
            <code dir="ltr" className="font-mono">
              <bdi>{digest}</bdi>
            </code>
          </p>
        )}
      </div>
    </Wrapper>
  );
}
