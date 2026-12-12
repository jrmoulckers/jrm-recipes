import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as FsModule from 'node:fs';

/**
 * Proves the invalidation half of the cache's write strategy actually fires
 * (issue #1044, ADR-0007), using the `recordingTx` harness style from
 * `mutations-food-link.test.ts` — no database.
 *
 * Two orderings are load-bearing and both are asserted here:
 *
 *  - the **delete happens inside the write transaction**, so the stale row can
 *    never outlive the edit that invalidated it;
 *  - the **refresh happens after the transaction resolves**, so a recompute
 *    never extends the lock and a failed recompute degrades to a miss rather
 *    than rolling the save back.
 */

vi.mock('server-only', () => ({}));

const { dbMock, resolveMock, refreshMock, timeline, diagnosticWrite, diagnosticLines } = vi.hoisted(
  () => ({
    dbMock: { transaction: vi.fn() },
    resolveMock: vi.fn(),
    refreshMock: vi.fn(),
    timeline: [] as string[],
    diagnosticWrite: vi.fn(),
    diagnosticLines: [] as string[],
  }),
);

vi.mock('node:fs', async (original) => {
  const actual = await original<typeof FsModule>();
  const filesystem = { ...actual, writeSync: diagnosticWrite };
  return { ...filesystem, default: filesystem };
});
vi.mock('~/server/db', () => ({
  db: dbMock,
  isDbConfigured: () => true,
}));

vi.mock('~/server/db/resolve-food', () => ({
  resolveFoodIds: resolveMock,
}));

vi.mock('~/server/dietary/assessments', () => ({
  refreshDeterministicDietaryAssessmentsForAuthorizedWrite: vi.fn(),
}));

vi.mock('./nutrition', () => ({
  refreshRecipeNutritionCache: refreshMock,
}));

import {
  recipeNutritionCache,
  recipes,
  recipeEvents,
  recipeIngredients,
  recipeSteps,
  recipeTags,
  recipeVersions,
  tags,
  type User,
} from '~/server/db/schema';
import { recipeInput } from './validation';
import { createRecipe, updateRecipe } from './mutations';
import { observeCreateRecipe, readCreateCiRecord } from './create-ci-diagnostics';

const author = { id: 'user_1' } as User;

function chainable(result: unknown) {
  return {
    returning: vi.fn(() => Promise.resolve(result)),
    onConflictDoNothing: vi.fn(() => Promise.resolve(undefined)),
    then: (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(onFulfilled, onRejected),
  };
}

function keyOf(table: unknown): string {
  switch (table) {
    case recipes:
      return 'recipes';
    case recipeIngredients:
      return 'recipeIngredients';
    case recipeSteps:
      return 'recipeSteps';
    case tags:
      return 'tags';
    case recipeTags:
      return 'recipeTags';
    case recipeEvents:
      return 'recipeEvents';
    case recipeVersions:
      return 'recipeVersions';
    case recipeNutritionCache:
      return 'recipeNutritionCache';
    default:
      return 'unknown';
  }
}

/** Records the tables written and deleted, in order, inside the transaction. */
function recordingTx(existing?: Record<string, unknown>) {
  const deletes: string[] = [];
  const insertOrder: string[] = [];

  const tx: Record<string, unknown> = {
    query: {
      groupMembers: { findFirst: vi.fn().mockResolvedValue(undefined) },
      recipes: { findFirst: vi.fn().mockResolvedValue(existing) },
      recipeSlugAliases: { findFirst: vi.fn().mockResolvedValue(undefined) },
      recipeCreators: { findFirst: vi.fn().mockResolvedValue(undefined) },
      recipeIngredients: { findMany: vi.fn().mockResolvedValue([]) },
      tags: { findMany: vi.fn(() => Promise.resolve([])) },
    },
    execute: vi.fn().mockResolvedValue(undefined),
    insert: vi.fn((table: unknown) => ({
      values: (_vals: unknown) => {
        const key = keyOf(table);
        insertOrder.push(key);
        return chainable(key === 'recipes' ? [{ id: 'r1', slug: 'apple-pie' }] : undefined);
      },
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({ where: vi.fn(() => Promise.resolve(undefined)) })),
    })),
    delete: vi.fn((table: unknown) => {
      deletes.push(keyOf(table));
      timeline.push(`delete:${keyOf(table)}`);
      return { where: vi.fn(() => Promise.resolve(undefined)) };
    }),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => Promise.resolve([{ next: 1 }])),
      })),
    })),
  };
  tx.transaction = (cb: (t: unknown) => unknown) => cb(tx);
  return { tx, deletes, insertOrder };
}

