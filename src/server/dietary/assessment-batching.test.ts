import { type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({
  unstable_cache: <A extends unknown[], R>(fn: (...args: A) => R) => fn,
}));

const { dbMock, ingredientWhere } = vi.hoisted(() => {
  const ingredientWhere = vi.fn().mockResolvedValue([]);
  return {
    ingredientWhere,
    dbMock: {
      query: {
        recipes: { findMany: vi.fn() },
        recipeCreators: { findMany: vi.fn() },
        groupMembers: { findMany: vi.fn() },
        memberDietaryProfiles: { findMany: vi.fn() },
        customDietaryRestrictions: { findMany: vi.fn() },
        dietaryAssessments: { findMany: vi.fn() },
      },
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          leftJoin: vi.fn(() => ({ where: ingredientWhere })),
        })),
      })),
    },
  };
});

vi.mock('~/server/db', () => ({ db: dbMock, isDbConfigured: () => true }));

import {
  customRestrictionTermsFingerprint,
  dietaryIngredientFingerprint,
} from '~/lib/dietary-fingerprint';
import { dietaryRulesetVersion } from '~/lib/dietary-rules';
import { listPublicRecipes } from '~/server/recipes/queries';
import {
  listDietaryAssessmentsForViewer,
  listPublicDietaryAssessments,
  loadDietaryAssessmentReadBatch,
} from './assessments';
import {
  attachCardDietaryData,
  listAuthorizedRecipeDietaryAssessmentViews,
  listRecipeDietaryAssessmentViews,
} from './presentation';

const recipeIds = Array.from({ length: 120 }, (_, index) => `recipe_${index}`);

beforeEach(() => {
  vi.clearAllMocks();
  ingredientWhere.mockResolvedValue([]);
  dbMock.query.recipes.findMany.mockResolvedValue(
    recipeIds.map((id) => ({
      id,
      authorId: 'viewer_1',
      visibility: 'private',
      groupId: null,
    })),
  );
  dbMock.query.recipeCreators.findMany.mockResolvedValue([]);
  dbMock.query.groupMembers.findMany.mockResolvedValue([]);
  dbMock.query.memberDietaryProfiles.findMany.mockResolvedValue([{ id: 'profile_1' }]);
  dbMock.query.customDietaryRestrictions.findMany.mockResolvedValue([]);
  dbMock.query.dietaryAssessments.findMany.mockResolvedValue([]);
});

