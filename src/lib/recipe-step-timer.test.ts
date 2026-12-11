import { describe, expect, it } from 'vitest';

import { isStepTimerSeconds, parseStepTimerMinutes } from './recipe-step-timer';
import { stepInput } from '~/server/recipes/validation';

describe('step timer drafts (#1229)', () => {
  it.each([
    ['', undefined],
    [' \t ', undefined],
    ['0', 0],
    [' 0 ', 0],
    ['0.001', 0],
    ['0.025', 2],
    ['1.5', 90],
    [' 1.5 ', 90],
    ['1e1', 600],
    ['0x1', 60],
    ['1440', 86400],
    ['1440.001', 86400],
  ] as const)('preserves %j as %j seconds under the server contract', (raw, seconds) => {
    expect(parseStepTimerMinutes(raw)).toEqual({ ok: true, seconds });
    expect(
      stepInput.parse({ instruction: 'Rest batter', timerSeconds: seconds }).timerSeconds,
    ).toBe(seconds);
  });

  it.each([
    '1..2',
    '1.5 minutes',
    '1,5',
    '-1',
    '-0.001',
    'NaN',
    'Infinity',
    '-Infinity',
    '1e309',
    '1e308',
    '1440.01',
    '1441',
  ])('refuses %j rather than dropping, clamping or prefix-parsing it', (raw) => {
    expect(parseStepTimerMinutes(raw)).toEqual({ ok: false });
  });

  it('keeps the existing optional integer seconds bounds', () => {
    for (const seconds of [undefined, 0, 90, 86400]) {
      expect(isStepTimerSeconds(seconds)).toBe(true);
      expect(
        stepInput.safeParse({ instruction: 'Rest batter', timerSeconds: seconds }).success,
      ).toBe(true);
    }
    for (const seconds of [-1, 0.5, 86401]) {
      expect(isStepTimerSeconds(seconds)).toBe(false);
      expect(
        stepInput.safeParse({ instruction: 'Rest batter', timerSeconds: seconds }).success,
      ).toBe(false);
    }
  });

  it.each([NaN, Infinity, -Infinity, '90', null])('refuses nonnumeric seconds %j', (seconds) => {
    expect(isStepTimerSeconds(seconds)).toBe(false);
  });
});
