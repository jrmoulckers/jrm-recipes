import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IntlWrapper } from '~/test/intl';
import { saveRecipeCookingSelection } from '~/lib/recipe-cooking-selection';
import {
  recipeUrl,
  serializeRecipeMarkdown,
  serializeRecipePlainText,
  serializeShareCaption,
} from './export';
import { PrintView } from './print-view';
import type { PrintRecipe } from './types';

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const recipe: PrintRecipe = {
  id: 'print-wrap',
  slug: `recipe-${'longslug'.repeat(20)}`,
  title: 'Print wrapping recipe',
  description: null,
  coverImageUrl: null,
  coverImageAlt: null,
  visibility: 'public',
  servings: null,
  servingsNoun: null,
  prepMinutes: null,
  cookMinutes: null,
  totalMinutes: null,
  difficulty: null,
  cuisine: null,
  cuisines: [],
  sourceName: null,
  sourceUrl: null,
  notes: null,
  author: null,
  ingredients: [],
  steps: [],
  tags: [],
};

describe('PrintView footer wrapping (#1174)', () => {
  it.each(['Full page', 'Two-column', '4×6 card', '3×5 card'])(
    '%s preserves full URLs with wrapping attribution and a fixed QR',
    (format) => {
      const sourceUrl = `https://example.com/${'source'.repeat(40)}`;
      for (const source of [
        { sourceName: null, sourceUrl: null },
        { sourceName: null, sourceUrl },
        { sourceName: 'Family cookbook', sourceUrl },
      ]) {
        const current = { ...recipe, ...source };
        const { container, unmount } = render(
          <IntlWrapper>
            <PrintView recipe={current} />
          </IntlWrapper>,
        );
        fireEvent.click(screen.getByRole('button', { name: format }));
        const footer = container.querySelector('.heirloom-print-document footer')!;
        const attribution = footer.firstElementChild!;
        expect(attribution).toHaveClass('min-w-0', 'flex-1', 'wrap-anywhere');
        expect(attribution.textContent).toContain(recipeUrl(current));
        if (source.sourceUrl && !format.includes('card')) {
          expect(attribution.querySelector('a')).toHaveAttribute('href', sourceUrl);
          expect(attribution.textContent).toContain(source.sourceName ?? sourceUrl);
        }
        expect(footer.querySelector('figure')).toHaveClass('shrink-0');
        const size = format.includes('card') ? '64' : '84';
        expect(footer.querySelector('svg')).toHaveAttribute('width', size);
        expect(footer.querySelector('svg')).toHaveAttribute('height', size);
        fireEvent.click(screen.getByRole('button', { name: 'Large print' }));
        expect(attribution).toHaveClass('wrap-anywhere');
        expect(attribution.textContent).toContain(recipeUrl(current));
        unmount();
      }
    },
  );

  it.each(['private', 'unlisted'])('preserves %s QR visibility', (visibility) => {
    const { container } = render(
      <IntlWrapper>
        <PrintView recipe={{ ...recipe, visibility }} />
      </IntlWrapper>,
    );
    const footer = container.querySelector('.heirloom-print-document footer')!;
    expect(footer.textContent).toContain(recipeUrl(recipe));
    expect(footer.querySelector('figure') !== null).toBe(visibility === 'unlisted');
  });

  describe('PrintView selection handoff (#1215)', () => {
    const current: PrintRecipe = {
      ...recipe,
      id: 'selected-print',
      servings: 4,
      ingredients: [
        {
          id: 'spaghetti',
          section: null,
          quantity: 400,
          quantityMax: null,
          unit: 'g',
          item: 'spaghetti',
          note: null,
          optional: false,
        },
        {
          id: 'pancetta',
          section: null,
          quantity: 150,
          quantityMax: null,
          unit: 'g',
          item: 'pancetta',
          note: null,
          optional: false,
        },
        {
          id: 'eggs',
          section: null,
          quantity: 4,
          quantityMax: null,
          unit: null,
          item: 'large eggs',
          note: null,
          optional: false,
        },
        {
          id: 'yolks',
          section: null,
          quantity: 2,
          quantityMax: null,
          unit: null,
          item: 'egg yolks',
          note: null,
          optional: false,
        },
        {
          id: 'parmesan',
          section: null,
          quantity: 100,
          quantityMax: null,
          unit: 'g',
          item: 'parmesan',
          note: null,
          optional: false,
        },
        {
          id: 'salt',
          section: null,
          quantity: 1,
          quantityMax: null,
          unit: 'tsp',
          item: 'salt',
          note: null,
          optional: false,
        },
      ],
    };

    it.each(['Full page', 'Two-column', '4×6 card', '3×5 card'])(
      '%s restores selected servings and unit-aware amounts in the printable document',
      (format) => {
        saveRecipeCookingSelection(current.id, { servings: 6, system: 'metric' });
        const { container, rerender, unmount } = render(
          <IntlWrapper>
            <PrintView recipe={current} />
          </IntlWrapper>,
        );
        fireEvent.click(screen.getByRole('button', { name: format }));
        const document = container.querySelector<HTMLElement>('.heirloom-print-document')!;
        expect(document).toHaveAttribute('aria-busy', 'false');
        expect(document.textContent).toContain('6 servings');
        expect(
          [...document.querySelectorAll('.heirloom-print-ingredient')].map((row) =>
            row.textContent?.replace(/\s+/g, ' ').trim(),
          ),
        ).toEqual([
          '600 g spaghetti',
          '225 g pancetta',
          '6 large eggs',
          '3 egg yolks',
          '150 g parmesan',
          '7.4 ml salt',
        ]);
        expect(document.textContent).not.toContain('400 g');
        expect(document.textContent).not.toContain('1 tsp');
        expect(document.querySelector('footer')?.textContent).toContain(recipeUrl(current));
        fireEvent.click(screen.getByRole('button', { name: 'Large print' }));
        rerender(
          <IntlWrapper>
            <PrintView recipe={{ ...current }} />
          </IntlWrapper>,
        );
        expect(document.textContent).toContain('600 g');
        expect(document.textContent).not.toContain('900 g');
        expect(screen.getByRole('button', { name: 'Print / Save PDF' })).toBeEnabled();
        unmount();
        const remounted = render(
          <IntlWrapper>
            <PrintView recipe={current} />
          </IntlWrapper>,
        );
        expect(
          remounted.container.querySelector('.heirloom-print-document')?.textContent,
        ).toContain('600 g');
      },
    );

    it('does not leak a previous recipe selection into a different recipe', () => {
      saveRecipeCookingSelection(current.id, { servings: 6, system: 'metric' });
      const { container, rerender } = render(
        <IntlWrapper>
          <PrintView recipe={current} />
        </IntlWrapper>,
      );
      expect(container.querySelector('.heirloom-print-document')?.textContent).toContain('600 g');
      rerender(
        <IntlWrapper>
          <PrintView recipe={{ ...current, id: 'another-recipe' }} />
        </IntlWrapper>,
      );
      const document = container.querySelector('.heirloom-print-document')!;
      expect(document.textContent).toContain('4 servings');
      expect(document.textContent).toContain('400 g');
      expect(document.textContent).toContain('1 tsp');
      expect(document.textContent).not.toContain('600 g');
    });

    it('hydrates authored markup before restoring selection without writing it or printing early', () => {
      saveRecipeCookingSelection(current.id, { servings: 6, system: 'metric' });
      const write = vi.spyOn(Storage.prototype, 'setItem');
      const remove = vi.spyOn(Storage.prototype, 'removeItem');
      const clear = vi.spyOn(Storage.prototype, 'clear');
      const print = vi.spyOn(window, 'print').mockImplementation(() => {});
      const ui = (
        <IntlWrapper>
          <PrintView recipe={current} />
        </IntlWrapper>
      );
      const container = document.createElement('div');
      container.innerHTML = renderToString(ui);
      document.body.append(container);
      const serverDocument = container.querySelector('.heirloom-print-document')!;
      expect(serverDocument).toHaveAttribute('aria-busy', 'true');
      expect(serverDocument.textContent).toContain('4 servings');
      expect(serverDocument.textContent).toContain('400 g');
      const button = screen.getByRole('button', { name: 'Print / Save PDF' });
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect(print).not.toHaveBeenCalled();

      const hydrated = render(ui, { container, hydrate: true });
      expect(container.querySelector('.heirloom-print-document')).toHaveAttribute(
        'aria-busy',
        'false',
      );
      expect(container.textContent).toContain('600 g');
      fireEvent.click(screen.getByRole('button', { name: 'Print / Save PDF' }));
      expect(print).toHaveBeenCalledTimes(1);
      expect(write).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(clear).not.toHaveBeenCalled();
      hydrated.unmount();
      container.remove();
    });

    it.each([null, '{', '{"servings":0}', '{"system":"invalid"}'])(
      'keeps the authored baseline with missing or invalid storage: %s',
      (raw) => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        if (raw != null) {
          sessionStorage.setItem(`heirloom:recipe-cooking-selection:${current.id}`, raw);
        }
        const { container } = render(
          <IntlWrapper>
            <PrintView recipe={current} />
          </IntlWrapper>,
        );
        expect(container.querySelector('.heirloom-print-document')?.textContent).toContain(
          '400 g',
        );
        expect(container.querySelector('.heirloom-print-document')?.textContent).toContain(
          '1 tsp',
        );
        expect(warn).toHaveBeenCalledTimes(raw == null ? 0 : 1);
        expect(screen.getByRole('button', { name: 'Print / Save PDF' })).toBeEnabled();
      },
    );

    it('reports unavailable storage and retains an enabled authored baseline', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('Storage unavailable', 'SecurityError');
      });
      const { container } = render(
        <IntlWrapper>
          <PrintView recipe={current} />
        </IntlWrapper>,
      );
      expect(container.querySelector('.heirloom-print-document')?.textContent).toContain('400 g');
      expect(warn).toHaveBeenCalledWith(
        'Unable to read recipe cooking selection',
        expect.any(DOMException),
      );
      expect(screen.getByRole('button', { name: 'Print / Save PDF' })).toBeEnabled();
    });

    it('does not enable Print until the recipe selection has been read', () => {
      let disabledAtRead: boolean | undefined;
      const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        disabledAtRead = screen
          .getByRole('button', { name: 'Print / Save PDF' })
          .hasAttribute('disabled');
        return '{"servings":6,"system":"metric"}';
      });
      const { container } = render(
        <IntlWrapper>
          <PrintView recipe={current} />
        </IntlWrapper>,
      );
      expect(read).toHaveBeenCalledWith(`heirloom:recipe-cooking-selection:${current.id}`);
      expect(disabledAtRead).toBe(true);
      expect(screen.getByRole('button', { name: 'Print / Save PDF' })).toBeEnabled();
      expect(container.querySelector('.heirloom-print-document')?.textContent).toContain('600 g');
    });

    it('continues to copy authored text and canonical links after selection restoration', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
      saveRecipeCookingSelection(current.id, { servings: 6, system: 'metric' });
      render(
        <IntlWrapper>
          <PrintView recipe={current} />
        </IntlWrapper>,
      );
      for (const [label, serialize] of [
        ['Copy as plain text', serializeRecipePlainText],
        ['Copy as Markdown', serializeRecipeMarkdown],
        ['Copy share caption', serializeShareCaption],
      ] as const) {
        await user.click(screen.getByRole('button', { name: 'Export', exact: true }));
        await user.click(screen.getByRole('menuitem', { name: label, exact: true }));
        await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(serialize(current)));
      }
      await user.click(screen.getByRole('button', { name: 'Copy link', exact: true }));
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(recipeUrl(current)));
    });
  });
});