describe('loadDietaryAssessmentReadBatch', () => {
  it.each([null, 'viewer_1'])(
    'omits a recipe disappearing after public-list selection without losing survivors for actor %s',
    async (actorId) => {
      const survivor = {
        id: 'survivor',
        title: 'Milk soup',
        authorId: 'author_1',
        visibility: 'public',
        groupId: null,
        dietaryFlags: [],
      };
      const emptyRecipe = { ...survivor, id: 'empty_recipe', title: 'Empty draft' };
      const vanished = { ...survivor, id: 'vanished', dietaryFlags: ['dairy-free'] };
      const ingredient = {
        ingredientId: 'milk_1',
        item: 'milk',
        amount: null,
        amountMax: null,
        unit: null,
        prep: null,
        linkedFood: null,
      };
      dbMock.query.recipes.findMany
        .mockResolvedValueOnce([survivor, vanished, emptyRecipe])
        .mockResolvedValue([survivor, emptyRecipe]);
      ingredientWhere.mockResolvedValue([{ ...ingredient, recipeId: survivor.id }]);
      dbMock.query.dietaryAssessments.findMany.mockResolvedValue([
        {
          recipeId: survivor.id,
          scope: 'canonical',
          profileId: null,
          ruleId: 'allergen:dairy',
          source: 'deterministic',
          verdict: 'conflicts',
          confidence: 'high',
          ingredientFingerprint: dietaryIngredientFingerprint([ingredient]),
          rulesetVersion: dietaryRulesetVersion(),
          evidence: [{ ingredientId: ingredient.ingredientId, finding: 'present' }],
        },
      ]);

      const selected = await listPublicRecipes();
      expect(selected.items.map((row) => row.id)).toEqual([
        survivor.id,
        vanished.id,
        emptyRecipe.id,
      ]);
      const cards = await attachCardDietaryData(selected.items, actorId);

      expect(cards.map((row) => row.id)).toEqual([survivor.id, emptyRecipe.id]);
      expect(cards[0]).toMatchObject({
        title: survivor.title,
        dietary: {
          ingredients: actorId ? [{ id: ingredient.ingredientId, name: 'milk' }] : [],
          assessments: [
            {
              ruleId: 'allergen:dairy',
              verdict: 'conflicts',
              recognizedIngredients: 1,
              totalIngredients: 1,
              attentionIngredients: actorId
                ? [{ ingredientId: ingredient.ingredientId, name: 'milk', kind: 'conflict' }]
                : [],
            },
          ],
        },
      });
      expect(cards[1]).toMatchObject({
        title: emptyRecipe.title,
        dietary: { ingredients: [], assessments: [] },
      });
      expect(dbMock.query.recipes.findMany).toHaveBeenCalledTimes(3);
      expect(dbMock.query.dietaryAssessments.findMany).toHaveBeenCalledTimes(1);
      expect(dbMock.select).toHaveBeenCalledTimes(1);
    },
  );

  it('omits an entirely vanished card list but keeps single-resource reads strict', async () => {
    dbMock.query.recipes.findMany.mockResolvedValue([]);

    await expect(attachCardDietaryData([{ id: 'vanished' }])).resolves.toEqual([]);
    await expect(
      loadDietaryAssessmentReadBatch(['vanished'], null),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(listPublicDietaryAssessments('vanished')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(
      listDietaryAssessmentsForViewer('vanished', 'viewer_1'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      listRecipeDietaryAssessmentViews('vanished', 'viewer_1'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      listAuthorizedRecipeDietaryAssessmentViews('vanished', 'live_token'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(dbMock.select).not.toHaveBeenCalled();
    expect(dbMock.query.dietaryAssessments.findMany).not.toHaveBeenCalled();
  });

  it('reports missing identities separately from existing recipes without ingredients', async () => {
    dbMock.query.recipes.findMany.mockResolvedValue([
      { id: 'empty_recipe', authorId: 'author_1', visibility: 'public', groupId: null },
    ]);

    const batch = await loadDietaryAssessmentReadBatch(
      ['vanished', 'empty_recipe', 'vanished'],
      null,
      {},
      'omit',
    );

    expect([...batch.missingRecipeIds]).toEqual(['vanished']);
    expect([...batch.ingredientsByRecipeId]).toEqual([['empty_recipe', []]]);
    expect([...batch.assessmentsByRecipeId]).toEqual([['empty_recipe', []]]);
    const { params } = new PgDialect().sqlToQuery(ingredientWhere.mock.calls[0]?.[0] as SQL);
    expect(params).toEqual(['empty_recipe']);
  });

  it.each([
    { actorId: null, visibility: 'private' },
    { actorId: 'viewer_1', visibility: 'private' },
    { actorId: 'viewer_1', visibility: 'group' },
    { actorId: null, visibility: 'unlisted' },
    { actorId: 'viewer_1', visibility: 'unlisted' },
  ])(
    'still rejects an existing $visibility card for actor $actorId beside a vanished card',
    async ({ actorId, visibility }) => {
      dbMock.query.recipes.findMany.mockResolvedValue([
        {
          id: 'restricted',
          authorId: 'someone_else',
          visibility,
          groupId: 'unrelated_group',
          shareToken: 'rotated_token',
          shareLinkEnabled: true,
        },
      ]);

      await expect(
        attachCardDietaryData([{ id: 'vanished' }, { id: 'restricted' }], actorId, {
          shareToken: 'stale_token',
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });

      expect(dbMock.select).not.toHaveBeenCalled();
      expect(dbMock.query.memberDietaryProfiles.findMany).not.toHaveBeenCalled();
      expect(dbMock.query.dietaryAssessments.findMany).not.toHaveBeenCalled();
    },
  );

  it.each(['access', 'declarations', 'ingredients', 'assessments'] as const)(
    'propagates the original %s database failure instead of omitting cards',
    async (stage) => {
      const failure = new Error(`synthetic ${stage} database failure`);
      dbMock.query.recipes.findMany.mockResolvedValue([
        { id: 'survivor', authorId: 'author_1', visibility: 'public', groupId: null },
      ]);
      if (stage === 'access') {
        dbMock.query.recipes.findMany.mockRejectedValueOnce(failure);
      } else if (stage === 'declarations') {
        dbMock.query.recipes.findMany
          .mockResolvedValueOnce([
            { id: 'survivor', authorId: 'author_1', visibility: 'public', groupId: null },
          ])
          .mockRejectedValueOnce(failure);
      } else if (stage === 'ingredients') {
        ingredientWhere.mockRejectedValueOnce(failure);
      } else {
        dbMock.query.dietaryAssessments.findMany.mockRejectedValueOnce(failure);
      }

      await expect(attachCardDietaryData([{ id: 'survivor' }])).rejects.toBe(failure);
    },
  );

  it('keeps owner-scoped profile queries and freshness filtering for surviving cards', async () => {
    dbMock.query.recipes.findMany.mockResolvedValue([
      { id: 'survivor', authorId: 'viewer_1', visibility: 'private', groupId: null },
    ]);
    const terms = [{ term: 'milk', source: 'exact' as const, approved: true }];
    dbMock.query.customDietaryRestrictions.findMany.mockResolvedValue([
      { id: 'restriction_1', terms },
    ]);
    const fresh = {
      recipeId: 'survivor',
      scope: 'profile',
      ownerUserId: 'viewer_1',
      profileId: 'profile_1',
      ruleId: 'allergen:dairy',
      customRestrictionId: null,
      source: 'on-device',
      verdict: 'unknown',
      confidence: 'needs-review',
      ingredientFingerprint: dietaryIngredientFingerprint([]),
      rulesetVersion: dietaryRulesetVersion(),
      restrictionTermsVersion: null,
      evidence: [],
    };
    const customFresh = {
      ...fresh,
      ruleId: null,
      customRestrictionId: 'restriction_1',
      restrictionTermsVersion: customRestrictionTermsFingerprint(terms),
    };
    dbMock.query.dietaryAssessments.findMany.mockResolvedValue([
      fresh,
      customFresh,
      { ...fresh, ingredientFingerprint: 'stale-ingredients' },
      { ...fresh, rulesetVersion: 'stale-rules' },
      { ...customFresh, restrictionTermsVersion: 'stale-terms' },
    ]);

    const batch = await loadDietaryAssessmentReadBatch(['survivor'], 'viewer_1');

    expect(batch.assessmentsByRecipeId.get('survivor')).toEqual([fresh, customFresh]);
    const dialect = new PgDialect({ casing: 'snake_case' });
    const profileQuery = dbMock.query.memberDietaryProfiles.findMany.mock.calls[0]?.[0] as {
      where: SQL;
    };
    expect(dialect.sqlToQuery(profileQuery.where).params).toEqual(['viewer_1']);
    const restrictionQuery = dbMock.query.customDietaryRestrictions.findMany.mock.calls[0]?.[0] as {
      where: SQL;
    };
    expect(dialect.sqlToQuery(restrictionQuery.where).params).toEqual(['profile_1']);
    const assessmentQuery = dbMock.query.dietaryAssessments.findMany.mock.calls[0]?.[0] as {
      where: SQL;
    };
    const { sql, params } = dialect.sqlToQuery(assessmentQuery.where);
    expect(params).toEqual([
      'survivor',
      'canonical',
      'personal',
      'viewer_1',
      'profile',
      'profile_1',
    ]);
    expect(sql).toContain('"owner_user_id"');
    expect(sql).toContain('"profile_id"');
    expect(sql).toContain('"invalidated_at" is null');
  });

  it('loads a signed-in 120-card result set with a fixed seven queries', async () => {
    const batch = await loadDietaryAssessmentReadBatch(recipeIds, 'viewer_1');

    expect(batch.ingredientsByRecipeId.size).toBe(120);
    expect(batch.assessmentsByRecipeId.size).toBe(120);
    expect(dbMock.query.recipes.findMany).toHaveBeenCalledTimes(1);
    expect(dbMock.query.recipeCreators.findMany).toHaveBeenCalledTimes(1);
    expect(dbMock.query.groupMembers.findMany).toHaveBeenCalledTimes(1);
    expect(dbMock.query.memberDietaryProfiles.findMany).toHaveBeenCalledTimes(1);
    expect(dbMock.query.customDietaryRestrictions.findMany).toHaveBeenCalledTimes(1);
    expect(dbMock.query.dietaryAssessments.findMany).toHaveBeenCalledTimes(1);
    expect(dbMock.select).toHaveBeenCalledTimes(1);
  });

  it('uses only access, ingredient, and assessment queries for public cards', async () => {
    dbMock.query.recipes.findMany.mockResolvedValue(
      recipeIds.map((id) => ({
        id,
        authorId: 'author_1',
        visibility: 'public',
        groupId: null,
      })),
    );

    await loadDietaryAssessmentReadBatch(recipeIds, null);

    expect(dbMock.query.recipes.findMany).toHaveBeenCalledTimes(1);
    expect(dbMock.query.dietaryAssessments.findMany).toHaveBeenCalledTimes(1);
    expect(dbMock.select).toHaveBeenCalledTimes(1);
    expect(dbMock.query.recipeCreators.findMany).not.toHaveBeenCalled();
    expect(dbMock.query.groupMembers.findMany).not.toHaveBeenCalled();
    expect(dbMock.query.memberDietaryProfiles.findMany).not.toHaveBeenCalled();
    expect(dbMock.query.customDietaryRestrictions.findMany).not.toHaveBeenCalled();
  });

  it('loads canonical dietary data for an anonymous unlisted share-link reader', async () => {
    dbMock.query.recipes.findMany.mockResolvedValue([
      {
        id: 'shared_recipe',
        authorId: 'author_1',
        visibility: 'unlisted',
        groupId: null,
        shareToken: 'live_token',
        shareLinkEnabled: true,
      },
    ]);

    const batch = await loadDietaryAssessmentReadBatch(['shared_recipe'], null, {
      shareToken: 'live_token',
    });

    expect(batch.ingredientsByRecipeId.has('shared_recipe')).toBe(true);
    expect(dbMock.query.dietaryAssessments.findMany).toHaveBeenCalledTimes(1);
    expect(dbMock.query.memberDietaryProfiles.findMany).not.toHaveBeenCalled();
  });

  it('does not widen unlisted access for a stale share token', async () => {
    dbMock.query.recipes.findMany.mockResolvedValue([
      {
        id: 'shared_recipe',
        authorId: 'author_1',
        visibility: 'unlisted',
        groupId: null,
        shareToken: 'rotated_token',
        shareLinkEnabled: true,
      },
    ]);

    await expect(
      loadDietaryAssessmentReadBatch(['shared_recipe'], null, {
        shareToken: 'stale_token',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(dbMock.query.dietaryAssessments.findMany).not.toHaveBeenCalled();
  });

  it('fails before loading dietary data when any requested recipe is unauthorized', async () => {
    dbMock.query.recipes.findMany.mockResolvedValue([
      {
        id: 'private_recipe',
        authorId: 'someone_else',
        visibility: 'private',
        groupId: null,
      },
    ]);

    await expect(
      loadDietaryAssessmentReadBatch(['private_recipe'], 'viewer_1'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(dbMock.select).not.toHaveBeenCalled();
    expect(dbMock.query.memberDietaryProfiles.findMany).not.toHaveBeenCalled();
    expect(dbMock.query.customDietaryRestrictions.findMany).not.toHaveBeenCalled();
    expect(dbMock.query.dietaryAssessments.findMany).not.toHaveBeenCalled();
  });
});
