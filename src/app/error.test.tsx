import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorState } from '~/components/layout/error-state';
import { pickMessages } from '~/i18n/messages';
import { SHELL_NAMESPACES } from '~/i18n/route-namespaces';
import { IntlWrapper } from '~/test/intl';
import enMessages from '~/messages/en.json';
import deMessages from '~/messages/de.json';
import esMessages from '~/messages/es.json';
import arMessages from '~/messages/ar.json';

import ErrorBoundary from './error';
import MainSegmentError from './(main)/error';
import ImmersiveSegmentError from './(immersive)/error';
import GlobalError from './global-error';

beforeEach(() => {
  // The boundary logs to console.error via useEffect. Silence it in tests.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('app error boundary', () => {
  it("calls reset() when 'Try again' is clicked", async () => {
    const reset = vi.fn();
    const user = userEvent.setup();

    render(
      <IntlWrapper>
        <ErrorBoundary error={new Error('boom')} reset={reset} />
      </IntlWrapper>,
    );

    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect(reset).toHaveBeenCalledOnce();
  });

  it('offers a link back home', () => {
    render(
      <IntlWrapper>
        <ErrorBoundary error={new Error('boom')} reset={vi.fn()} />
      </IntlWrapper>,
    );
    expect(screen.getByRole('link', { name: /go home/i })).toHaveAttribute('href', '/');
  });

  it('does not leak the raw error message or stack to the UI', () => {
    render(
      <IntlWrapper>
        <ErrorBoundary error={new Error('SUPER_SECRET_INTERNAL_DETAIL')} reset={vi.fn()} />
      </IntlWrapper>,
    );
    expect(screen.queryByText(/SUPER_SECRET_INTERNAL_DETAIL/)).not.toBeInTheDocument();
  });

  it('surfaces the opaque digest reference when present', () => {
    const error = Object.assign(new Error('boom'), { digest: 'abc123' });
    render(
      <IntlWrapper>
        <ErrorBoundary error={error} reset={vi.fn()} />
      </IntlWrapper>,
    );
    expect(screen.getByText(/abc123/)).toBeInTheDocument();
  });

  it('uses the German recovery heading with real shell locale context (#1217)', () => {
    render(
      <IntlWrapper locale="de" messages={pickMessages(deMessages, SHELL_NAMESPACES)}>
        <ErrorBoundary error={new Error('PRIVATE_ROUTE_DETAIL')} reset={vi.fn()} />
      </IntlWrapper>,
    );

    expect(screen.getByRole('heading', { name: 'Etwas ist schiefgelaufen' })).toBeVisible();
  });

  const locales = [
    { locale: 'en', messages: enMessages },
    { locale: 'de', messages: deMessages },
    { locale: 'es', messages: esMessages },
    { locale: 'ar', messages: arMessages },
  ] as const;

  const boundaries = [
    { name: 'root route', Boundary: ErrorBoundary, descriptionKey: 'pageDescription', tag: 'MAIN' },
    {
      name: 'main segment',
      Boundary: MainSegmentError,
      descriptionKey: 'sectionDescription',
      tag: 'DIV',
    },
    {
      name: 'immersive segment',
      Boundary: ImmersiveSegmentError,
      descriptionKey: 'viewDescription',
      tag: 'MAIN',
    },
  ] as const;

  describe.each(boundaries)('$name recovery', ({ Boundary, descriptionKey, tag }) => {
    it.each(locales)(
      'localizes every recovery string with only the real $locale shell messages (#1217)',
      async ({ locale, messages }) => {
        const reset = vi.fn();
        const error = Object.assign(new Error('PRIVATE_ROUTE_DETAIL'), { digest: '1935627290' });
        error.stack = 'PRIVATE_ROUTE_STACK';
        const user = userEvent.setup();
        const copy = messages.errors.route;

        const { container } = render(
          <IntlWrapper locale={locale} messages={pickMessages(messages, SHELL_NAMESPACES)}>
            <Boundary error={error} reset={reset} />
          </IntlWrapper>,
        );

        expect(screen.getByRole('heading', { name: copy.title })).toBeVisible();
        expect(screen.getByText(copy[descriptionKey], { exact: true })).toBeVisible();
        expect(screen.getByText(copy.reference, { exact: true })).toBeVisible();
        const digest = screen.getByText(error.digest, { exact: true });
        expect(digest.closest('code')).toHaveAttribute('dir', 'ltr');
        expect(digest.tagName).toBe('BDI');
        expect(container.firstElementChild?.tagName).toBe(tag);
        expect(screen.getByRole('link', { name: copy.home })).toHaveAttribute('href', '/');
        expect(container.innerHTML).not.toContain('PRIVATE_ROUTE_DETAIL');
        expect(container.innerHTML).not.toContain('PRIVATE_ROUTE_STACK');
        await user.click(screen.getByRole('button', { name: copy.retry }));
        expect(reset).toHaveBeenCalledOnce();
      },
    );
  });

  describe('provider-independent last-resort recovery', () => {
    it('renders the global document without an intl provider or private error details', () => {
      const error = Object.assign(new Error('PRIVATE_GLOBAL_DETAIL'), { digest: 'global-123' });
      error.stack = 'PRIVATE_GLOBAL_STACK';
      const markup = renderToStaticMarkup(<GlobalError error={error} reset={vi.fn()} />);
      const document = new DOMParser().parseFromString(markup, 'text/html');

      expect(document.documentElement.lang).toBe('en');
      expect(document.querySelector('h1')?.textContent).toBe('Something went wrong');
      expect(document.body.textContent).toContain(
        'The app ran into an unexpected problem. Try again, or return home to get cooking.',
      );
      expect(document.querySelector('button')?.textContent).toContain('Try again');
      expect(document.querySelector('a')?.textContent).toContain('Go home');
      expect(document.querySelector('a')?.getAttribute('href')).toBe('/');
      expect(document.body.textContent).toContain('Reference:');
      expect(document.querySelector('code')?.textContent).toBe('global-123');
      expect(markup).not.toContain('PRIVATE_GLOBAL_DETAIL');
      expect(markup).not.toContain('PRIVATE_GLOBAL_STACK');
    });

    it('keeps fallback reset functional and omits absent digest and reset controls', async () => {
      const reset = vi.fn();
      const user = userEvent.setup();
      const { rerender } = render(<ErrorState onReset={reset} />);
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(reset).toHaveBeenCalledOnce();
      expect(screen.queryByText(/Reference:/)).not.toBeInTheDocument();

      rerender(<ErrorState />);
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Go home' })).toHaveAttribute('href', '/');
    });
  });
});
