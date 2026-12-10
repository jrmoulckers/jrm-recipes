import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import deMessages from '~/messages/de.json';
import enMessages from '~/messages/en.json';
import { IntlWrapper } from '~/test/intl';
import { HeaderSettingsMenu } from './header-settings-menu';

// Keep the real popover while isolating preference controls from their providers.
vi.mock('~/components/theme/theme-switcher', () => ({
  ThemeSwitcher: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock('~/components/theme/kids-mode-toggle', () => ({
  KidsModeToggle: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock('~/components/i18n/locale-switcher', () => ({
  LocaleSwitcher: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock('~/components/a11y/accessibility-menu', () => ({
  AccessibilityMenu: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock('~/components/pwa/offline-storage-menu', () => ({
  OfflineStorageMenu: ({ label }: { label: string }) => <button>{label}</button>,
}));

afterEach(cleanup);

describe('HeaderSettingsMenu accessible name (#1197)', () => {
  it.each([
    { locale: 'en', messages: enMessages },
    { locale: 'de', messages: deMessages },
  ] as const)('names the nonmodal dialog from its visible $locale title', async (catalog) => {
    const { locale, messages } = catalog;
    const user = userEvent.setup();
    render(
      <IntlWrapper locale={locale} messages={messages}>
        <HeaderSettingsMenu />
      </IntlWrapper>,
    );

    await user.click(screen.getByRole('button', { name: messages.nav.settings, exact: true }));
    const dialog = await screen.findByRole('dialog', {
      name: messages.nav.settings,
      exact: true,
    });
    const title = within(dialog).getByText(messages.nav.settings, { exact: true });

    expect(title).toBeVisible();
    expect(title.id).not.toBe('');
    expect(dialog).toHaveAttribute('aria-labelledby', title.id);
    expect(document.getElementById(title.id)).toBe(title);
    expect(dialog).not.toHaveAttribute('aria-modal', 'true');
    for (const key of ['appearance', 'kidsMode', 'language', 'accessibility', 'offline'] as const) {
      expect(
        within(dialog).getByRole('button', {
          name: messages.profile.preferences[key],
          exact: true,
        }),
      ).toBeVisible();
    }
  });

  it('keeps distinct instance title associations stable across closing and reopening', async () => {
    const user = userEvent.setup();
    render(
      <>
        <IntlWrapper>
          <HeaderSettingsMenu />
        </IntlWrapper>
        <IntlWrapper locale="de" messages={deMessages}>
          <HeaderSettingsMenu />
        </IntlWrapper>
      </>,
    );

    const englishTrigger = screen.getByRole('button', {
      name: enMessages.nav.settings,
      exact: true,
    });
    await user.click(englishTrigger);
    const englishDialog = await screen.findByRole('dialog', {
      name: enMessages.nav.settings,
      exact: true,
    });
    const englishTitleId = within(englishDialog).getByText(enMessages.nav.settings, {
      exact: true,
    }).id;
    expect(englishTitleId).not.toBe('');
    expect(englishDialog).toHaveAttribute('aria-labelledby', englishTitleId);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(englishTrigger).toHaveFocus();

    await user.click(screen.getByRole('button', { name: deMessages.nav.settings, exact: true }));
    const germanDialog = await screen.findByRole('dialog', {
      name: deMessages.nav.settings,
      exact: true,
    });
    const germanTitle = within(germanDialog).getByText(deMessages.nav.settings, {
      exact: true,
    });
    expect(germanTitle.id).not.toBe('');
    expect(germanTitle.id).not.toBe(englishTitleId);
    expect(germanDialog).toHaveAttribute('aria-labelledby', germanTitle.id);
    expect(document.getElementById(germanTitle.id)).toBe(germanTitle);
    await user.keyboard('{Escape}');

    await user.click(englishTrigger);
    const reopened = await screen.findByRole('dialog', {
      name: enMessages.nav.settings,
      exact: true,
    });
    expect(reopened).toHaveAttribute('aria-labelledby', englishTitleId);
    expect(within(reopened).getByText(enMessages.nav.settings, { exact: true })).toHaveAttribute(
      'id',
      englishTitleId,
    );
  });
});
