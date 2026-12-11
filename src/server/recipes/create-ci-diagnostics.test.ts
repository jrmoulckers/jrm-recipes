import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs, { writeSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import type * as FsModule from 'node:fs';
import type * as PerfModule from 'node:perf_hooks';
import type { TestInfo } from '@playwright/test';

const { write, clock, delivered, journeys, journeyTimeout } = vi.hoisted(() => ({
  write: vi.fn(),
  clock: { now: vi.fn(() => 10), origin: 1000 },
  delivered: [] as string[],
  journeys: [] as unknown[],
  journeyTimeout: vi.fn(),
}));
vi.mock('@playwright/test', () => {
  const playwright = {
    test: Object.assign(
      (_title: unknown, journey: unknown) => {
        journeys.push(journey);
      },
      { setTimeout: journeyTimeout },
    ),
    expect: () => {
      throw new Error('Unexpected browser assertion in the synthetic receipt control');
    },
  };
  return { ...playwright, default: playwright };
});
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof FsModule>();
  const filesystem = { ...actual, writeSync: write };
  return { ...filesystem, default: filesystem };
});
vi.mock('node:perf_hooks', async (original) => {
  const actual = await original<typeof PerfModule>();
  const meter = {
    now: clock.now,
    get timeOrigin() {
      return clock.origin;
    },
  };
  return { ...actual, performance: meter, default: { ...actual, performance: meter } };
});

import {
  assessCreateCiEvidence,
  observeCreateRecipe,
  readCreateCiRecord,
  recordCreatePhase,
  type CreateCiRecord,
} from './create-ci-diagnostics';
import { retainCreateFixtureKey } from '../../../tests/e2e/bug-1180.spec';

const venue = {
  RECIPE_CREATE_CI_DIAGNOSTICS: '1',
  GITHUB_ACTIONS: 'true',
  CI: 'true',
  GITHUB_JOB: 'e2e',
  E2E_DISPOSABLE_DATABASE: '1',
  E2E_IDENTITY_SELECTOR: '1',
  NEXT_PUBLIC_DEV_AUTH_BYPASS: '1',
  SKIP_ENV_VALIDATION: '1',
  NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
};
const input = { title: 'E2E target bounds 1234567890123' };
const success = { ok: true, id: 'CANARY_RECIPE_ID', title: 'CANARY_RESULT' };

