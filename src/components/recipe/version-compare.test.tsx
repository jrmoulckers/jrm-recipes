import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { VersionCompare } from './version-compare';
import { compareRecipeVersionsAction } from '~/server/recipes/actions';
import type { RecipeDiff } from '~/lib/recipe-diff';
import { IntlWrapper } from '~/test/intl';

vi.mock('~/server/recipes/actions', () => ({ compareRecipeVersionsAction: vi.fn() }));
const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: toastError } }));

const compare = vi.mocked(compareRecipeVersionsAction);
const versions = [
  { versionNumber: 2, label: 'Updated' },
  { versionNumber: 1, label: 'Created' },
];
const emptySection = { lines: [], added: 0, removed: 0, changed: 0 };
const changed: RecipeDiff = {
  fields: [{ key: 'title', label: 'Title', before: 'Old title', after: 'New title' }],
  ingredients: emptySection,
  steps: emptySection,
  sourceImages: emptySection,
  identical: false,
  summary: { changed: 1, added: 0, removed: 0 },
};
const identical: RecipeDiff = {
  ...changed,
  fields: [],
  identical: true,
  summary: { changed: 0, added: 0, removed: 0 },
};

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  HTMLElement.prototype.hasPointerCapture ??= () => false;
  HTMLElement.prototype.setPointerCapture ??= vi.fn();
  HTMLElement.prototype.releasePointerCapture ??= vi.fn();
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function renderCompare(recipeId = 'recipe-one') {
  return render(<VersionCompare recipeId={recipeId} versions={versions} />, {
    wrapper: IntlWrapper,
  });
}

async function selectVersion(side: 'From' | 'To', label: string) {
  const trigger = screen.getByRole('combobox', { name: `Compare ${side.toLowerCase()} version` });
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  await userEvent.click(await screen.findByRole('option', { name: label }));
}

function deferredComparison() {
  let resolve!: (value: Awaited<ReturnType<typeof compareRecipeVersionsAction>>) => void;
  const promise = new Promise<Awaited<ReturnType<typeof compareRecipeVersionsAction>>>(
    (done) => (resolve = done),
  );
  compare.mockReturnValueOnce(promise);
  return async (value: Awaited<ReturnType<typeof compareRecipeVersionsAction>>) => {
    await act(async () => resolve(value));
  };
}

describe('VersionCompare stale result identity (#1175)', () => {
  it.each(['From', 'To'] as const)(
    'clears a settled result when %s changes without comparing automatically',
    async (side) => {
      compare.mockResolvedValue({ ok: true, diff: changed });
      renderCompare();
      await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
      expect(await screen.findByText('Old title')).toBeVisible();

      await selectVersion(side, 'v1 · Created');
      expect(screen.queryByText('Old title')).not.toBeInTheDocument();
      expect(screen.queryByText('1 changed')).not.toBeInTheDocument();
      expect(compare).toHaveBeenCalledTimes(1);

      compare.mockResolvedValue({ ok: true, diff: identical });
      await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
      expect(await screen.findByText('No differences')).toBeVisible();
      expect(compare).toHaveBeenLastCalledWith(
        'recipe-one',
        side === 'From' ? 1 : 2,
        side === 'To' ? 1 : 'current',
      );
    },
  );

  it.each(['From', 'To'] as const)(
    'rejects an obsolete pending response after %s changes away and back',
    async (side) => {
      const resolve = deferredComparison();
      renderCompare();
      await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
      expect(screen.getByRole('button', { name: 'Compare' })).toBeDisabled();

      await selectVersion(side, 'v1 · Created');
      await selectVersion(side, side === 'From' ? 'v2 · Updated' : 'Current recipe');
      await resolve({ ok: true, diff: changed });
      expect(screen.queryByText('Old title')).not.toBeInTheDocument();
      expect(compare).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Compare' })).toBeEnabled());
      compare.mockResolvedValue({ ok: true, diff: identical });
      await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
      expect(await screen.findByText('No differences')).toBeVisible();
    },
  );

  it('ignores an obsolete error and allows an explicit retry after a current error', async () => {
    const resolve = deferredComparison();
    renderCompare();
    await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
    await selectVersion('From', 'Current recipe');
    await resolve({ ok: false, error: 'NOT_FOUND' });
    expect(toastError).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Compare' })).toBeEnabled());

    compare.mockResolvedValueOnce({ ok: false, error: 'NOT_FOUND' });
    await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Compare' })).toBeEnabled());
    compare.mockResolvedValueOnce({ ok: true, diff: identical });
    await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
    expect(await screen.findByText('No differences')).toBeVisible();
    expect(compare).toHaveBeenLastCalledWith('recipe-one', 'current', 'current');
  });

  it('does not carry selections or a pending result into a different recipe', async () => {
    const resolve = deferredComparison();
    const view = renderCompare();
    await selectVersion('From', 'v1 · Created');
    await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
    view.rerender(<VersionCompare recipeId="recipe-two" versions={versions} />);
    await resolve({ ok: true, diff: changed });
    expect(screen.queryByText('Old title')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Compare from version' })).toHaveTextContent(
      'v2 · Updated',
    );
    compare.mockResolvedValueOnce({ ok: true, diff: identical });
    await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
    expect(await screen.findByText('No differences')).toBeVisible();
    expect(compare).toHaveBeenLastCalledWith('recipe-two', 2, 'current');
  });

  it('clears an already displayed result when the recipe changes', async () => {
    compare.mockResolvedValue({ ok: true, diff: changed });
    const view = renderCompare();
    await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
    expect(await screen.findByText('Old title')).toBeVisible();
    view.rerender(<VersionCompare recipeId="recipe-two" versions={versions} />);
    expect(screen.queryByText('Old title')).not.toBeInTheDocument();
    expect(compare).toHaveBeenCalledTimes(1);
  });
});
