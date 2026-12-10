'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';

import { ErrorState } from '~/components/layout/error-state';

/**
 * Route-level error boundary. Renders inside the root layout, so it keeps the
 * app theme (data-theme + tokens) while replacing the crashed segment with a
 * friendly, recoverable card.
 */
export default function ErrorBoundary({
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
      description={t('pageDescription')}
      retryLabel={t('retry')}
      homeLabel={t('home')}
      referenceLabel={t('reference')}
      digest={error.digest}
      onReset={reset}
    />
  );
}
