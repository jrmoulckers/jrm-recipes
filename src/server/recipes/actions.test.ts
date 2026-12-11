import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as FsModule from 'node:fs';
import type * as RateLimitModule from '~/server/rate-limit';

/**
 * These tests pin the *revalidation target* of the recipe mutation actions:
 * the slug-based detail route users actually view (see issue #175). The
 * mutations and auth are mocked so we exercise only the action's cache-busting.
 */

const {
  revalidatePathMock,
  updateTagMock,
  requireUserMock,
  createRecipeMock,
  updateRecipeMock,
  forkRecipeMock,
  revertRecipeMock,
  captureServerMock,
  isAnalyticsConfiguredMock,
  dbCountMock,
  getLimitStatusMock,
  configuredMock,
  rateMock,
  namespacesMock,
  diagnosticWrite,
  diagnosticLines,
} = vi.hoisted(() => ({
  revalidatePathMock: vi.fn(),
  updateTagMock: vi.fn(),
  requireUserMock: vi.fn(),
  createRecipeMock: vi.fn(),
  updateRecipeMock: vi.fn(),
  forkRecipeMock: vi.fn(),
  revertRecipeMock: vi.fn(),
  captureServerMock: vi.fn(),
  isAnalyticsConfiguredMock: vi.fn(),
  dbCountMock: vi.fn(),
  getLimitStatusMock: vi.fn(),
  configuredMock: vi.fn(() => true),
  rateMock: vi.fn(() => ({ ok: true })),
  namespacesMock: vi.fn().mockResolvedValue([]),
  diagnosticWrite: vi.fn(),
  diagnosticLines: [] as string[],
}));

vi.mock('node:fs', async (original) => {
  const actual = await original<typeof FsModule>();
  const filesystem = { ...actual, writeSync: diagnosticWrite };
  return { ...filesystem, default: filesystem };
});
vi.mock('~/server/rate-limit', async (original) => ({
  ...(await original<typeof RateLimitModule>()),
  checkRateLimit: rateMock,
}));
vi.mock('next/cache', () => ({
  revalidatePath: revalidatePathMock,
  updateTag: updateTagMock,
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('~/server/auth', () => ({ requireUser: requireUserMock }));
vi.mock('~/server/db', () => ({
  isDbConfigured: configuredMock,
  db: {
    $count: dbCountMock,
    // Path fan-out now discovers co-creator namespaces too (issue #668).
    query: { recipeCreators: { findMany: namespacesMock } },
  },
}));
vi.mock('~/server/db/schema', () => ({
  recipes: { authorId: {} },
  recipeCreators: { recipeId: {}, status: {}, slug: {} },
}));
vi.mock('drizzle-orm', () => ({
  eq: vi.fn(() => ({})),
  and: vi.fn(() => ({})),
  isNull: vi.fn(() => ({})),
}));
vi.mock('~/lib/analytics/config', () => ({
  isAnalyticsConfigured: isAnalyticsConfiguredMock,
}));
vi.mock('~/lib/analytics/server', () => ({ captureServer: captureServerMock }));
vi.mock('~/server/billing/entitlements', () => ({
  getLimitStatus: getLimitStatusMock,
}));
vi.mock('./import', () => ({ importRecipeFromUrl: vi.fn() }));
vi.mock('./mutations', () => ({
  createRecipe: createRecipeMock,
  updateRecipe: updateRecipeMock,
  forkRecipe: forkRecipeMock,
  revertRecipe: revertRecipeMock,
  deleteRecipe: vi.fn(),
}));
vi.mock('./queries', () => ({
  getRecipeVersion: vi.fn(),
  parseSnapshot: vi.fn(),
}));
vi.mock('./loaders', () => ({ getRecipeForViewer: vi.fn() }));

import {
  createRecipeAction,
  deleteRecipeAction,
  forkRecipeAction,
  revertRecipeAction,
  updateRecipeAction,
} from './actions';
import { recipeInput } from './validation';
import { PUBLIC_RECIPES_TAG } from './cache';
import { assessCreateCiEvidence, readCreateCiRecord } from './create-ci-diagnostics';
import { DomainError } from '~/server/errors';

const input = recipeInput.parse({ title: 'Apple Pie' });

beforeEach(() => {
  vi.clearAllMocks();
  requireUserMock.mockResolvedValue({ id: 'user_1' });
  // Default: analytics off, so the activation count query is skipped and the
  // existing revalidation/funnel tests exercise the fast path unchanged.
  isAnalyticsConfiguredMock.mockReturnValue(false);
  dbCountMock.mockResolvedValue(1);
  // Default: under the recipe cap, so creates flow through unblocked. The
  // soft-limit tests below override this per case.
  getLimitStatusMock.mockResolvedValue({
    limit: 50,
    used: 1,
    remaining: 49,
    ratio: 0.02,
    state: 'ok',
  });
});

describe('updateRecipeAction revalidation', () => {
  it('revalidates the slug-based detail path, not the id one', async () => {
    updateRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });

    const res = await updateRecipeAction('rec_1', input);

    expect(res).toEqual({ ok: true, id: 'rec_1', slug: 'apple-pie' });
    expect(revalidatePathMock).toHaveBeenCalledWith('/recipes/apple-pie');
    expect(revalidatePathMock).not.toHaveBeenCalledWith('/recipes/rec_1');
  });

  it('falls back to the id when the recipe has no slug', async () => {
    updateRecipeMock.mockResolvedValue({ id: 'rec_1', slug: null });

    await updateRecipeAction('rec_1', input);

    expect(revalidatePathMock).toHaveBeenCalledWith('/recipes/rec_1');
  });
});

describe('revertRecipeAction revalidation', () => {
  it('revalidates the slug-based detail path of the reverted recipe', async () => {
    revertRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });

    const res = await revertRecipeAction('rec_1', 2);

    expect(res).toEqual({ ok: true, id: 'rec_1', slug: 'apple-pie' });
    expect(revalidatePathMock).toHaveBeenCalledWith('/recipes/apple-pie');
    expect(revalidatePathMock).not.toHaveBeenCalledWith('/recipes/rec_1');
  });
});

