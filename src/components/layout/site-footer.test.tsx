import { cleanup, render, screen } from '@testing-library/react';
import { isValidElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTranslator } from 'next-intl';

import { SiteFooter } from './site-footer';
import { brand } from '~/config/brand';
import { SUPPORTED_LOCALES, type Locale } from '~/config/i18n';
import { pickMessages } from '~/i18n/messages';
import { SHELL_NAMESPACES } from '~/i18n/route-namespaces';
import ar from '~/messages/ar.json';
import de from '~/messages/de.json';
import en from '~/messages/en.json';
import es from '~/messages/es.json';
import { IntlWrapper } from '~/test/intl';

const catalogs = { en, es, de, ar };
const state = vi.hoisted(() => ({ locale: 'de' as Locale }));

vi.mock('next-intl/server', () => ({
  getTranslations: async (
    namespace:
      | 'settings.notificationsPage'
      | 'settings.notificationsPage.signIn'
      | 'settings.dietaryPage'
      | 'settings.dietaryPage.signIn',
  ) => createTranslator({ locale: state.locale, messages: catalogs[state.locale], namespace }),
}));
vi.mock('~/server/auth', () => ({
  getCurrentUser: async () => null,
  isAuthConfigured: () => true,
}));
vi.mock('~/server/db', () => ({ isDbConfigured: () => true }));
vi.mock('~/server/dietary/queries', () => ({
  listCustomRestrictionsForProfiles: vi.fn(),
  listMemberProfiles: vi.fn(),
}));
vi.mock('~/server/dietary/targets', () => ({ listNutritionTargetsForUser: vi.fn() }));
vi.mock('~/server/groups/queries', () => ({ listMyGroups: vi.fn() }));
vi.mock('~/server/billing/entitlements', () => ({ getEntitlements: vi.fn() }));
vi.mock('~/components/i18n/route-messages', () => ({
  withRouteMessages: (Page: () => Promise<ReactNode>) => Page,
}));
vi.mock('~/components/dietary/dietary-profiles-manager', () => ({
  DietaryProfilesManager: () => null,
}));
vi.mock('~/components/dietary/smart-dietary-analysis', () => ({
  SmartDietaryAnalysis: () => null,
}));
vi.mock('~/components/settings/digest-opt-in', () => ({ DigestOptIn: () => null }));

import NotificationsPage from '~/app/(main)/settings/notifications/page';
import DietaryPage from '~/app/(main)/settings/dietary/page';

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
      expect(
        screen.getByRole('navigation', { name: messages.footer.landmark }),
      ).toBeInTheDocument();
      const links = [
        [messages.footer.recipes, '/recipes'],
        [messages.footer.family, '/groups'],
        [messages.footer.create, '/recipes/new'],
        [messages.footer.pricing, '/pricing'],
        [messages.footer.billing, '/settings/billing'],
        [messages.footer.github, brand.links.github],
      ] as const;
      for (const [label, href] of links) {
        expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', href);
      }
      const github = screen.getByRole('link', { name: messages.footer.github });
      expect(github).toHaveAttribute('target', '_blank');
      expect(github).toHaveAttribute('rel', 'noreferrer');
      if (locale === 'en') {
        expect(messages.metadata.tagline).toBe(brand.tagline);
      } else {
        expect(screen.queryByText(brand.tagline, { exact: true })).not.toBeInTheDocument();
      }
    },
  );

  it.each(['de', 'ar'] as const)(
    'keeps configured-anonymous private settings and the persistent %s footer localized',
    async (locale) => {
      state.locale = locale;
      const messages = catalogs[locale];
      const pages = [
        [NotificationsPage, messages.settings.notificationsPage.signIn],
        [DietaryPage, messages.settings.dietaryPage.signIn],
      ] as const;
      for (const [Page, copy] of pages) {
        const nudge = await Page({});
        if (
          !isValidElement(nudge) ||
          typeof nudge.type !== 'function' ||
          nudge.type.name !== 'SignInNudge'
        ) {
          throw new Error('Expected the actual configured-anonymous SignInNudge server branch');
        }
        const SignInNudge = nudge.type as () => Promise<ReactNode>;
        render(
          <IntlWrapper locale={locale} messages={pickMessages(messages, SHELL_NAMESPACES)}>
            <main>{await SignInNudge()}</main>
            <SiteFooter />
          </IntlWrapper>,
        );
        expect(screen.getByRole('heading', { level: 1, name: copy.title })).toBeInTheDocument();
        expect(screen.getByText(copy.body)).toBeInTheDocument();
        expect(screen.getByRole('contentinfo')).toHaveTextContent(messages.metadata.tagline);
        expect(
          screen.getByRole('navigation', { name: messages.footer.landmark }),
        ).toBeInTheDocument();
        cleanup();
      }
    },
  );
});
