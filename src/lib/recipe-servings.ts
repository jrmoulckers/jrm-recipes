import * as z from 'zod/mini';

export const recipeServings = z.optional(z.int().check(z.minimum(1), z.maximum(1000)));

// Only a blank draft means omitted; malformed and non-finite text must fail.
export const recipeServingsDraft = z.pipe(
  z.pipe(
    z.string(),
    z.transform((value: string) => (value.trim() === '' ? undefined : Number(value))),
  ),
  recipeServings,
);
