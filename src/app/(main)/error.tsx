'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';

import { ErrorState } from '~/components/layout/error-state';

/**
 * Segment-level error boundary for the `(main)` route group. It renders inside
 * the group layout, so the site header, footer, and nav stay intact while only
 * the crashed page content is replaced with the recoverable card. Uses `as="div"`
 * because the layout already provides the page's `<main>` landmark.
 */
export default function MainSegmentError({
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
      as="div"
      className="min-h-[60vh]"
      title={t('title')}
      description={t('sectionDescription')}
      retryLabel={t('retry')}
      homeLabel={t('home')}
      referenceLabel={t('reference')}
      digest={error.digest}
      onReset={reset}
    />
  );
}
