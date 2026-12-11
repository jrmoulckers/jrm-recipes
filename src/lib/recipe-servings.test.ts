import { describe, expect, it } from 'vitest';

import { isRecipeServings, parseRecipeServingsDraft } from './recipe-servings';

describe('recipe servings draft (#1224)', () => {
  it.each(['', ' ', '\t\n'])('distinguishes optional blank %j from invalid text', (raw) => {
    expect(parseRecipeServingsDraft(raw)).toEqual({ success: true, data: undefined });
    expect(isRecipeServings(undefined)).toBe(true);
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
    expect(parseRecipeServingsDraft(raw)).toEqual({ success: true, data: expected });
    expect(isRecipeServings(expected)).toBe(true);
  });

  it.each(['0', '-1', '1.5', '1001', 'nope', '4people', 'NaN', 'Infinity', '-Infinity', '1e309'])(
    'rejects nonblank %j instead of erasing, rounding, or clamping it',
    (raw) => {
      expect(parseRecipeServingsDraft(raw).success).toBe(false);
    },
  );

  it.each([0, -1, 1.5, 1001, Number.NaN, Number.POSITIVE_INFINITY])(
    'keeps the numeric contract invalid for %j',
    (value) => {
      expect(isRecipeServings(value)).toBe(false);
    },
  );
});
