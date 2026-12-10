import { z } from 'zod';

export const recipeServings = z.number().int().min(1).max(1000).optional();

// Only a blank draft means omitted; malformed and non-finite text must fail.
export const recipeServingsDraft = z
  .string()
  .transform((value) => (value.trim() === '' ? undefined : Number(value)))
  .pipe(recipeServings);
