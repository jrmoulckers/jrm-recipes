import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IntlWrapper } from '~/test/intl';
import { OfflineStorageMenu } from './offline-storage-menu';

const success = 'Offline cache cleared. Recipes rebuild as you browse.';
const retry = 'Retry clearing cached recipes & images';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openStorage(label?: string) {
  render(<OfflineStorageMenu label={label} />, { wrapper: IntlWrapper });
  fireEvent.click(screen.getByRole('button', { name: label ?? 'Offline storage' }));
  await screen.findByRole('dialog', { name: 'Offline storage' });
  return screen.getByRole('button', { name: 'Clear cached recipes & images' });
}

describe('OfflineStorageMenu clear outcomes', () => {
  it.each([undefined, 'Offline storage'])(
    'announces rejected deletion and allows a successful retry (label=%s)',
    async (label) => {
      const del = vi.fn().mockRejectedValue(new Error('blocked'));
      vi.stubGlobal('caches', { delete: del });
      const button = await openStorage(label);
      fireEvent.click(button);
      expect(await screen.findByRole('alert')).toHaveTextContent(
        "Couldn't clear the offline cache. Try again.",
      );
      expect(screen.queryByText(success)).not.toBeInTheDocument();
      const retryButton = screen.getByRole('button', { name: retry });
      await waitFor(() => expect(retryButton).toBeEnabled());
      del.mockResolvedValue(true);
      fireEvent.click(retryButton);
      expect(await screen.findByRole('status')).toHaveTextContent(success);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await waitFor(() => expect(button).toBeEnabled());
      expect(del.mock.calls.map(([name]) => name)).toEqual([
        'heirloom-recipes',
        'heirloom-recipe-images',
        'heirloom-recipes',
        'heirloom-recipe-images',
      ]);
    },
  );

  it('announces partial failure without claiming a complete clear', async () => {
    vi.stubGlobal('caches', {
      delete: vi.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('blocked')),
    });
    fireEvent.click(await openStorage());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Some cached recipes or images couldn't be cleared. Try again to clear the rest.",
    );
    expect(screen.queryByText(success)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: retry })).toBeEnabled());
  });

  it('does not announce success when Cache Storage is unavailable', async () => {
    vi.stubGlobal('caches', undefined);
    fireEvent.click(await openStorage());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "This browser can't access offline caches right now. Try again.",
    );
    expect(screen.queryByText(success)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: retry })).toBeEnabled());
  });

  it('catches unexpected API access errors at the dialog boundary', async () => {
    vi.stubGlobal('caches', {
      get delete() {
        throw new DOMException('Controlled API access failure', 'SecurityError');
      },
    });
    fireEvent.click(await openStorage());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't clear the offline cache. Try again.");
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    expect(screen.queryByText(success)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: retry })).toBeEnabled());
  });

  it('attempts both caches when delete throws synchronously and permits retry', async () => {
    const del = vi.fn((name: string) => {
      throw new DOMException(`Controlled synchronous deletion failure: ${name}`, 'SecurityError');
    });
    vi.stubGlobal('caches', { delete: del });
    fireEvent.click(await openStorage());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't clear the offline cache. Try again.",
    );
    expect(del.mock.calls.map(([name]) => name)).toEqual([
      'heirloom-recipes',
      'heirloom-recipe-images',
    ]);
    expect(screen.queryByText(success)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: retry })).toBeEnabled());
  });

  it('does not report a partial clear when the other cache was absent', async () => {
    vi.stubGlobal('caches', {
      delete: vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('blocked')),
    });
    fireEvent.click(await openStorage());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't clear the offline cache. Try again.",
    );
    expect(screen.queryByText(success)).not.toBeInTheDocument();
  });

  it.each([true, false])('accepts fulfilled deletion results (%s)', async (removed) => {
    vi.stubGlobal('caches', { delete: vi.fn().mockResolvedValue(removed) });
    const button = await openStorage();
    fireEvent.click(button);
    expect(await screen.findByRole('status')).toHaveTextContent(success);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(button).toBeEnabled());
  });

  it('removes stale success while a new attempt is pending and then fails', async () => {
    const del = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('caches', { delete: del });
    const button = await openStorage();
    fireEvent.click(button);
    await screen.findByText(success);
    await waitFor(() => expect(button).toBeEnabled());
    let reject!: (error: Error) => void;
    const pending = new Promise<boolean>((_, rejectPromise) => {
      reject = rejectPromise;
    });
    del.mockReturnValue(pending);
    fireEvent.click(button);
    expect(screen.queryByText(success)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clearing…' })).toBeDisabled();
    await act(async () => reject(new Error('blocked')));
    await screen.findByRole('alert');
    expect(screen.queryByText(success)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: retry })).toBeEnabled());
  });
});
