import type * as React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useBottomNavStore } from '~/lib/bottom-nav-store';
import { IntlWrapper } from '~/test/intl';

const pathnameMock = vi.fn(() => '/plan');
vi.mock('next/navigation', () => ({
  usePathname: () => pathnameMock(),
}));

import { BottomNav, MainNav } from './main-nav';

afterEach(cleanup);

function renderNav(ui: React.ReactElement) {
  return render(<IntlWrapper>{ui}</IntlWrapper>);
}

describe('MainNav', () => {
  it('labels the primary nav landmark from the message catalog', () => {
    pathnameMock.mockReturnValue('/plan');
    renderNav(<MainNav />);

    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
  });

  it('marks the active link with aria-current and a non-color indicator', () => {
    pathnameMock.mockReturnValue('/plan');
    renderNav(<MainNav />);

    const active = screen.getByRole('link', { name: 'Plan' });
    expect(active).toHaveAttribute('aria-current', 'page');
    // Non-color cue (WCAG 1.4.1): active weight differs from inactive.
    expect(active.className).toContain('font-semibold');

    const inactive = screen.getByRole('link', { name: 'Home' });
    expect(inactive).not.toHaveAttribute('aria-current');
    expect(inactive.className).not.toContain('font-semibold');
  });

  it('keeps Recipes inactive on the create route and omits the Create link', () => {
    pathnameMock.mockReturnValue('/recipes/new');
    renderNav(<MainNav />);

    expect(screen.getByRole('link', { name: 'Recipes' })).not.toHaveAttribute('aria-current');
    // "Create" is no longer a horizontal nav link. It is represented by the
    // prominent "New recipe" header CTA, so it must not appear in the bar.
    expect(screen.queryByRole('link', { name: 'Create' })).toBeNull();
  });
});

describe('BottomNav', () => {
  it('labels the mobile nav landmark and marks the active tab', () => {
    pathnameMock.mockReturnValue('/plan');
    renderNav(<BottomNav />);

    expect(screen.getByRole('navigation', { name: 'Primary mobile' })).toBeInTheDocument();

    const active = screen.getByRole('link', { name: 'Plan' });
    expect(active).toHaveAttribute('aria-current', 'page');
    expect(active.className).toContain('font-semibold');
  });

  it('surfaces a Profile tab in the fixed last slot instead of a More menu', () => {
    pathnameMock.mockReturnValue('/plan');
    renderNav(<BottomNav />);

    // Overflow destinations are no longer top-level tabs.
    expect(screen.queryByRole('link', { name: 'Journal' })).not.toBeInTheDocument();
    // There is no longer a duplicate "More" menu.
    expect(screen.queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
    // The Profile tab links to the hub.
    const profile = screen.getByRole('link', { name: 'Profile' });
    expect(profile).toHaveAttribute('href', '/profile');
  });

  it('marks the Profile tab active on profile routes', () => {
    pathnameMock.mockReturnValue('/profile');
    renderNav(<BottomNav />);

    expect(screen.getByRole('link', { name: 'Profile' })).toHaveAttribute('aria-current', 'page');
  });

  it.each([
    '/pricing',
    '/redeem',
    '/cooks/jrmoulckers',
    '/cooks/jrmoulckers/followers',
    '/cooks/jrmoulckers/following',
    '/cooks/printmaker',
    '/cooks/new',
    '/cooks/edit',
    '/recipes/cook-with',
    '/recipes/cook',
    '/recipes/print',
    '/recipes/cookbook/sunday-sauce',
    '/recipes/printmaker/sunday-sauce',
    '/recipes/lucia/cook',
    '/recipes/lucia/print',
    '/recipes/lucia/cookbook',
    '/recipes/lucia/printable-cake',
    '/recipes/lucia/new',
    '/recipes/lucia/edit',
    '/collections/print',
  ])('keeps the default bottom tabs on ordinary route %s', (pathname) => {
    pathnameMock.mockReturnValue(pathname);
    renderNav(<BottomNav />);

    const nav = screen.getByRole('navigation', { name: 'Primary mobile' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Home', 'Recipes', 'Plan', 'Shopping', 'Profile']);
  });

  it.each([
    '/recipes/lucia/sunday-sauce/cook',
    '/recipes/lucia/sunday-sauce/print',
    '/recipes/lucia/sunday-sauce/keepsake',
    '/recipes/lucia/sunday-sauce/edit',
    '/recipes/cookbook/printable-cake/cook',
    '/recipes/new',
    '/plan/print',
    '/collections/family/print',
  ])('hides itself on focused route %s', (pathname) => {
    pathnameMock.mockReturnValue(pathname);
    const { container } = renderNav(<BottomNav />);

    expect(container).toBeEmptyDOMElement();
  });

  it('preserves hydrated pinned tabs and the final Profile slot on ordinary cook routes', () => {
    const { pinned, hydrated } = useBottomNavStore.getState();
    useBottomNavStore.setState({
      pinned: ['journal', 'saved', 'family', 'discover'],
      hydrated: true,
    });
    try {
      pathnameMock.mockReturnValue('/cooks/jrmoulckers');
      renderNav(<BottomNav />);

      const nav = screen.getByRole('navigation', { name: 'Primary mobile' });
      expect(
        within(nav)
          .getAllByRole('link')
          .map((link) => link.getAttribute('href')),
      ).toEqual(['/journal', '/collections', '/groups', '/discover', '/profile']);
    } finally {
      cleanup();
      useBottomNavStore.setState({ pinned, hydrated });
    }
  });

  it('updates visibility when navigating between ordinary and focused routes', () => {
    pathnameMock.mockReturnValue('/pricing');
    const { rerender } = renderNav(<BottomNav />);

    for (const pathname of [
      '/cooks/jrmoulckers',
      '/cooks/jrmoulckers/followers',
      '/cooks/jrmoulckers/following',
      '/recipes/lucia/print',
    ]) {
      pathnameMock.mockReturnValue(pathname);
      rerender(
        <IntlWrapper>
          <BottomNav />
        </IntlWrapper>,
      );
      expect(screen.getByRole('navigation', { name: 'Primary mobile' })).toBeInTheDocument();
    }

    pathnameMock.mockReturnValue('/recipes/lucia/sunday-sauce/edit');
    rerender(
      <IntlWrapper>
        <BottomNav />
      </IntlWrapper>,
    );
    expect(screen.queryByRole('navigation', { name: 'Primary mobile' })).not.toBeInTheDocument();

    pathnameMock.mockReturnValue('/recipes');
    rerender(
      <IntlWrapper>
        <BottomNav />
      </IntlWrapper>,
    );
    expect(screen.getByRole('link', { name: 'Recipes' })).toHaveAttribute('aria-current', 'page');
  });
});