function records(): CreateCiRecord[] {
  return delivered.map((line) => {
    const record = readCreateCiRecord(JSON.parse(line));
    expect(record, 'every delivered line must satisfy the closed schema').toBeDefined();
    return record!;
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.stubGlobal('__heirloomCreateCiV2', undefined);
  for (const [key, value] of Object.entries(venue)) vi.stubEnv(key, value);
  vi.stubEnv('VERCEL', undefined);
  vi.stubEnv('VERCEL_ENV', undefined);
  clock.now.mockReset().mockReturnValue(10);
  clock.origin = 1000;
  delivered.length = 0;
  write.mockReset().mockImplementation((_fd: number, line: Buffer | string) => {
    delivered.push(line.toString());
    return Buffer.byteLength(line);
  });
  expect(writeSync).toBe(write);
  expect(fs.writeSync).toBe(write);
  expect(performance.now).toBe(clock.now);
  expect(performance.timeOrigin).toBe(clock.origin);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('bounded create observation', () => {
  it('preserves the underlying promise and resolved object identity', async () => {
    const original = Promise.resolve(success);
    const run = vi.fn(() => original);
    expect(observeCreateRecipe(input, run)).toBe(original);
    expect(await original).toBe(success);
    expect(run).toHaveBeenCalledOnce();
    expect(records().filter((r) => r.event === 'recipe_create_ci_phase')).toEqual([
      expect.objectContaining({
        phase: 'action_entered',
        outcome: 'reached',
        fixture: 1180,
        fixture_nonce: 1234567890123,
        attribution: 'fixture_candidate',
        invocation: 1,
      }),
      expect.objectContaining({ phase: 'action_settled', outcome: 'ok', invocation: 1 }),
    ]);
    expect(delivered.join('')).not.toMatch(/E2E target bounds|CANARY_RESULT|CANARY_RECIPE_ID/);
  });

  it('off mode never inspects title, initializes context, reads clocks or writes', async () => {
    vi.stubEnv('RECIPE_CREATE_CI_DIAGNOSTICS', undefined);
    const inspect = vi.fn(() => {
      throw new Error('CANARY_INSPECTION');
    });
    const hostile = new Proxy({}, { getOwnPropertyDescriptor: inspect });
    const original = Promise.resolve(success);
    expect(observeCreateRecipe(hostile, () => original)).toBe(original);
    await original;
    recordCreatePhase('handler_entered');
    expect(inspect).not.toHaveBeenCalled();
    expect(clock.now).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(Reflect.get(globalThis, '__heirloomCreateCiV2')).toBeUndefined();
  });

  it.each(Object.keys(venue).filter((key) => key !== 'RECIPE_CREATE_CI_DIAGNOSTICS'))(
    'rejects the requested venue when %s differs, before title access',
    async (key) => {
      vi.stubEnv(key, 'not-the-ci-venue');
      const get = vi.fn(() => {
        throw new Error('CANARY_TITLE');
      });
      const hostile = Object.defineProperty({}, 'title', { get });
      const run = vi.fn(() => Promise.resolve(success));
      expect(await observeCreateRecipe(hostile, run)).toBe(success);
      expect(await observeCreateRecipe(hostile, run)).toBe(success);
      expect(get).not.toHaveBeenCalled();
      expect(clock.now).not.toHaveBeenCalled();
      expect(records()).toEqual([
        {
          v: 2,
          coverage: 'prefix_only',
          event: 'recipe_create_ci_capture',
          state: 'activation_rejected',
          reason: 'venue_mismatch',
        },
      ]);
    },
  );

  it.each(['VERCEL', 'VERCEL_ENV'])('refuses %s even with every CI flag', async (key) => {
    vi.stubEnv(key, '');
    await observeCreateRecipe(input, () => Promise.resolve(success));
    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({ state: 'activation_rejected' });
  });

  it.each([
    ['NEXT_PUBLIC_DEV_AUTH_BYPASS', undefined],
    ['NEXT_PUBLIC_DEV_AUTH_BYPASS', '0'],
    ['NEXT_PUBLIC_APP_URL', undefined],
    ['NEXT_PUBLIC_APP_URL', 'not-the-loopback-declaration'],
  ] as const)(
    'uses live %s declarations, not simulated build constants (%s)',
    async (key, value) => {
      const descriptor = Object.getOwnPropertyDescriptor;
      const inspect = vi.fn((target: object, name: string | symbol) => descriptor(target, name));
      const fixture = new Proxy(input, { getOwnPropertyDescriptor: inspect });
      const declarations = vi.spyOn(Object, 'getOwnPropertyDescriptor');
      declarations.mockImplementation((target, name) => {
        if (target === process.env && name === key) {
          return value === undefined
            ? undefined
            : { value, enumerable: true, configurable: true, writable: true };
        }
        return descriptor(target, name);
      });
      let returned: Promise<typeof success>;
      try {
        // This discriminates lookup forms; it is not an actual Next bundle probe.
        expect(process.env[key]).toBe(venue[key]);
        returned = observeCreateRecipe(fixture, () => Promise.resolve(success));
      } finally {
        declarations.mockRestore();
      }
      expect(await returned).toBe(success);
      expect(inspect).not.toHaveBeenCalled();
      expect(records()).toEqual([
        {
          v: 2,
          coverage: 'prefix_only',
          event: 'recipe_create_ci_capture',
          state: 'activation_rejected',
          reason: 'venue_mismatch',
        },
      ]);
    },
  );

  it('preserves the operation when runtime declaration lookup fails', async () => {
    const descriptor = Object.getOwnPropertyDescriptor;
    const primary = new Error('CANARY_PRIMARY');
    const operation = vi.fn(() => Promise.reject(primary));
    const declarations = vi.spyOn(Object, 'getOwnPropertyDescriptor');
    declarations.mockImplementation((target, name) => {
      if (target === process.env && name === 'NEXT_PUBLIC_DEV_AUTH_BYPASS') {
        throw new Error('CANARY_LOOKUP');
      }
      return descriptor(target, name);
    });
    let returned: Promise<typeof success>;
    try {
      returned = observeCreateRecipe(input, operation);
    } finally {
      declarations.mockRestore();
    }
    await expect(returned).rejects.toBe(primary);
    expect(operation).toHaveBeenCalledOnce();
    expect(records()).toContainEqual(
      expect.objectContaining({ state: 'unsupported', reason: 'runtime_unavailable' }),
    );
    expect(delivered.join('')).not.toContain('CANARY');
  });

  it('retains both exact fixture nonce bounds', async () => {
    for (const key of [1000000000000, 9999999999999]) {
      const fixture = { title: `E2E target bounds ${key}` };
      await observeCreateRecipe(fixture, () => Promise.resolve(success));
      const phases = records().filter(
        (r) =>
          r.event === 'recipe_create_ci_phase' && 'fixture_nonce' in r && r.fixture_nonce === key,
      );
      expect(phases).toHaveLength(2);
      for (const phase of phases) {
        expect(phase).toMatchObject({ fixture_nonce: key });
      }
    }
  });

  it.each([
    ['private title', 'CANARY_PRIVATE_TITLE'],
    ['leading whitespace', ` ${input.title}`],
    ['trailing whitespace', `${input.title} `],
    ['newline', `${input.title}\n`],
    ['short suffix', 'E2E target bounds 123456789012'],
    ['long suffix', 'E2E target bounds 12345678901234'],
    ['leading zero', 'E2E target bounds 0234567890123'],
    ['wrong case', 'e2e target bounds 1234567890123'],
    ['non-ASCII digits', 'E2E target bounds １２３４５６７８９０１２３'],
  ])('leaves %s unlinked without echoing the title', async (_label, title) => {
    await observeCreateRecipe({ title }, () => Promise.resolve(success));
    const phases = records().filter((r) => r.event === 'recipe_create_ci_phase');
    expect(phases).toHaveLength(2);
    for (const record of phases) {
      expect(record).toMatchObject({ attribution: 'unlinked' });
      expect(record).not.toHaveProperty('fixture_nonce');
    }
    expect(delivered.join('')).not.toContain(title);
  });

  it('does not inspect inherited/accessor titles or unrelated getters', async () => {
    const getter = vi.fn(() => {
      throw new Error('CANARY_GETTER');
    });
    for (const value of [
      Object.create(input),
      Object.defineProperty({}, 'title', { get: getter }),
      { title: 1234567890123 },
      Object.defineProperty({ title: input.title }, 'secret', { get: getter }),
    ]) {
      await observeCreateRecipe(value, () => Promise.resolve(success));
    }
    expect(getter).not.toHaveBeenCalled();
    const entered = records().filter(
      (r) => r.event === 'recipe_create_ci_phase' && r.phase === 'action_entered',
    );
    expect(entered.map((r) => ('fixture_nonce' in r ? r.fixture_nonce : undefined))).toEqual([
      undefined,
      undefined,
      undefined,
      1234567890123,
    ]);
  });

  it('isolates T/U/V with V wholly missing; U cannot substitute for missing T', async () => {
    const holds = [
      deferred<typeof success>(),
      deferred<typeof success>(),
      deferred<typeof success>(),
    ];
    const keys = [1234567890123, 1234567890124, 1234567890125];
    write.mockImplementation((_fd: number, line: Buffer | string) => {
      const text = line.toString();
      const record = JSON.parse(text);
      if (record.invocation !== 3) delivered.push(text);
      return Buffer.byteLength(line);
    });
    const pending = keys.map((key, index) =>
      observeCreateRecipe({ title: `E2E target bounds ${key}` }, async () => {
        await holds[index]!.promise;
        recordCreatePhase(index === 0 ? 'write_returned' : 'nutrition_entered');
        return success;
      }),
    );
    holds[1]!.resolve(success);
    await pending[1];
    holds[2]!.resolve(success);
    await pending[2];
    expect(assessCreateCiEvidence(records(), keys[2]!)).toEqual({
      state: 'unknown',
      reason: 'missing',
    });
    const before = assessCreateCiEvidence(records(), keys[0]!);
    expect(before.state).toBe('fixture_candidate');
    if (before.state === 'fixture_candidate') {
      expect(before.records.some((r) => 'phase' in r && r.phase === 'write_returned')).toBe(false);
    }
    holds[0]!.resolve(success);
    await pending[0];
    const target = assessCreateCiEvidence(records(), keys[0]!);
    expect(target.state).toBe('fixture_candidate');
    if (target.state === 'fixture_candidate') {
      expect(target.records).toContainEqual(
        expect.objectContaining({
          fixture_nonce: keys[0],
          invocation: 1,
          phase: 'write_returned',
        }),
      );
      expect(target.records.every((r) => 'invocation' in r && r.invocation === 1)).toBe(true);
    }
    const withoutTarget = records().filter(
      (r) => !('fixture_nonce' in r) || r.fixture_nonce !== keys[0],
    );
    expect(assessCreateCiEvidence(withoutTarget, keys[0]!)).toEqual({
      state: 'unknown',
      reason: 'missing',
    });
  });

  it('invalidates an earlier candidate when same-nonce V phase writes disappear', async () => {
    const hold = deferred<typeof success>();
    const target = observeCreateRecipe(input, async () => {
      await hold.promise;
      recordCreatePhase('write_returned');
      return success;
    });
    write.mockImplementation((_fd: number, line: Buffer | string) => {
      const text = line.toString();
      const record = JSON.parse(text);
      if (record.invocation !== 2 && record.event !== 'recipe_create_ci_attribution') {
        delivered.push(text);
      }
      return Buffer.byteLength(line);
    });
    await observeCreateRecipe(input, () => Promise.resolve(success));
    hold.resolve(success);
    await target;
    expect(records()).toContainEqual(
      expect.objectContaining({
        phase: 'write_returned',
        invocation: 1,
        attribution: 'ambiguous',
      }),
    );
    expect(assessCreateCiEvidence(records(), 1234567890123)).toEqual({ state: 'ambiguous' });
  });

  it('treats cross-process/origin reuse and explicit duplicate controls as ambiguous', async () => {
    const original = [
      {
        v: 2,
        event: 'recipe_create_ci_phase',
        coverage: 'prefix_only',
        attribution: 'fixture_candidate',
        fixture: 1180,
        fixture_nonce: 1234567890123,
        pid: 1,
        origin_ms: 1000,
        seq: 1,
        mono_us: 10,
        invocation: 1,
        phase: 'write_returned',
        outcome: 'reached',
      },
    ];
    const secondProcess = original.map((r) => ('pid' in r ? { ...r, pid: r.pid + 1 } : r));
    const secondOrigin = original.map((r) =>
      'origin_ms' in r ? { ...r, origin_ms: r.origin_ms + 1 } : r,
    );
    expect(assessCreateCiEvidence(original, 1234567890123).state).toBe('fixture_candidate');
    expect(assessCreateCiEvidence([...original, ...original], 1234567890123)).toEqual({
      state: 'unknown',
      reason: 'duplicate_event',
    });
    for (const other of [secondProcess, secondOrigin]) {
      expect(assessCreateCiEvidence([...original, ...other], 1234567890123)).toEqual({
        state: 'ambiguous',
      });
    }
    await observeCreateRecipe(input, () => Promise.resolve(success));
    await observeCreateRecipe(input, () => Promise.resolve(success));
    expect(records()).toContainEqual(
      expect.objectContaining({
        event: 'recipe_create_ci_attribution',
        reason: 'duplicate_nonce',
        attribution: 'ambiguous',
      }),
    );
    expect(assessCreateCiEvidence(records(), 1234567890123)).toEqual({ state: 'ambiguous' });
  });

  it.each(['throw', 'short'] as const)(
    'latches %s sink failure alongside prior positive evidence',
    async (mode) => {
      await observeCreateRecipe(input, () => Promise.resolve(success));
      write.mockImplementationOnce(() => {
        if (mode === 'throw') throw new Error('CANARY_SINK_SECRET');
        return 0;
      });
      const primary = new Error('CANARY_PRIMARY', { cause: new Error('CANARY_SECONDARY') });
      const run = vi.fn(() => Promise.reject(primary));
      await expect(observeCreateRecipe({ title: 'CANARY_PRIVATE' }, run)).rejects.toBe(primary);
      expect(run).toHaveBeenCalledOnce();
      expect(records()).toContainEqual(
        expect.objectContaining({
          state: 'capture_error',
          reason: mode === 'throw' ? 'sink' : 'short_write',
        }),
      );
      expect(assessCreateCiEvidence(records(), 1234567890123).state).toBe('unknown');
      const writes = write.mock.calls.length;
      expect(await observeCreateRecipe(input, () => Promise.resolve(success))).toBe(success);
      expect(write).toHaveBeenCalledTimes(writes);
      expect(delivered.join('')).not.toMatch(/CANARY/);
    },
  );

  it('preserves a synchronous primary even when both capture writes fail', () => {
    write.mockImplementation(() => {
      throw new Error('CANARY_SINK');
    });
    const primary = new Error('CANARY_PRIMARY');
    const run = vi.fn(() => {
      throw primary;
    });
    let caught: unknown;
    try {
      observeCreateRecipe(input, run);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(primary);
    expect(run).toHaveBeenCalledOnce();
    expect(delivered).toEqual([]);
  });

  it('keeps refused results unchanged and never reads result accessors', async () => {
    const refused = {
      ok: false,
      error: 'CANARY_REFUSED',
      fieldErrors: { title: ['CANARY_FIELD'] },
    };
    expect(await observeCreateRecipe(input, () => Promise.resolve(refused))).toBe(refused);
    expect(records()).toContainEqual(
      expect.objectContaining({ phase: 'action_settled', outcome: 'refused' }),
    );
    const get = vi.fn(() => {
      throw new Error('CANARY_RESULT_GETTER');
    });
    const accessor = Object.defineProperty({ ok: true }, 'ok', { get });
    expect(await observeCreateRecipe({}, () => Promise.resolve(accessor))).toBe(accessor);
    expect(get).not.toHaveBeenCalled();
    expect(records()).toContainEqual(
      expect.objectContaining({ state: 'capture_error', reason: 'schema' }),
    );
  });

  it('distinguishes invalid clocks/schema from successful empty evidence', async () => {
    clock.now.mockReturnValue(Number.NaN);
    expect(await observeCreateRecipe(input, () => Promise.resolve(success))).toBe(success);
    expect(records()).toContainEqual(
      expect.objectContaining({ state: 'capture_error', reason: 'clock' }),
    );
    expect(assessCreateCiEvidence(records(), 1234567890123).state).toBe('unknown');
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, Number.MAX_SAFE_INTEGER + 1])(
    'refuses an unavailable process origin without inventing timestamps (%s)',
    async (origin) => {
      clock.origin = origin;
      const get = vi.fn(() => {
        throw new Error('CANARY_TITLE_GETTER');
      });
      const value = Object.defineProperty({}, 'title', { get });
      expect(await observeCreateRecipe(value, () => Promise.resolve(success))).toBe(success);
      expect(get).not.toHaveBeenCalled();
      expect(records()).toEqual([
        {
          v: 2,
          coverage: 'prefix_only',
          event: 'recipe_create_ci_capture',
          state: 'unsupported',
          reason: 'clock',
        },
      ]);
    },
  );

  it('stops before writing an oversized encoded line', async () => {
    const encode = vi.spyOn(Buffer, 'from').mockReturnValueOnce(Buffer.alloc(513));
    let pending: Promise<typeof success>;
    try {
      pending = observeCreateRecipe(input, () => Promise.resolve(success));
    } finally {
      encode.mockRestore();
    }
    expect(await pending).toBe(success);
    expect(records()).toContainEqual(expect.objectContaining({ state: 'capped', reason: 'bytes' }));
    expect(delivered.every((line) => Buffer.byteLength(line) <= 512)).toBe(true);
  });

  it('preserves one invocation and its promise when context setup is unsupported', async () => {
    const original = Promise.resolve(success);
    const operation = vi.fn(() => original);
    const context = vi.spyOn(AsyncLocalStorage.prototype, 'run').mockImplementationOnce(() => {
      throw new Error('CANARY_CONTEXT');
    });

    let returned: Promise<typeof success>;
    try {
      returned = observeCreateRecipe(input, operation);
    } finally {
      context.mockRestore();
    }
    expect(returned).toBe(original);
    expect(await returned).toBe(success);
    expect(operation).toHaveBeenCalledOnce();
    expect(records()).toContainEqual(
      expect.objectContaining({ state: 'capture_error', reason: 'runtime_unavailable' }),
    );
    expect(delivered.join('')).not.toContain('CANARY');
  });

  it('preserves a started promise when context restoration fails', async () => {
    const secondary = new Error('CANARY_SECONDARY');
    const primary = new Error('CANARY_PRIMARY', { cause: secondary });
    const original = Promise.reject<typeof success>(primary);
    const operation = vi.fn(() => original);
    const context = vi.spyOn(AsyncLocalStorage.prototype, 'run');
    context.mockImplementationOnce((_store, callback) => {
      callback();
      throw new Error('CANARY_RESTORE');
    });
    let returned: Promise<typeof success>;
    try {
      returned = observeCreateRecipe(input, operation);
    } finally {
      context.mockRestore();
    }
    expect(returned).toBe(original);
    await expect(returned).rejects.toBe(primary);
    expect(primary.cause).toBe(secondary);
    expect(operation).toHaveBeenCalledOnce();
    expect(records()).toContainEqual(
      expect.objectContaining({ state: 'capture_error', reason: 'runtime_unavailable' }),
    );
  });

  it('rejects malformed phases before emission without leaking their contents', async () => {
    await observeCreateRecipe(input, async () => {
      recordCreatePhase('CANARY_INVALID_PHASE' as never);
      return success;
    });
    expect(records()).toContainEqual(
      expect.objectContaining({ state: 'capture_error', reason: 'schema' }),
    );
    expect(delivered.join('')).not.toContain('CANARY');
  });

  it('caps one invocation at 16 phases and never resumes', async () => {
    await observeCreateRecipe(input, async () => {
      for (let i = 0; i < 20; i++) recordCreatePhase('handler_entered');
      return success;
    });
    expect(records().filter((r) => r.event === 'recipe_create_ci_phase')).toHaveLength(16);
    expect(records()).toHaveLength(18);
    expect(records()).toContainEqual(
      expect.objectContaining({ state: 'capped', reason: 'events' }),
    );
  });

  it('caps invocation allocation at 256 even when later operations still succeed', async () => {
    const run = vi.fn(() => Promise.resolve(success));
    for (let i = 0; i < 258; i++) expect(await observeCreateRecipe({}, run)).toBe(success);
    const entered = records().filter(
      (r) => r.event === 'recipe_create_ci_phase' && r.phase === 'action_entered',
    );
    expect(entered).toHaveLength(256);
    expect(run).toHaveBeenCalledTimes(258);
    expect(records()).toContainEqual(
      expect.objectContaining({ state: 'capped', reason: 'invocations' }),
    );
  });

  it('caps records, line bytes and total bytes including the terminal control', async () => {
    vi.stubEnv('GITHUB_JOB', 'not-e2e');
    await observeCreateRecipe({}, () => Promise.resolve(success));
    vi.stubEnv('GITHUB_JOB', 'e2e');
    for (let i = 0; i < 256; i++) {
      await observeCreateRecipe({}, async () => {
        for (let j = 0; j < 14; j++) recordCreatePhase('handler_entered');
        return success;
      });
    }
    expect(records()).toHaveLength(4096);
    expect(records().at(-1)).toMatchObject({ state: 'capped', reason: 'events', seq: 4096 });
    expect(delivered.every((line) => Buffer.byteLength(line) <= 512)).toBe(true);
    expect(Buffer.byteLength(delivered.join(''))).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it('rejects malformed schemas and partial captures without reading accessors', async () => {
    await observeCreateRecipe(input, () => Promise.resolve(success));
    const phase = records().find((r) => r.event === 'recipe_create_ci_phase')!;
    const get = vi.fn(() => {
      throw new Error('CANARY_ACCESSOR');
    });
    for (const invalid of [
      { ...phase, title: 'CANARY_TITLE' },
      { ...phase, phase: 'unknown' },
      { ...phase, mono_us: Number.NaN },
      { ...phase, invocation: 257 },
      { ...phase, pid: 0 },
      { ...phase, pid: 2147483648 },
      { ...phase, seq: 4097 },
      { ...phase, fixture_nonce: 99999999999999 },
      { ...phase, outcome: 'ok' },
      Object.defineProperty({ ...phase }, 'title', { get }),
    ]) {
      expect(readCreateCiRecord(invalid)).toBeUndefined();
      expect(assessCreateCiEvidence([phase, invalid], 1234567890123).state).toBe('unknown');
    }
    expect(get).not.toHaveBeenCalled();
    expect(assessCreateCiEvidence([], 1234567890123)).toEqual({
      state: 'unknown',
      reason: 'missing',
    });
    expect(assessCreateCiEvidence([], Number.NaN)).toEqual({
      state: 'unknown',
      reason: 'schema',
    });
    const oversized = Array.from({ length: 32769 }, () => phase);
    expect(assessCreateCiEvidence(oversized, 1234567890123)).toEqual({
      state: 'unknown',
      reason: 'capped',
    });
  });
});

describe('actual existing-case receipt producer', () => {
  const expected = {
    schema: 1,
    fixture: 1180,
    fixture_nonce: 1234567890123,
    worker: 0,
    retry: 0,
    save: 1,
  };
  function reporter() {
    return {
      workerIndex: 0,
      retry: 0,
      annotations: [] as TestInfo['annotations'],
      attach: vi.fn<TestInfo['attach']>().mockResolvedValue(undefined),
    };
  }
  function packet(info: ReturnType<typeof reporter>) {
    expect(info.attach, 'the selected Save has exactly one receipt').toHaveBeenCalledOnce();
    const call = info.attach.mock.calls[0];
    expect(call?.[0]).toBe('recipe-create-ci-fixture-key');
    expect(call?.[1]?.contentType).toBe('application/json');
    const body = call?.[1]?.body;
    if (!Buffer.isBuffer(body)) throw new Error('Missing numeric fixture receipt buffer');
    expect(body.byteLength).toBeLessThanOrEqual(512);
    const data: unknown = JSON.parse(body.toString('utf8'));
    expect(data, 'receipt is exactly the selected existing Save key').toEqual(expected);
    expect(body.toString('utf8')).not.toMatch(/E2E target bounds|CANARY|https?:|error|title/);
    return data as typeof expected;
  }

  it('retains the real producer numeric schema and joins only the selected Save', async () => {
    const info = reporter();
    await retainCreateFixtureKey(info, input.title);
    const receipt = packet(info);
    expect(info.annotations).toEqual([]);
    await observeCreateRecipe(input, async () => {
      recordCreatePhase('write_returned');
      return success;
    });
    await observeCreateRecipe({ title: 'E2E target bounds 1234567890124' }, async () => {
      recordCreatePhase('nutrition_entered');
      return success;
    });
    const selected = assessCreateCiEvidence(records(), receipt.fixture_nonce);
    expect(selected.state).toBe('fixture_candidate');
    if (selected.state === 'fixture_candidate') {
      expect(selected.records).toContainEqual(
        expect.objectContaining({ invocation: 1, phase: 'write_returned' }),
      );
      expect(
        selected.records.every(
          (record) => 'fixture_nonce' in record && record.fixture_nonce === expected.fixture_nonce,
        ),
      ).toBe(true);
    }
  });

  it.each(['substituted', 'removed', 'duplicate'] as const)(
    'the selected-case assertion rejects the actual producer receipt when %s',
    async (fault) => {
      const info = reporter();
      if (fault === 'duplicate') {
        await retainCreateFixtureKey(info, input.title);
        await retainCreateFixtureKey(info, input.title);
      } else {
        const altered = { ...expected, fixture_nonce: 1234567890124 };
        if (fault === 'removed') Reflect.deleteProperty(altered, 'fixture_nonce');
        const bytes = Buffer.from(JSON.stringify(altered), 'utf8');
        const encode = vi.spyOn(Buffer, 'from').mockReturnValueOnce(bytes);
        try {
          await retainCreateFixtureKey(info, input.title);
        } finally {
          encode.mockRestore();
        }
      }
      expect(() => packet(info)).toThrow(
        fault === 'duplicate'
          ? 'the selected Save has exactly one receipt'
          : 'receipt is exactly the selected existing Save key',
      );
    },
  );

  it('off mode performs no receipt inspection or reporter work', async () => {
    vi.stubEnv('RECIPE_CREATE_CI_DIAGNOSTICS', undefined);
    const info = reporter();
    const inspect = vi.fn(() => {
      throw new Error('CANARY_INSPECTION');
    });
    const title = new Proxy({}, { get: inspect });
    await retainCreateFixtureKey(new Proxy(info, { get: inspect }), title as never);
    expect(inspect).not.toHaveBeenCalled();
    expect(info.attach).not.toHaveBeenCalled();
    expect(info.annotations).toEqual([]);
  });

  it.each([
    ['CI', undefined],
    ['VERCEL', '1'],
    ['NEXT_PUBLIC_DEV_AUTH_BYPASS', undefined],
    ['NEXT_PUBLIC_APP_URL', 'not-the-loopback-declaration'],
  ] as const)('rejects receipt venue %s before inspecting a key', async (key, value) => {
    vi.stubEnv(key, value);
    const info = reporter();
    const inspect = vi.fn(() => {
      throw new Error('CANARY_KEY');
    });
    await retainCreateFixtureKey(info, new Proxy({}, { get: inspect }) as never);
    expect(inspect).not.toHaveBeenCalled();
    expect(info.attach).not.toHaveBeenCalled();
    expect(info.annotations).toEqual([
      { type: 'recipe-create-ci-key-unavailable', description: 'venue_unavailable' },
    ]);
  });

  it.each(['invalid_key', 'invalid_context', 'capture_error'] as const)(
    'reports fixed %s availability without changing an outcome',
    async (failure) => {
      const info = reporter();
      if (failure === 'invalid_context') info.workerIndex = 65536;
      if (failure === 'capture_error') {
        info.attach.mockRejectedValueOnce(new Error('CANARY_REPORTER'));
      }
      await expect(
        retainCreateFixtureKey(
          info,
          failure === 'invalid_key' ? 'CANARY_PRIVATE_TITLE' : input.title,
        ),
      ).resolves.toBeUndefined();
      expect(info.annotations).toEqual([
        {
          type: 'recipe-create-ci-key-unavailable',
          description: failure === 'invalid_context' ? 'invalid_receipt' : failure,
        },
      ]);
      if (failure !== 'capture_error') expect(info.attach).not.toHaveBeenCalled();
    },
  );

  it('refuses oversized receipt encoding without a reporter attachment', async () => {
    const info = reporter();
    const encode = vi.spyOn(Buffer, 'from').mockReturnValueOnce(Buffer.alloc(513));
    try {
      await expect(retainCreateFixtureKey(info, input.title)).resolves.toBeUndefined();
    } finally {
      encode.mockRestore();
    }
    expect(info.attach).not.toHaveBeenCalled();
    expect(info.annotations).toEqual([
      { type: 'recipe-create-ci-key-unavailable', description: 'capped' },
    ]);
  });

  it('does not throw even if attachment, annotation and fallback reporting fail', async () => {
    const info = reporter();
    info.attach.mockRejectedValueOnce(new Error('CANARY_ATTACHMENT'));
    vi.spyOn(info.annotations, 'push').mockImplementation(() => {
      throw new Error('CANARY_ANNOTATION');
    });
    const notify = vi.spyOn(console, 'error').mockImplementation(() => {
      throw new Error('CANARY_FALLBACK');
    });
    await expect(retainCreateFixtureKey(info, input.title)).resolves.toBeUndefined();
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      'CI fixture-key availability reporting is unavailable.',
    );
  });

  it('preserves the original journey primary when receipt attachment fails', async () => {
    expect(journeys).toHaveLength(1);
    const journey = journeys[0];
    if (typeof journey !== 'function') throw new Error('Existing journey was not registered');
    const primary = new Error('CANARY_ORIGINAL_SAVE');
    const fill = vi.fn().mockResolvedValue(undefined);
    const click = vi.fn().mockRejectedValue(primary);
    const page = {
      goto: vi.fn().mockResolvedValue(undefined),
      getByPlaceholder: vi.fn(() => ({ fill })),
      getByRole: vi.fn(() => ({ click })),
    };
    const info = reporter();
    info.attach.mockRejectedValueOnce(new Error('CANARY_ATTACHMENT'));
    const pending: unknown = Reflect.apply(journey, undefined, [{ page }, info]);
    await expect(pending).rejects.toBe(primary);
    expect(fill).toHaveBeenCalledTimes(5);
    expect(click).toHaveBeenCalledOnce();
    expect(page.goto).toHaveBeenCalledExactlyOnceWith('/recipes/new');
    expect(page.getByRole).toHaveBeenCalledExactlyOnceWith('button', {
      name: 'Save recipe',
      exact: true,
    });
    expect(info.annotations).toEqual([
      {
        type: 'recipe-create-ci-key-unavailable',
        description: 'capture_error',
      },
    ]);
  });
});
