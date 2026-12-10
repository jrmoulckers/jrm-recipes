import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IntlWrapper } from '~/test/intl';
import { CommandMenu } from './command-menu';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('~/components/recipe/recipe-image', () => ({ RecipeImage: () => null }));

const recipe = {
  id: 'carbonara',
  title: 'Spaghetti Carbonara',
  slug: 'spaghetti-carbonara',
  imageUrl: null,
  cuisine: null,
  tags: [],
};
const unavailable = 'Recipe search is unavailable. Try again.';
const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'scrollIntoView',
);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function search(query = 'Carbonara') {
  fireEvent.change(screen.getByRole('combobox'), { target: { value: query } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn());
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  push.mockReset();
  render(<CommandMenu />, { wrapper: IntlWrapper });
  fireEvent.click(screen.getByRole('button', { name: 'Search recipes and pages' }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (scrollIntoViewDescriptor) {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollIntoViewDescriptor);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

describe('command-menu search availability (#1177)', () => {
  for (const failure of ['HTTP error', 'network rejection', 'invalid response'] as const) {
    it(`reports unavailable instead of empty after ${failure} and recovers on retry`, async () => {
      if (failure === 'HTTP error') {
        vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
      } else if (failure === 'network rejection') {
        vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
      } else {
        vi.mocked(fetch).mockResolvedValueOnce(Response.json({}));
      }
      await search();
      expect(screen.getByRole('status')).toHaveTextContent(unavailable);
      expect(screen.queryByText('No results for “Carbonara”')).not.toBeInTheDocument();
      expect(screen.getByRole('combobox')).toHaveValue('Carbonara');
      expect(screen.getByRole('combobox')).toHaveFocus();
      expect(
        screen.getByRole('option', { name: 'Search all recipes for “Carbonara”' }),
      ).toBeInTheDocument();

      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [recipe] }));
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(screen.getByRole('combobox')).toHaveFocus();
      expect(screen.getByRole('option', { name: recipe.title })).toBeInTheDocument();
      expect(screen.queryByText(unavailable)).not.toBeInTheDocument();
      fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
      fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
      expect(push).toHaveBeenCalledWith('/recipes/spaghetti-carbonara');
    });
  }

  it('shows genuine empty results only after successful empty responses', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [] }));
    await search();
    expect(screen.getByText('No results for “Carbonara”')).toBeInTheDocument();
    expect(screen.queryByText(unavailable)).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    expect(push).toHaveBeenCalledWith('/recipes?q=Carbonara');
  });

  it('preserves search-all keyboard handoff while unavailable', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await search();
    expect(screen.getByRole('status')).toHaveTextContent(unavailable);
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    expect(push).toHaveBeenCalledWith('/recipes?q=Carbonara');
  });

  it('keeps matching navigation commands usable while recipe search is unavailable', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await search('Recipes');
    expect(screen.getByRole('status')).toHaveTextContent(unavailable);
    expect(screen.getByRole('option', { name: 'Recipes', exact: true })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    expect(push).toHaveBeenCalledWith('/recipes');
  });

  for (const completion of ['success', 'HTTP error', 'network rejection'] as const) {
    it(`ignores obsolete ${completion} while the next query is debouncing`, async () => {
      const old = deferred<Response>();
      vi.mocked(fetch).mockReturnValueOnce(old.promise);
      await search();
      const signal = vi.mocked(fetch).mock.calls[0]?.[1]?.signal;
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Lasagna' } });
      expect(signal?.aborted).toBe(true);
      await act(async () => {
        if (completion === 'success') old.resolve(Response.json({ items: [recipe] }));
        else if (completion === 'HTTP error') old.resolve(new Response(null, { status: 503 }));
        else old.reject(new TypeError('Failed to fetch'));
      });
      expect(screen.queryByRole('option', { name: recipe.title })).not.toBeInTheDocument();
      expect(screen.queryByText(unavailable)).not.toBeInTheDocument();
      expect(screen.getByText('Searching…')).toBeInTheDocument();
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [] }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(screen.getByText('No results for “Lasagna”')).toBeInTheDocument();
    });
  }

  it('ignores a cancelled body that finishes after newer results', async () => {
    const body = deferred<{ items: typeof recipe[] }>();
    const response = Response.json({ items: [] });
    vi.spyOn(response, 'json').mockImplementation(() => body.promise);
    vi.mocked(fetch).mockResolvedValueOnce(response);
    await search();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [] }));
    await search('Lasagna');
    await act(async () => body.resolve({ items: [recipe] }));
    expect(screen.queryByRole('option', { name: recipe.title })).not.toBeInTheDocument();
    expect(screen.getByText('No results for “Lasagna”')).toBeInTheDocument();
  });

  it('clears old recipes and failures immediately for a changed query', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [recipe] }));
    await search();
    expect(screen.getByRole('option', { name: recipe.title })).toBeInTheDocument();
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Lasagna' } });
    expect(screen.queryByRole('option', { name: recipe.title })).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(screen.getByRole('status')).toHaveTextContent(unavailable);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Risotto' } });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.getByText('Searching…')).toBeInTheDocument();
  });

  for (const change of ['clear', 'shorten', 'reopen'] as const) {
    for (const completion of ['success', 'failure', 'abort'] as const) {
      it(`ignores late ${completion} after ${change} and retains navigation commands`, async () => {
        const pending = deferred<Response>();
        vi.mocked(fetch).mockReturnValueOnce(pending.promise);
        await search();
        const signal = vi.mocked(fetch).mock.calls[0]?.[1]?.signal;
        if (change === 'reopen') {
          fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
          fireEvent.click(screen.getByRole('button', { name: 'Search recipes and pages' }));
        } else {
          fireEvent.change(screen.getByRole('combobox'), {
            target: { value: change === 'clear' ? '' : 'R' },
          });
        }
        expect(signal?.aborted).toBe(true);
        await act(async () => {
          if (completion === 'success') pending.resolve(Response.json({ items: [recipe] }));
          else if (completion === 'abort') {
            pending.reject(new DOMException('Aborted', 'AbortError'));
          } else pending.reject(new TypeError('Failed to fetch'));
        });
        expect(screen.queryByRole('option', { name: recipe.title })).not.toBeInTheDocument();
        expect(screen.queryByText(unavailable)).not.toBeInTheDocument();
        expect(screen.queryByText('Searching…')).not.toBeInTheDocument();
        expect(screen.getByRole('option', { name: 'Recipes', exact: true })).toBeInTheDocument();
      });
    }
  }

  it('clears a displayed error when the menu reopens', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await search();
    expect(screen.getByRole('status')).toHaveTextContent(unavailable);
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Search recipes and pages' }));
    expect(screen.getByRole('combobox')).toHaveValue('');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