describe('forkRecipeAction revalidation', () => {
  it("revalidates the source recipe's slug-based path (its lineage changed)", async () => {
    forkRecipeMock.mockResolvedValue({
      id: 'fork_1',
      slug: 'apple-pie-adaptation',
      source: { id: 'rec_1', slug: 'apple-pie' },
    });

    // Adapt buttons pass the source *id*. The action must still bust the slug.
    const res = await forkRecipeAction('rec_1');

    expect(res).toEqual({
      ok: true,
      id: 'fork_1',
      slug: 'apple-pie-adaptation',
    });
    expect(revalidatePathMock).toHaveBeenCalledWith('/recipes/apple-pie');
    expect(revalidatePathMock).not.toHaveBeenCalledWith('/recipes/rec_1');
  });
});

describe('createRecipeAction revalidation', () => {
  it("revalidates the new recipe's slug-based detail path", async () => {
    createRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });

    const res = await createRecipeAction(input);

    expect(res).toEqual({ ok: true, id: 'rec_1', slug: 'apple-pie' });
    expect(revalidatePathMock).toHaveBeenCalledWith('/recipes/apple-pie');
  });
});

// #318. The free plan caps saved recipes. Creating is refused (with an upgrade
// flag) only once at/over the cap. Edits and under-cap creates are untouched.
describe('createRecipeAction soft limit (#318)', () => {
  it('allows the create when under the recipe cap', async () => {
    getLimitStatusMock.mockResolvedValue({
      limit: 50,
      used: 10,
      remaining: 40,
      ratio: 0.2,
      state: 'ok',
    });
    createRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });

    const res = await createRecipeAction(input);

    expect(res).toEqual({ ok: true, id: 'rec_1', slug: 'apple-pie' });
    expect(getLimitStatusMock).toHaveBeenCalledWith({ id: 'user_1' }, 'maxRecipes', 'recipes');
    expect(createRecipeMock).toHaveBeenCalledTimes(1);
  });

  it('blocks the create at the cap and flags an upgrade without writing', async () => {
    getLimitStatusMock.mockResolvedValue({
      limit: 50,
      used: 50,
      remaining: 0,
      ratio: 1,
      state: 'blocked',
    });

    const res = await createRecipeAction(input);

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.upgrade).toBe(true);
    expect(createRecipeMock).not.toHaveBeenCalled();
  });

  it('never soft-limits an update, even at the cap', async () => {
    getLimitStatusMock.mockResolvedValue({
      limit: 50,
      used: 50,
      remaining: 0,
      ratio: 1,
      state: 'blocked',
    });
    updateRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });

    const res = await updateRecipeAction('rec_1', input);

    expect(res).toEqual({ ok: true, id: 'rec_1', slug: 'apple-pie' });
    expect(updateRecipeMock).toHaveBeenCalledTimes(1);
  });
});

