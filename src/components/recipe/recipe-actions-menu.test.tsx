import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';

import arMessages from '~/messages/ar.json';
import deMessages from '~/messages/de.json';
import enMessages from '~/messages/en.json';
import esMessages from '~/messages/es.json';
import { IntlWrapper } from '~/test/intl';
import { RecipeActionsMenu } from './recipe-actions-menu';

afterEach(cleanup);

function menu(label?: string) {
  return (
    <IntlWrapper>
      <RecipeActionsMenu label={label}>
        <a href="/print">Print</a>
        <button type="button">Share</button>
      </RecipeActionsMenu>
    </IntlWrapper>
  );
}

describe('RecipeActionsMenu readiness (#1269)', () => {
  it('disables the composed native SSR trigger until hydration, preserving its custom name', () => {
    const component = menu('Recipe options');
    const container = document.createElement('div');
    container.innerHTML = renderToString(component);
    document.body.appendChild(container);
    try {
      const trigger = within(container).getByRole('button', { name: 'Recipe options' });
      expect(trigger.tagName).toBe('BUTTON');
      expect(trigger).toBeDisabled();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(within(container).getByText('More')).toBeVisible();

      render(component, { container, hydrate: true });

      expect(trigger).toBeEnabled();
      expect(trigger).toHaveAccessibleName('Recipe options');
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    } finally {
      container.remove();
    }
  });

  it.each(['{Enter}', ' '])(
    'opens with %s after hydration and returns focus on Escape',
    async (key) => {
      const user = userEvent.setup();
      render(menu());
      const trigger = screen.getByRole('button', { name: 'More recipe actions' });
      expect(trigger).toBeEnabled();
      trigger.focus();

      await user.keyboard(key);

      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      const print = screen.getByRole('link', { name: 'Print' });
      expect(print).toBeVisible();
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
      expect(screen.getByRole('button', { name: 'Share' })).toBeVisible();

      await user.keyboard('{Escape}');

      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(trigger).toHaveFocus();
      expect(screen.queryByRole('link', { name: 'Print' })).not.toBeInTheDocument();
    },
  );
});

const localeCases = [
  { locale: 'en', messages: enMessages },
  { locale: 'de', messages: deMessages },
  { locale: 'es', messages: esMessages },
  { locale: 'ar', messages: arMessages },
] as const;

describe('RecipeActionsMenu accessible name (#1221)', () => {
  it.each(localeCases)(
    'names the content dialog from the real $locale catalog',
    async ({ locale, messages }) => {
      const user = userEvent.setup();
      const actions = messages.recipe.actions;
      render(
        <IntlWrapper locale={locale} messages={messages}>
          <RecipeActionsMenu>
            <a href="/print">{messages.recipeDetail.actions.print}</a>
            <button type="button">{actions.more}</button>
          </RecipeActionsMenu>
        </IntlWrapper>,
      );
      const trigger = screen.getByRole('button', { name: actions.moreActions });
      expect(trigger).toBeEnabled();
      expect(trigger).toHaveTextContent(actions.more);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      trigger.focus();
      await user.keyboard('{Enter}');

      const dialog = await screen.findByRole('dialog');
      expect(dialog).toHaveAccessibleName(actions.moreActions);
      expect(dialog).not.toHaveAttribute('aria-modal', 'true');
      const print = within(dialog).getByRole('link', {
        name: messages.recipeDetail.actions.print,
      });
      expect(print).toBeVisible();
      expect(within(dialog).getByRole('button', { name: actions.more })).toBeVisible();
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();

      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    },
  );

  it.each(localeCases)(
    'uses the custom label for both trigger and content in $locale',
    async ({ locale, messages }) => {
      const user = userEvent.setup();
      const label = messages.recipeDetail.actions.print;
      render(
        <IntlWrapper locale={locale} messages={messages}>
          <RecipeActionsMenu label={label}>
            <button type="button">{messages.recipe.actions.more}</button>
          </RecipeActionsMenu>
        </IntlWrapper>,
      );

      const trigger = screen.getByRole('button', { name: label });
      expect(trigger).toBeEnabled();
      expect(trigger).toHaveTextContent(messages.recipe.actions.more);
      await user.click(trigger);
      expect(await screen.findByRole('dialog')).toHaveAccessibleName(label);
    },
  );
});
