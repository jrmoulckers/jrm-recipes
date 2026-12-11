import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { parseRecipeServingsDraft } from '~/lib/recipe-servings';
import { fromZodError } from '~/server/action-result';
import { recipeInput, recipeWriteInput } from './validation';

describe.each([
  ['recipe snapshots', recipeInput],
  ['create/update writes', recipeWriteInput],
] as const)('servings contract for %s (#1224)', (_name, schema) => {
  it.each([
    { raw: undefined, expected: undefined },
    { raw: '', expected: undefined },
    { raw: 1, expected: 1 },
    { raw: 1000, expected: 1000 },
    { raw: '1', expected: 1 },
    { raw: '1000', expected: 1000 },
    { raw: ' 4 ', expected: 4 },
    { raw: '4.0', expected: 4 },
    { raw: '+4', expected: 4 },
    { raw: '04', expected: 4 },
    { raw: '4e0', expected: 4 },
    { raw: '1e3', expected: 1000 },
    { raw: '0x10', expected: 16 },
  ])('preserves coercion of $raw to $expected', ({ raw, expected }) => {
    expect(schema.parse({ title: 'Pie', servings: raw }).servings).toBe(expected);
    expect(parseRecipeServingsDraft(raw === undefined ? '' : String(raw))).toEqual({
      success: true,
      data: expected,
    });
  });

  it.each([0, -1, 0.5, 1.5, 1000.5, 1001, '0', '-1', '0.5', '1.5', '1000.5', '1001'])(
    'rejects finite out-of-contract %j at the servings path',
    (servings) => {
      const result = schema.safeParse({ title: 'Pie', servings });
      expect(result.success).toBe(false);
      expect(parseRecipeServingsDraft(String(servings))).toEqual({ success: false });
      if (!result.success) {
        expect(result.error.flatten().fieldErrors.servings).toBeDefined();
        const previous = z
          .object({ servings: z.number().int().min(1).max(1000).optional() })
          .safeParse({ servings: Number(servings) });
        expect(previous.success).toBe(false);
        if (!previous.success) {
          expect(fromZodError(result.error)).toEqual(fromZodError(previous.error));
        }
      }
    },
  );

  it.each(['nope', 'NaN', 'Infinity', '1e309', Number.NaN, Number.POSITIVE_INFINITY])(
    'leaves existing server nonfinite coercion unchanged for %j',
    (servings) => {
      expect(schema.parse({ title: 'Pie', servings }).servings).toBeUndefined();
      expect(parseRecipeServingsDraft(String(servings))).toEqual({ success: false });
    },
  );
});