// #215. Recipe writes must bust the cached public discover feed by tag so a
// create / edit / fork / revert / delete can't outlive the change.
describe('public recipe cache invalidation (#215)', () => {
  it('createRecipeAction revalidates the public recipes tag', async () => {
    createRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });
    await createRecipeAction(input);
    expect(updateTagMock).toHaveBeenCalledWith(PUBLIC_RECIPES_TAG);
  });

  it('updateRecipeAction revalidates the public recipes tag', async () => {
    updateRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });
    await updateRecipeAction('rec_1', input);
    expect(updateTagMock).toHaveBeenCalledWith(PUBLIC_RECIPES_TAG);
  });

  it('forkRecipeAction revalidates the public recipes tag', async () => {
    forkRecipeMock.mockResolvedValue({
      id: 'fork_1',
      slug: 'apple-pie-adaptation',
      source: { id: 'rec_1', slug: 'apple-pie' },
    });
    await forkRecipeAction('rec_1');
    expect(updateTagMock).toHaveBeenCalledWith(PUBLIC_RECIPES_TAG);
  });

  it('revertRecipeAction revalidates the public recipes tag', async () => {
    revertRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });
    await revertRecipeAction('rec_1', 2);
    expect(updateTagMock).toHaveBeenCalledWith(PUBLIC_RECIPES_TAG);
  });

  it('deleteRecipeAction revalidates the public recipes tag', async () => {
    await deleteRecipeAction('rec_1');
    expect(updateTagMock).toHaveBeenCalledWith(PUBLIC_RECIPES_TAG);
  });
});

describe('recipe funnel analytics (#310)', () => {
  it('tracks recipe_created with a non-PII event shape on success', async () => {
    createRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });

    await createRecipeAction(
      recipeInput.parse({
        title: 'Apple Pie',
        coverImageUrl: 'https://example.com/pie.jpg',
        visibility: 'public',
        ingredients: [{ item: 'apples' }, { item: 'sugar' }],
        steps: [{ instruction: 'bake' }],
      }),
    );

    expect(captureServerMock).toHaveBeenCalledWith('user_1', 'recipe_created', {
      recipeId: 'rec_1',
      ingredientCount: 2,
      stepCount: 1,
      hasPhoto: true,
      visibility: 'public',
      source: 'manual',
    });
  });

  it('does not track when validation fails (success paths only)', async () => {
    const res = await createRecipeAction({ title: '' } as never);

    expect(res.ok).toBe(false);
    expect(captureServerMock).not.toHaveBeenCalled();
    expect(createRecipeMock).not.toHaveBeenCalled();
  });

  it('tracks recipe_updated on success', async () => {
    updateRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });

    await updateRecipeAction('rec_1', input);

    expect(captureServerMock).toHaveBeenCalledWith(
      'user_1',
      'recipe_updated',
      expect.objectContaining({ recipeId: 'rec_1', visibility: 'private' }),
    );
  });

  it('tracks recipe_forked with the source id on success', async () => {
    forkRecipeMock.mockResolvedValue({
      id: 'fork_1',
      slug: 'apple-pie-adaptation',
      source: { id: 'rec_1', slug: 'apple-pie' },
    });

    await forkRecipeAction('rec_1');

    expect(captureServerMock).toHaveBeenCalledWith('user_1', 'recipe_forked', {
      recipeId: 'fork_1',
      sourceId: 'rec_1',
    });
  });

  it('tracks recipe_reverted on success', async () => {
    revertRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });

    await revertRecipeAction('rec_1', 3);

    expect(captureServerMock).toHaveBeenCalledWith('user_1', 'recipe_reverted', {
      recipeId: 'rec_1',
      versionNumber: 3,
    });
  });
});

