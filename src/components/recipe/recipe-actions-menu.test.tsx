import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';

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
