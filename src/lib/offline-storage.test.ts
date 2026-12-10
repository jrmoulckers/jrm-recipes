import { describe, expect, it, vi } from 'vitest';

import {
  APP_RUNTIME_CACHE_NAMES,
  clearAppCaches,
  estimateOfflineStorage,
  formatBytes,
  requestPersistentStorage,
} from './offline-storage';

describe('estimateOfflineStorage', () => {
  it('reports usage, quota, and ratio when supported', async () => {
    const manager = {
      estimate: vi.fn().mockResolvedValue({ usage: 25, quota: 100 }),
    };
    const result = await estimateOfflineStorage(manager);
    expect(result).toEqual({
      supported: true,
      usage: 25,
      quota: 100,
      ratio: 0.25,
    });
  });

  it('is unsupported when the API is missing', async () => {
    const result = await estimateOfflineStorage(undefined);
    expect(result.supported).toBe(false);
    expect(result.ratio).toBe(0);
  });

  it('degrades gracefully when estimate throws', async () => {
    const manager = { estimate: vi.fn().mockRejectedValue(new Error('nope')) };
    const result = await estimateOfflineStorage(manager);
    expect(result.supported).toBe(false);
  });

  it('clamps ratio and tolerates a zero quota', async () => {
    const manager = {
      estimate: vi.fn().mockResolvedValue({ usage: 10, quota: 0 }),
    };
    const result = await estimateOfflineStorage(manager);
    expect(result.ratio).toBe(0);
  });
});

describe('clearAppCaches', () => {
  it('deletes each named runtime cache and counts removals', async () => {
    const del = vi.fn(async (name: string) => name === APP_RUNTIME_CACHE_NAMES[0]);
    const removed = await clearAppCaches({ delete: del });
    expect(del).toHaveBeenCalledTimes(APP_RUNTIME_CACHE_NAMES.length);
    expect(removed).toEqual({ supported: true, removed: 1, absent: 1, failures: [] });
    expect(del.mock.calls.map(([name]) => name)).toEqual(APP_RUNTIME_CACHE_NAMES);
  });

  it('targets only the recipe page + image caches, not the precache', () => {
    expect(APP_RUNTIME_CACHE_NAMES).toEqual(['heirloom-recipes', 'heirloom-recipe-images']);
  });

  it('reports when the Cache Storage API is unavailable', async () => {
    expect(await clearAppCaches(undefined)).toEqual({ supported: false });
  });

  it('preserves every rejected deletion instead of treating it as absent', async () => {
    const error = new Error('locked');
    const del = vi.fn().mockRejectedValue(error);
    expect(await clearAppCaches({ delete: del })).toEqual({
      supported: true,
      removed: 0,
      absent: 0,
      failures: APP_RUNTIME_CACHE_NAMES.map((name) => ({ name, error })),
    });
    expect(del).toHaveBeenCalledTimes(2);
  });

  it('reports partial deletion and still attempts every allowed cache', async () => {
    const error = new Error('locked');
    const del = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(true);
    expect(await clearAppCaches({ delete: del })).toEqual({
      supported: true,
      removed: 1,
      absent: 0,
      failures: [{ name: APP_RUNTIME_CACHE_NAMES[0], error }],
    });
    expect(del).toHaveBeenCalledTimes(2);
  });

  it('keeps legitimately absent caches distinct from failures', async () => {
    const del = vi.fn().mockResolvedValue(false);
    expect(await clearAppCaches({ delete: del })).toEqual({
      supported: true,
      removed: 0,
      absent: 2,
      failures: [],
    });
  });

  it('reports a fully successful deletion', async () => {
    const del = vi.fn().mockResolvedValue(true);
    expect(await clearAppCaches({ delete: del })).toEqual({
      supported: true,
      removed: 2,
      absent: 0,
      failures: [],
    });
    expect(del.mock.calls.map(([name]) => name)).toEqual(APP_RUNTIME_CACHE_NAMES);
  });

  it('reports synchronous deletion errors without skipping another cache', async () => {
    const error = new Error('blocked');
    const del = vi.fn((name: string) => {
      if (name === APP_RUNTIME_CACHE_NAMES[0]) throw error;
      return Promise.resolve(false);
    });
    expect(await clearAppCaches({ delete: del })).toEqual({
      supported: true,
      removed: 0,
      absent: 1,
      failures: [{ name: APP_RUNTIME_CACHE_NAMES[0], error }],
    });
    expect(del).toHaveBeenCalledTimes(2);
  });
});

describe('requestPersistentStorage', () => {
  it('short-circuits when already persisted', async () => {
    const persist = vi.fn();
    const granted = await requestPersistentStorage({
      persisted: vi.fn().mockResolvedValue(true),
      persist,
    });
    expect(granted).toBe(true);
    expect(persist).not.toHaveBeenCalled();
  });

  it('requests persistence when not yet persisted', async () => {
    const granted = await requestPersistentStorage({
      persisted: vi.fn().mockResolvedValue(false),
      persist: vi.fn().mockResolvedValue(true),
    });
    expect(granted).toBe(true);
  });

  it('returns false when unsupported or throwing', async () => {
    expect(await requestPersistentStorage(undefined)).toBe(false);
    const granted = await requestPersistentStorage({
      persisted: vi.fn().mockRejectedValue(new Error('x')),
      persist: vi.fn(),
    });
    expect(granted).toBe(false);
  });
});

describe('formatBytes', () => {
  it('formats across units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1_572_864)).toBe('1.5 MB');
    expect(formatBytes(120 * 1024 * 1024)).toBe('120 MB');
    expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe('3.0 GB');
  });

  it('guards against negative or non-finite input', () => {
    expect(formatBytes(-5)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
  });
});
