'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';

import { ErrorState } from '~/components/layout/error-state';

/**
 * Segment-level error boundary for the `(immersive)` route group (cook/print
 * surfaces). The immersive layout drops the site chrome and renders no `<main>`,
 * so the boundary keeps the default `main` landmark for the recovered view.
 */
export default function ImmersiveSegmentError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations('errors.route');

  React.useEffect(() => {
    // Log for diagnostics without ever surfacing the message/stack in the UI.
    console.error(error);
  }, [error]);

  return (
    <ErrorState
      title={t('title')}
      description={t('viewDescription')}
      retryLabel={t('retry')}
      homeLabel={t('home')}
      referenceLabel={t('reference')}
      digest={error.digest}
      onReset={reset}
    />
  );
}