describe('activation funnel: first_recipe_created (#328)', () => {
  it("emits first_recipe_created when the author's count first reaches 1", async () => {
    isAnalyticsConfiguredMock.mockReturnValue(true);
    dbCountMock.mockResolvedValue(1);
    createRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });

    await createRecipeAction(input);

    expect(captureServerMock).toHaveBeenCalledWith('user_1', 'first_recipe_created', {
      recipeId: 'rec_1',
    });
  });

  describe('real createRecipeAction diagnostic wiring (#1312)', () => {
    const fixture = recipeInput.parse({ title: 'E2E target bounds 1234567890123' });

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
      configuredMock.mockReturnValue(true);
      rateMock.mockReturnValue({ ok: true });
      namespacesMock.mockReset().mockResolvedValue([]);
      revalidatePathMock.mockReset();
      updateTagMock.mockReset();
      createRecipeMock.mockReset().mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    it('wires the exported createRecipeAction to its exact action-owned phases', async () => {
      const result = await createRecipeAction(fixture);
      expect(result).toEqual({ ok: true, id: 'rec_1', slug: 'apple-pie', cook: undefined });
      expect(createRecipeMock).toHaveBeenCalledExactlyOnceWith(fixture, { id: 'user_1' });
      const phases = captured().filter((r) => r.event === 'recipe_create_ci_phase');
      expect(phases.map((r) => r.phase)).toEqual([
        'action_entered',
        'handler_entered',
        'limit_entered',
        'limit_returned',
        'revalidation_entered',
        'revalidation_returned',
        'handler_ok_ready',
        'action_settled',
      ]);
      expect(
        phases.every(
          (r) => r.attribution === 'fixture_candidate' && r.fixture_nonce === 1234567890123,
        ),
      ).toBe(true);
      expect(phases.at(-1)).toMatchObject({ outcome: 'ok' });
      expect(diagnosticLines.join('')).not.toMatch(/E2E target bounds|rec_1|apple-pie|user_1/);
    });

    it('keeps identity and creator-namespace awaits pending', async () => {
      const identity = hold<{ id: string }>();
      requireUserMock.mockReturnValueOnce(identity.promise);
      const pending = createRecipeAction(fixture);
      expect(
        captured()
          .filter((r) => r.event === 'recipe_create_ci_phase')
          .map((r) => r.phase),
      ).toEqual(['action_entered']);
      expect(createRecipeMock).not.toHaveBeenCalled();
      const namespace = hold<[]>();
      const namespaceEntered = hold<void>();
      namespacesMock.mockImplementationOnce(() => {
        namespaceEntered.resolve();
        return namespace.promise;
      });
      identity.resolve({ id: 'user_1' });
      await namespaceEntered.promise;
      expect(captured()).toContainEqual(expect.objectContaining({ phase: 'revalidation_entered' }));
      expect(captured()).not.toContainEqual(
        expect.objectContaining({ phase: 'revalidation_returned' }),
      );
      expect(captured()).not.toContainEqual(expect.objectContaining({ phase: 'action_settled' }));
      namespace.resolve([]);
      expect((await pending).ok).toBe(true);
      expect(captured()).toContainEqual(
        expect.objectContaining({ phase: 'action_settled', outcome: 'ok' }),
      );
    });

    it('keeps entitlement work pending without invoking the mutation', async () => {
      const limit = hold<{ state: string }>();
      const entered = hold<void>();
      getLimitStatusMock.mockImplementationOnce(() => {
        entered.resolve();
        return limit.promise;
      });
      const pending = createRecipeAction(fixture);
      await entered.promise;
      expect(captured()).toContainEqual(expect.objectContaining({ phase: 'limit_entered' }));
      expect(captured()).not.toContainEqual(expect.objectContaining({ phase: 'limit_returned' }));
      expect(createRecipeMock).not.toHaveBeenCalled();
      limit.resolve({ state: 'ok' });
      expect((await pending).ok).toBe(true);
    });

    it.each(['database', 'validation', 'rate', 'limit', 'forbidden'] as const)(
      'preserves the %s refusal and does not invent later phases',
      async (cause) => {
        if (cause === 'database') configuredMock.mockReturnValueOnce(false);
        if (cause === 'rate') rateMock.mockReturnValueOnce({ ok: false });
        if (cause === 'limit') {
          getLimitStatusMock.mockResolvedValueOnce({ state: 'blocked', limit: 50 });
        }
        if (cause === 'forbidden') {
          createRecipeMock.mockRejectedValueOnce(new DomainError('FORBIDDEN'));
        }
        const result = await createRecipeAction(
          cause === 'validation' ? ({ title: '' } as never) : fixture,
        );
        expect(result.ok).toBe(false);
        expect(captured()).toContainEqual(
          expect.objectContaining({ phase: 'action_settled', outcome: 'refused' }),
        );
        expect(captured()).not.toContainEqual(
          expect.objectContaining({ phase: 'handler_ok_ready' }),
        );
        if (cause !== 'forbidden') expect(createRecipeMock).not.toHaveBeenCalled();
        if (cause === 'forbidden') {
          expect(result).toMatchObject({
            fieldErrors: { groupId: ['You can only share a recipe with a group you belong to.'] },
          });
        }
      },
    );

    it.each(['identity', 'limit', 'mutation', 'revalidation'] as const)(
      'preserves the exact %s primary/secondary error despite a broken diagnostic sink',
      async (boundary) => {
        const secondary = new Error('CANARY_SECONDARY');
        const primary = new Error('CANARY_PRIMARY', { cause: secondary });
        if (boundary === 'identity') requireUserMock.mockRejectedValueOnce(primary);
        if (boundary === 'limit') getLimitStatusMock.mockRejectedValueOnce(primary);
        if (boundary === 'mutation') createRecipeMock.mockRejectedValueOnce(primary);
        if (boundary === 'revalidation') namespacesMock.mockRejectedValueOnce(primary);
        diagnosticWrite.mockImplementation(() => {
          throw new Error('CANARY_SINK');
        });
        await expect(createRecipeAction(fixture)).rejects.toBe(primary);
        expect(primary.cause).toBe(secondary);
        expect(requireUserMock).toHaveBeenCalledOnce();
        expect(createRecipeMock.mock.calls.length).toBe(
          boundary === 'mutation' || boundary === 'revalidation' ? 1 : 0,
        );
      },
    );

    it('keeps T/U/V action scopes separate when V capture is wholly missing', async () => {
      const waits = [
        hold<{ id: string; slug: string }>(),
        hold<{ id: string; slug: string }>(),
        hold<{ id: string; slug: string }>(),
      ];
      for (const wait of waits) createRecipeMock.mockImplementationOnce(() => wait.promise);
      diagnosticWrite.mockImplementation((_fd: number, line: Buffer | string) => {
        const record = JSON.parse(line.toString());
        if (record.invocation !== 3) diagnosticLines.push(line.toString());
        return Buffer.byteLength(line);
      });
      const pending = [1234567890123, 1234567890124, 1234567890125].map((key) =>
        createRecipeAction({ ...fixture, title: `E2E target bounds ${key}` }),
      );
      waits[1]!.resolve({ id: 'u', slug: 'u' });
      await pending[1];
      waits[2]!.resolve({ id: 'v', slug: 'v' });
      await pending[2];
      const before = assessCreateCiEvidence(captured(), 1234567890123);
      expect(before.state).toBe('fixture_candidate');
      if (before.state === 'fixture_candidate') {
        expect(before.records).not.toContainEqual(
          expect.objectContaining({ phase: 'revalidation_returned' }),
        );
      }
      waits[0]!.resolve({ id: 't', slug: 't' });
      await pending[0];
      const target = assessCreateCiEvidence(captured(), 1234567890123);
      expect(target.state).toBe('fixture_candidate');
      if (target.state === 'fixture_candidate') {
        expect(target.records).toContainEqual(
          expect.objectContaining({ phase: 'revalidation_returned', invocation: 1 }),
        );
      }
      expect(assessCreateCiEvidence(captured(), 1234567890125)).toEqual({
        state: 'unknown',
        reason: 'missing',
      });
    });
  });

  it('does not emit first_recipe_created on later recipes (no double count)', async () => {
    isAnalyticsConfiguredMock.mockReturnValue(true);
    dbCountMock.mockResolvedValue(4);
    createRecipeMock.mockResolvedValue({ id: 'rec_9', slug: 'ninth' });

    await createRecipeAction(input);

    expect(captureServerMock).not.toHaveBeenCalledWith(
      'user_1',
      'first_recipe_created',
      expect.anything(),
    );
  });

  it('skips the activation count query entirely when analytics is off', async () => {
    isAnalyticsConfiguredMock.mockReturnValue(false);
    createRecipeMock.mockResolvedValue({ id: 'rec_1', slug: 'apple-pie' });

    await createRecipeAction(input);

    expect(dbCountMock).not.toHaveBeenCalled();
    expect(captureServerMock).not.toHaveBeenCalledWith(
      'user_1',
      'first_recipe_created',
      expect.anything(),
    );
  });
});
