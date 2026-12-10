import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { SiteFooter } from './site-footer';
import { brand } from '~/config/brand';
import { SUPPORTED_LOCALES } from '~/config/i18n';
import { pickMessages } from '~/i18n/messages';
import { SHELL_NAMESPACES } from '~/i18n/route-namespaces';
import ar from '~/messages/ar.json';
import de from '~/messages/de.json';
import en from '~/messages/en.json';
import es from '~/messages/es.json';
import { IntlWrapper } from '~/test/intl';

const catalogs = { en, es, de, ar };

afterEach(cleanup);

describe('SiteFooter', () => {
  it('labels the footer nav landmark from the message catalog', () => {
    render(
      <IntlWrapper>
        <SiteFooter />
      </IntlWrapper>,
    );

    expect(screen.getByRole('navigation', { name: 'Footer' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Recipes' })).toBeInTheDocument();
  });

  it.each(SUPPORTED_LOCALES)(
    'renders the %s tagline from the persistent shell catalog without changing branding or destinations',
    (locale) => {
      const messages = catalogs[locale];
      render(
        <IntlWrapper locale={locale} messages={pickMessages(messages, SHELL_NAMESPACES)}>
          <SiteFooter />
        </IntlWrapper>,
      );

      expect(screen.getByText(messages.metadata.tagline, { exact: true })).toBeInTheDocument();
      expect(screen.getByText(brand.name, { exact: true })).toBeInTheDocument();
      expect(screen.getByRole('navigation', { name: messages.footer.landmark })).toBeInTheDocument();
      for (const [label, href] of [
        [messages.footer.recipes, '/recipes'],
        [messages.footer.family, '/groups'],
        [messages.footer.create, '/recipes/new'],
        [messages.footer.pricing, '/pricing'],
        [messages.footer.billing, '/settings/billing'],
        [messages.footer.github, brand.links.github],
      ]) {
        expect(screen.getByRole('link', { name: label, exact: true })).toHaveAttribute('href', href);
      }
      const github = screen.getByRole('link', { name: messages.footer.github, exact: true });
      expect(github).toHaveAttribute('target', '_blank');
      expect(github).toHaveAttribute('rel', 'noreferrer');
      if (locale === 'en') {
        expect(messages.metadata.tagline).toBe(brand.tagline);
      } else {
        expect(screen.queryByText(brand.tagline, { exact: true })).not.toBeInTheDocument();
      }
    },
  );
});