const ingredients = [{ item: '2 cloves garlic, minced' }];

const existingRecipe = {
  id: 'r1',
  slug: 'apple-pie',
  publishedAt: null,
  status: 'draft',
  visibility: 'private',
  authorId: author.id,
};

beforeEach(() => {
  dbMock.transaction.mockReset();
  resolveMock.mockReset();
  refreshMock.mockReset();
  timeline.length = 0;
  resolveMock.mockImplementation((items: string[]) => Promise.resolve(items.map(() => null)));
  refreshMock.mockImplementation(() => {
    timeline.push('refresh');
    return Promise.resolve(undefined);
  });
});

/** Runs `cb` as the transaction body and marks the commit on the timeline. */
function runTransaction(tx: unknown) {
  dbMock.transaction.mockImplementation(async (cb: (t: unknown) => unknown) => {
    const out = await cb(tx);
    timeline.push('commit');
    return out;
  });
}

describe('a recipe save invalidates the cached nutrition inside its transaction', () => {
  it('deletes the cached row on update', async () => {
    const { tx, deletes } = recordingTx(existingRecipe);
    runTransaction(tx);

    await updateRecipe('r1', recipeInput.parse({ title: 'Apple Pie', ingredients }), author);

    expect(deletes).toContain('recipeNutritionCache');
  });

  describe('real create write/nutrition diagnostic boundaries (#1312)', () => {
    const fixture = recipeInput.parse({ title: 'E2E target bounds 1234567890123', ingredients });

    function captured() {
      return diagnosticLines.map((line) => {
        const record = readCreateCiRecord(JSON.parse(line));
        expect(record).toBeDefined();
        return record!;
      });
    }

    function hold<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }

    function observedCreate() {
      return observeCreateRecipe(fixture, async () => ({
        ok: true,
        ...(await createRecipe(fixture, author)),
      }));
    }

    beforeEach(() => {
      for (const [key, value] of Object.entries({
        RECIPE_CREATE_CI_DIAGNOSTICS: '1',
        GITHUB_ACTIONS: 'true',
        CI: 'true',
        GITHUB_JOB: 'e2e',
        E2E_DISPOSABLE_DATABASE: '1',
        E2E_IDENTITY_SELECTOR: '1',
        NEXT_PUBLIC_DEV_AUTH_BYPASS: '1',
        SKIP_ENV_VALIDATION: '1',
        NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      })) {
        vi.stubEnv(key, value);
      }
      vi.stubEnv('VERCEL', undefined);
      vi.stubEnv('VERCEL_ENV', undefined);
      vi.stubGlobal('__heirloomCreateCiV2', undefined);
      diagnosticLines.length = 0;
      diagnosticWrite.mockReset().mockImplementation((_fd: number, line: Buffer | string) => {
        diagnosticLines.push(line.toString());
        return Buffer.byteLength(line);
      });
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    it('does not equate transaction callback return with transaction fulfillment', async () => {
      const { tx } = recordingTx();
      const callbackReturned = hold<void>();
      const commit = hold<{ id: string; slug: string }>();
      dbMock.transaction.mockImplementationOnce(
        async (callback: (value: unknown) => Promise<unknown>) => {
          await callback(tx);
          callbackReturned.resolve();
          return commit.promise;
        },
      );
      const nutritionEntered = hold<void>();
      const nutrition = hold<void>();
      refreshMock.mockImplementationOnce(() => {
        nutritionEntered.resolve();
        return nutrition.promise;
      });
      const pending = observedCreate();
      await callbackReturned.promise;
      expect(
        captured()
          .filter((r) => r.event === 'recipe_create_ci_phase')
          .map((r) => r.phase),
      ).toEqual(['action_entered', 'write_entered']);
      expect(refreshMock).not.toHaveBeenCalled();
      commit.resolve({ id: 'r1', slug: 'apple-pie' });
      await nutritionEntered.promise;
      expect(
        captured()
          .filter((r) => r.event === 'recipe_create_ci_phase')
          .map((r) => r.phase),
      ).toEqual(['action_entered', 'write_entered', 'write_returned', 'nutrition_entered']);
      nutrition.resolve();
      expect(await pending).toEqual({ ok: true, id: 'r1', slug: 'apple-pie' });
      expect(
        captured()
          .filter((r) => r.event === 'recipe_create_ci_phase')
          .map((r) => r.phase),
      ).toEqual([
        'action_entered',
        'write_entered',
        'write_returned',
        'nutrition_entered',
        'nutrition_returned',
        'action_settled',
      ]);
      expect(dbMock.transaction).toHaveBeenCalledOnce();
      expect(refreshMock).toHaveBeenCalledExactlyOnceWith('r1');
      expect(diagnosticLines.join('')).not.toMatch(/E2E target bounds|apple-pie|user_1|garlic/);
    });

    it.each(['transaction', 'nutrition'] as const)(
      'preserves the original %s rejection and its cause without later markers',
      async (boundary) => {
        const secondary = new Error('CANARY_SECONDARY');
        const primary = new Error('CANARY_PRIMARY', { cause: secondary });
        if (boundary === 'transaction') dbMock.transaction.mockRejectedValueOnce(primary);
        else {
          runTransaction(recordingTx().tx);
          refreshMock.mockRejectedValueOnce(primary);
        }
        await expect(observedCreate()).rejects.toBe(primary);
        expect(primary.cause).toBe(secondary);
        expect(captured()).toContainEqual(
          expect.objectContaining({ phase: 'action_settled', outcome: 'threw' }),
        );
        expect(captured()).not.toContainEqual(
          expect.objectContaining({ phase: 'nutrition_returned' }),
        );
        if (boundary === 'transaction') {
          expect(captured()).not.toContainEqual(
            expect.objectContaining({ phase: 'write_returned' }),
          );
          expect(refreshMock).not.toHaveBeenCalled();
        } else {
          expect(captured()).toContainEqual(expect.objectContaining({ phase: 'write_returned' }));
        }
        expect(diagnosticLines.join('')).not.toContain('CANARY');
      },
    );

    it('observes existing slug retries as one write operation', async () => {
      const { tx } = recordingTx();
      dbMock.transaction
        .mockRejectedValueOnce({ code: '23505', constraint: 'recipes_author_slug_uq' })
        .mockImplementationOnce(async (callback: (value: unknown) => Promise<unknown>) =>
          callback(tx),
        );
      expect((await observedCreate()).ok).toBe(true);
      expect(dbMock.transaction).toHaveBeenCalledTimes(2);
      expect(
        captured().filter(
          (r) => r.event === 'recipe_create_ci_phase' && r.phase === 'write_entered',
        ),
      ).toHaveLength(1);
      expect(
        captured().filter(
          (r) => r.event === 'recipe_create_ci_phase' && r.phase === 'write_returned',
        ),
      ).toHaveLength(1);
      expect(refreshMock).toHaveBeenCalledOnce();
    });

    it('leaves direct create/update calls outside the observation scope silent', async () => {
      runTransaction(recordingTx().tx);
      await createRecipe(fixture, author);
      runTransaction(recordingTx(existingRecipe).tx);
      await updateRecipe('r1', fixture, author);
      expect(diagnosticWrite).not.toHaveBeenCalled();
    });
  });

  it('deletes it before the transaction commits, not after', async () => {
    const { tx } = recordingTx(existingRecipe);
    runTransaction(tx);

    await updateRecipe('r1', recipeInput.parse({ title: 'Apple Pie', ingredients }), author);

    expect(timeline.indexOf('delete:recipeNutritionCache')).toBeLessThan(
      timeline.indexOf('commit'),
    );
  });

  it('refreshes only after the commit, never inside it', async () => {
    const { tx } = recordingTx(existingRecipe);
    runTransaction(tx);

    await updateRecipe('r1', recipeInput.parse({ title: 'Apple Pie', ingredients }), author);

    expect(refreshMock).toHaveBeenCalledWith('r1');
    expect(timeline.indexOf('commit')).toBeLessThan(timeline.indexOf('refresh'));
  });

  it('warms a newly created recipe after its commit', async () => {
    // Create needs no invalidation — the id is new, so there is nothing stale to
    // delete — but it does need the refresh, or every first view of a new recipe
    // pays for a full resolve.
    const { tx } = recordingTx();
    runTransaction(tx);

    await createRecipe(recipeInput.parse({ title: 'Apple Pie', ingredients }), author);

    expect(refreshMock).toHaveBeenCalledWith('r1');
    expect(timeline.indexOf('commit')).toBeLessThan(timeline.indexOf('refresh'));
  });
});
