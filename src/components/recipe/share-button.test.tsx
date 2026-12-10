import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { ShareButton } from './share-button';
import { RecipeActionsMenu } from './recipe-actions-menu';
import { IntlWrapper } from '~/test/intl';

vi.mock('~/lib/analytics', () => ({ track: vi.fn() }));
vi.mock('~/server/recipes/actions', () => ({ setShareLinkStateAction: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const share = vi.fn<(data: ShareData) => Promise<void>>();
const copy = vi.fn<(text: string) => Promise<void>>();
const recipe = {
  title: 'Spaghetti Carbonara',
  author: 'Test cook',
  recipePath: '/recipes/test-cook/spaghetti-carbonara',
  shareUrl: 'https://example.com/recipes/test-cook/spaghetti-carbonara',
};
const failure =
  "Couldn't share the recipe. Open Share and choose Copy link to share it another way.";
let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  user = userEvent.setup();
  share.mockResolvedValue(undefined);
  copy.mockResolvedValue(undefined);
  vi.stubGlobal('navigator', {
    share,
    canShare: vi.fn(() => false),
    clipboard: { writeText: copy },
  });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function openShare(files: boolean, inActions = false) {
  vi.mocked(navigator.canShare).mockReturnValue(files);
  if (files) {
    vi.mocked(fetch).mockResolvedValue(
      new Response('card', { headers: { 'Content-Type': 'image/png' } }),
    );
  }
  const button = <ShareButton {...recipe} />;
  render(
    <IntlWrapper>
      {inActions ? <RecipeActionsMenu>{button}</RecipeActionsMenu> : button}
    </IntlWrapper>,
  );
  if (inActions) {
    await user.click(screen.getByRole('button', { name: 'More recipe actions' }));
  }
  await user.click(screen.getByRole('button', { name: 'Share' }));
  return screen.findByRole('menuitem', { name: files ? 'Share card…' : 'Share…' });
}

describe.each([false, true])('ShareButton native sharing, warmed files=%s (#1181)', (files) => {
  it.each(['NotAllowedError', 'DataError', 'TypeError'])(
    'reports %s with recovery guidance without automatically copying or retrying',
    async (name) => {
      share.mockRejectedValue(new DOMException('Synthetic failure', name));
      const item = await openShare(files);
      await act(async () => fireEvent.click(item));
      expect(share).toHaveBeenCalledTimes(1);
      expect(share.mock.calls[0]![0]).toMatchObject({
        title: recipe.title,
        url: recipe.shareUrl,
      });
      expect(share.mock.calls[0]![0].files?.length ?? 0).toBe(files ? 1 : 0);
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(failure);
      expect(copy).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    },
  );

  it('keeps AbortError cancellation and successful sharing quiet', async () => {
    share.mockRejectedValueOnce(new DOMException('Synthetic cancellation', 'AbortError'));
    const item = await openShare(files);
    await act(async () => fireEvent.click(item));
    expect(share).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Share' }));
    await act(async () =>
      fireEvent.click(screen.getByRole('menuitem', { name: files ? 'Share card…' : 'Share…' })),
    );
    expect(share).toHaveBeenCalledTimes(2);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
  });

  it.each(['NotAllowedError', 'AbortError', 'success'])(
    'handles pending %s after the parent actions dialog unmounts',
    async (outcome) => {
      let settle: () => void = () => {
        throw new Error('The native share handler has not been called');
      };
      share.mockImplementation(
        () =>
          new Promise<void>((resolve, reject) => {
            settle = () => {
              if (outcome === 'success') resolve();
              else reject(new DOMException('Synthetic deferred result', outcome));
            };
          }),
      );
      const item = await openShare(files, true);
      fireEvent.click(item);
      expect(share).toHaveBeenCalledTimes(1);
      expect(share.mock.calls[0]![0].files?.length ?? 0).toBe(files ? 1 : 0);
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      expect(screen.getByRole('dialog')).toBeVisible();
      expect(toast.error).not.toHaveBeenCalled();

      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
      await act(async () => settle());

      if (outcome === 'NotAllowedError') {
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(failure);
      } else {
        expect(toast.error).not.toHaveBeenCalled();
      }
      expect(toast.success).not.toHaveBeenCalled();
      expect(copy).not.toHaveBeenCalled();
      expect(share).toHaveBeenCalledTimes(1);
    },
  );

  it('invokes native sharing synchronously in the keyboard gesture', async () => {
    const item = await openShare(files);
    item.focus();
    fireEvent.keyDown(item, { key: 'Enter' });
    expect(share).toHaveBeenCalledTimes(1);
    await act(async () => {});
  });

  it('reports synchronous throws and still allows an explicit Copy link recovery', async () => {
    share.mockImplementation(() => {
      throw new Error('Synthetic synchronous failure');
    });
    const item = await openShare(files);
    await act(async () => fireEvent.click(item));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(failure);
    expect(copy).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Share' }));
    await user.click(screen.getByRole('menuitem', { name: 'Copy link' }));
    await waitFor(() => expect(copy).toHaveBeenCalledTimes(1));
    expect(copy.mock.calls[0]![0]).toContain(recipe.shareUrl);
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Recipe link copied');
    expect(share).toHaveBeenCalledTimes(1);
  });
});

it('preserves explicit clipboard failure feedback when native sharing is unavailable', async () => {
  vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
  copy.mockRejectedValue(new DOMException('Synthetic copy failure', 'NotAllowedError'));
  render(
    <IntlWrapper>
      <ShareButton {...recipe} />
    </IntlWrapper>,
  );
  await user.click(screen.getByRole('button', { name: 'Share' }));
  expect(screen.queryByRole('menuitem', { name: 'Share…' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('menuitem', { name: 'Copy link' }));
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("Couldn't copy the link");
  expect(share).not.toHaveBeenCalled();
});
