export const MAX_STEP_TIMER_SECONDS = 86400;

export function isStepTimerSeconds(value: unknown): value is number | undefined {
  return (
    value === undefined ||
    (typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 0 &&
      value <= MAX_STEP_TIMER_SECONDS)
  );
}

export function parseStepTimerMinutes(
  raw: string,
): { ok: true; seconds: number | undefined } | { ok: false } {
  if (raw.trim() === '') return { ok: true, seconds: undefined };

  const minutes = Number(raw);
  if (!Number.isFinite(minutes) || minutes < 0) return { ok: false };

  const seconds = Math.round(minutes * 60);
  return isStepTimerSeconds(seconds) ? { ok: true, seconds } : { ok: false };
}
