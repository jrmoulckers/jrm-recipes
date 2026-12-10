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

import { dietaryIngredientFingerprint } from '~/lib/dietary-fingerprint';
import { dietaryRulesetVersion } from '~/lib/dietary-rules';
import { listPublicRecipes } from '~/server/recipes/queries';
import { loadDietaryAssessmentReadBatch } from './assessments';
import { attachCardDietaryData } from './presentation';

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
