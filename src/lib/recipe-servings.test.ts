import { describe, expect, it } from 'vitest';

import { recipeServings, recipeServingsDraft } from './recipe-servings';

describe('recipe servings draft (#1224)', () => {
  it.each(['', ' ', '\t\n'])('distinguishes optional blank %j from invalid text', (raw) => {
    expect(recipeServingsDraft.parse(raw)).toBeUndefined();
  });

  it.each([
    ['1', 1],
    ['1000', 1000],
    [' 4 ', 4],
    ['4.0', 4],
    ['+4', 4],
    ['04', 4],
    ['4e0', 4],
    ['1e3', 1000],
    ['0x10', 16],
  ])('preserves accepted numeric spelling %j', (raw, expected) => {
    expect(recipeServingsDraft.parse(raw)).toBe(expected);
    expect(recipeServings.parse(expected)).toBe(expected);
  });

  it.each(['0', '-1', '1.5', '1001', 'nope', '4people', 'NaN', 'Infinity', '-Infinity', '1e309'])(
    'rejects nonblank %j instead of erasing, rounding, or clamping it',
    (raw) => {
      expect(recipeServingsDraft.safeParse(raw).success).toBe(false);
    },
  );

  it.each([0, -1, 1.5, 1001, Number.NaN, Number.POSITIVE_INFINITY])(
    'keeps the numeric contract invalid for %j',
    (value) => {
      expect(recipeServings.safeParse(value).success).toBe(false);
    },
  );
});
