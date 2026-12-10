import { expect, test, type Page } from '@playwright/test';

const success = 'Offline cache cleared. Recipes rebuild as you browse.';
const retry = 'Retry clearing cached recipes & images';
const cacheNames = ['heirloom-recipes', 'heirloom-recipe-images'];

test.use({ viewport: { width: 1194, height: 1030 } });

declare global {
  interface Window {
    offlineClearProbe?: {
      calls: string[];
      descriptor: PropertyDescriptor;
      cachesDescriptor?: PropertyDescriptor;
      caches: CacheStorage;
      rejectPending?: () => void;
    };
  }
}

async function injectDeletion(
  page: Page,
  mode: 'failed' | 'partial' | 'absent' | 'success' | 'pending' | 'unavailable',
) {
  // All outcomes are simulated; this probe never calls native cache deletion.
  await page.evaluate((mode) => {
    const descriptor = Object.getOwnPropertyDescriptor(CacheStorage.prototype, 'delete');
    if (!descriptor) throw new Error('CacheStorage.delete descriptor is missing');
    const probe: NonNullable<Window['offlineClearProbe']> = window.offlineClearProbe ?? {
      calls: [],
      descriptor,
      cachesDescriptor: Object.getOwnPropertyDescriptor(window, 'caches'),
      caches: window.caches,
    };
    probe.calls = [];
    window.offlineClearProbe = probe;
    if (mode === 'unavailable') {
      Object.defineProperty(window, 'caches', { configurable: true, value: undefined });
      return;
    }
    const error = () => new DOMException('Controlled cache deletion failure', 'SecurityError');
    const pending =
      mode === 'pending'
        ? new Promise<boolean>((_, reject) => {
            probe.rejectPending = () => reject(error());
          })
        : undefined;
    Object.defineProperty(CacheStorage.prototype, 'delete', {
      ...descriptor,
      value: (name: string) => {
        probe.calls.push(name);
        if (pending) return pending;
        if (mode === 'failed' || (mode === 'partial' && name === 'heirloom-recipe-images')) {
          return Promise.reject(error());
        }
        return Promise.resolve(mode !== 'absent');
      },
    });
  }, mode);
}

test.afterEach(async ({ page }) => {
  await page.evaluate(() => {
    const probe = window.offlineClearProbe;
    if (!probe) return;
    Object.defineProperty(CacheStorage.prototype, 'delete', probe.descriptor);
    if (probe.cachesDescriptor) {
      Object.defineProperty(window, 'caches', probe.cachesDescriptor);
    } else {
      Reflect.deleteProperty(window, 'caches');
    }
    for (const [actual, expected] of [
      [Object.getOwnPropertyDescriptor(CacheStorage.prototype, 'delete'), probe.descriptor],
      [Object.getOwnPropertyDescriptor(window, 'caches'), probe.cachesDescriptor],
    ]) {
      for (const key of [
        'value',
        'get',
        'set',
        'writable',
        'enumerable',
        'configurable',
      ] as const) {
        if (actual?.[key] !== expected?.[key]) {
          throw new Error(`Cache Storage descriptor ${key} was not restored`);
        }
      }
    }
    if (window.caches !== probe.caches) throw new Error('CacheStorage identity was not restored');
    delete window.offlineClearProbe;
  });
});

for (const entry of ['profile', 'header'] as const) {
  test(`bug #1188: ${entry} storage reports failures and supports keyboard retry`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    if (entry === 'header') await page.setViewportSize({ width: 1440, height: 1030 });
    await page.goto('/profile');
    if (entry === 'header') {
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Offline storage' }).click();
    } else {
      await page.getByRole('button', { name: 'Offline storage', exact: true }).click();
    }
    const dialog = page.getByRole('dialog', { name: 'Offline storage', exact: true });
    await expect(dialog).toBeVisible();
    await injectDeletion(page, 'failed');
    const clear = dialog.getByRole('button', { name: 'Clear cached recipes & images' });
    await clear.click();
    await expect(dialog.getByRole('alert')).toHaveText(
      "Couldn't clear the offline cache. Try again.",
    );
    await expect(dialog.getByText(success, { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => window.offlineClearProbe?.calls)).toEqual(cacheNames);
    const retryButton = dialog.getByRole('button', { name: retry });
    await expect(retryButton).toBeEnabled();
    await injectDeletion(page, 'absent');
    await retryButton.focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('status')).toHaveText(success);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    expect(await page.evaluate(() => window.offlineClearProbe?.calls)).toEqual(cacheNames);
    await expect(clear).toBeEnabled();
    await injectDeletion(page, 'pending');
    await clear.click();
    await expect(dialog.getByText(success, { exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Clearing…' })).toBeDisabled();
    await page.evaluate(() => window.offlineClearProbe?.rejectPending?.());
    await expect(dialog.getByRole('alert')).toHaveText(
      "Couldn't clear the offline cache. Try again.",
    );
    await expect(retryButton).toBeEnabled();
    await expect(dialog.getByText(success, { exact: true })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });
}

for (const mode of ['partial', 'success', 'absent', 'unavailable'] as const) {
  test(`bug #1188: storage distinguishes ${mode} from complete failure`, async ({ page }) => {
    await page.goto('/profile');
    await page.getByRole('button', { name: 'Offline storage', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Offline storage', exact: true });
    await injectDeletion(page, mode);
    await dialog.getByRole('button', { name: 'Clear cached recipes & images' }).click();
    if (mode === 'success' || mode === 'absent') {
      await expect(dialog.getByRole('status')).toHaveText(success);
      await expect(dialog.getByRole('alert')).toHaveCount(0);
    } else {
      await expect(dialog.getByRole('alert')).toHaveText(
        mode === 'partial'
          ? "Some cached recipes or images couldn't be cleared. Try again to clear the rest."
          : "This browser can't access offline caches right now. Try again.",
      );
      await expect(dialog.getByText(success, { exact: true })).toHaveCount(0);
      await expect(dialog.getByRole('button', { name: retry })).toBeEnabled();
    }
    if (mode !== 'unavailable') {
      expect(await page.evaluate(() => window.offlineClearProbe?.calls)).toEqual(cacheNames);
    }
  });
}
