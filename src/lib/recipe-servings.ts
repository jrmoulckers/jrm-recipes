// Portable client decision; server Zod diagnostics stay canonical and parity-tested.
export function isRecipeServings(value: unknown): value is number | undefined {
  return (
    value === undefined ||
    (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1000)
  );
}

// Only a blank draft means omitted; malformed and non-finite text must fail.
export function parseRecipeServingsDraft(
  raw: string,
): { success: true; data: number | undefined } | { success: false } {
  const value = raw.trim() === '' ? undefined : Number(raw);
  return isRecipeServings(value) ? { success: true, data: value } : { success: false };
}
