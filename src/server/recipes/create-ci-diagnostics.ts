import 'server-only';

import { AsyncLocalStorage } from 'node:async_hooks';
import { writeSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';

const phases = [
  'action_entered',
  'handler_entered',
  'limit_entered',
  'limit_returned',
  'write_entered',
  'write_returned',
  'nutrition_entered',
  'nutrition_returned',
  'revalidation_entered',
  'revalidation_returned',
  'handler_ok_ready',
  'action_settled',
] as const;
type Phase = (typeof phases)[number];
type Outcome = 'reached' | 'ok' | 'refused' | 'threw';
type Reason =
  | 'none'
  | 'venue_mismatch'
  | 'runtime_unavailable'
  | 'schema'
  | 'clock'
  | 'invocations'
  | 'events'
  | 'bytes'
  | 'short_write'
  | 'sink';

const MAX_INVOCATIONS = 256;
const MAX_EVENTS = 4096;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_LINE_BYTES = 512;
const boundedNumber = z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER);
const nonce = z.number().int().min(1000000000000).max(9999999999999);
const envelope = { v: z.literal(2), coverage: z.literal('prefix_only') };
const position = {
  pid: z.number().int().min(1).max(2147483647),
  origin_ms: boundedNumber,
  seq: z.number().int().min(1).max(MAX_EVENTS),
  mono_us: boundedNumber.int(),
};
const phaseFields = {
  ...envelope,
  ...position,
  event: z.literal('recipe_create_ci_phase'),
  invocation: z.number().int().min(1).max(MAX_INVOCATIONS),
  phase: z.enum(phases),
  outcome: z.enum(['reached', 'ok', 'refused', 'threw']),
};
const fixtureFields = { fixture: z.literal(1180), fixture_nonce: nonce };
const captureFields = {
  ...envelope,
  event: z.literal('recipe_create_ci_capture'),
  state: z.enum(['enabled', 'activation_rejected', 'unsupported', 'capped', 'capture_error']),
  reason: z.enum([
    'none',
    'venue_mismatch',
    'runtime_unavailable',
    'schema',
    'clock',
    'invocations',
    'events',
    'bytes',
    'short_write',
    'sink',
  ]),
};
const recordSchema = z
  .union([
    z.object({ ...phaseFields, attribution: z.literal('unlinked') }).strict(),
    z
      .object({
        ...phaseFields,
        ...fixtureFields,
        attribution: z.enum(['fixture_candidate', 'ambiguous']),
      })
      .strict(),
    z
      .object({
        ...envelope,
        ...position,
        ...fixtureFields,
        event: z.literal('recipe_create_ci_attribution'),
        attribution: z.literal('ambiguous'),
        reason: z.literal('duplicate_nonce'),
      })
      .strict(),
    z.object({ ...captureFields, ...position }).strict(),
    // A failed clock/runtime must not be replaced with invented measurements.
    z
      .object({
        ...captureFields,
        state: z.enum(['activation_rejected', 'unsupported', 'capture_error']),
      })
      .strict(),
  ])
  .refine((record) => {
    if (record.event === 'recipe_create_ci_capture') {
      switch (record.state) {
        case 'enabled':
          return record.reason === 'none' && 'pid' in record;
        case 'activation_rejected':
          return record.reason === 'venue_mismatch';
        case 'unsupported':
          return record.reason === 'runtime_unavailable' || record.reason === 'clock';
        case 'capped':
          return ['invocations', 'events', 'bytes'].includes(record.reason);
        case 'capture_error':
          return ['runtime_unavailable', 'schema', 'clock', 'short_write', 'sink'].includes(
            record.reason,
          );
      }
    }
    return (
      record.event !== 'recipe_create_ci_phase' ||
      (record.phase === 'action_settled'
        ? record.outcome !== 'reached'
        : record.outcome === 'reached')
    );
  });
export type CreateCiRecord = z.infer<typeof recordSchema>;

/** Closed metadata only; rejects accessors and extra keys without normalization. */
export function readCreateCiRecord(value: unknown): CreateCiRecord | undefined {
  try {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return;
    const copy: Record<string, unknown> = {};
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') return;
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (!property || !('value' in property)) return;
      Object.defineProperty(copy, key, { value: property.value, enumerable: true });
    }
    const parsed = recordSchema.safeParse(copy);
    if (parsed.success) return parsed.data;
  } catch {
    // Invalid evidence remains unavailable, never an empty successful capture.
  }
}

/** A candidate is not a uniqueness certificate or a complete producer frontier. */
export function assessCreateCiEvidence(values: readonly unknown[], fixtureNonce: number) {
  if (!Array.isArray(values) || !nonce.safeParse(fixtureNonce).success) {
    return { state: 'unknown', reason: 'schema' } as const;
  }
  if (values.length > MAX_EVENTS * 8) return { state: 'unknown', reason: 'capped' } as const;
  const invocations = new Set<string>();
  const events = new Set<string>();
  const received: CreateCiRecord[] = [];
  for (const value of values) {
    const record = readCreateCiRecord(value);
    if (!record) return { state: 'unknown', reason: 'schema' } as const;
    if ('pid' in record) {
      const event = `${record.pid}:${record.origin_ms}:${record.seq}`;
      if (events.has(event)) return { state: 'unknown', reason: 'duplicate_event' } as const;
      events.add(event);
    }
    if (record.event === 'recipe_create_ci_capture' && record.state !== 'enabled') {
      return { state: 'unknown', reason: record.state } as const;
    }
    if ('fixture_nonce' in record && record.fixture_nonce === fixtureNonce) {
      if (record.attribution === 'ambiguous') return { state: 'ambiguous' } as const;
      if (record.event === 'recipe_create_ci_phase') {
        invocations.add(`${record.pid}:${record.origin_ms}:${record.invocation}`);
        received.push(record);
      }
    }
  }
  if (invocations.size > 1) return { state: 'ambiguous' } as const;
  if (invocations.size === 0) return { state: 'unknown', reason: 'missing' } as const;
  return { state: 'fixture_candidate', coverage: 'prefix_only', records: received } as const;
}

type Invocation = { id: number; nonce?: number; ambiguous: boolean; events: number };
type Capture = {
  context: AsyncLocalStorage<Invocation>;
  pid: number;
  origin: number;
  sequence: number;
  bytes: number;
  invocations: number;
  stopped: boolean;
  seen: Map<number, Invocation>;
};
const host = globalThis as typeof globalThis & {
  __heirloomCreateCiV2?: {
    capture?: Capture;
    rejected?: boolean;
    failed?: boolean;
    earlyEvents?: number;
    earlyBytes?: number;
  };
};

function runtimePublicDeclaration(
  name: 'NEXT_PUBLIC_DEV_AUTH_BYPASS' | 'NEXT_PUBLIC_APP_URL',
): string | undefined {
  const property = Object.getOwnPropertyDescriptor(process.env, name);
  return property && 'value' in property && typeof property.value === 'string'
    ? property.value
    : undefined;
}

function activeVenue(): boolean {
  try {
    return (
      process.env.GITHUB_ACTIONS === 'true' &&
      process.env.CI === 'true' &&
      process.env.GITHUB_JOB === 'e2e' &&
      process.env.E2E_DISPOSABLE_DATABASE === '1' &&
      process.env.E2E_IDENTITY_SELECTOR === '1' &&
      runtimePublicDeclaration('NEXT_PUBLIC_DEV_AUTH_BYPASS') === '1' &&
      process.env.SKIP_ENV_VALIDATION === '1' &&
      runtimePublicDeclaration('NEXT_PUBLIC_APP_URL') === 'http://localhost:3000' &&
      process.env.VERCEL === undefined &&
      process.env.VERCEL_ENV === undefined
    );
  } catch {
    const holder = host.__heirloomCreateCiV2;
    if (holder && !holder.failed) {
      holder.failed = true;
      if (holder.capture) stop(holder.capture, 'runtime_unavailable');
      else unscopedFailure('unsupported', 'runtime_unavailable');
    }
    return false;
  }
}

function unscopedFailure(
  state: 'activation_rejected' | 'unsupported' | 'capture_error',
  reason: Reason,
) {
  const holder = host.__heirloomCreateCiV2;
  if (!holder) return;
  try {
    const record = readCreateCiRecord({
      v: 2,
      coverage: 'prefix_only',
      event: 'recipe_create_ci_capture',
      state,
      reason,
    });
    if (!record) {
      holder.failed = true;
      return;
    }
    const line = Buffer.from(`${JSON.stringify(record)}\n`, 'utf8');
    const events = holder.capture?.sequence ?? holder.earlyEvents ?? 0;
    const bytes = holder.capture?.bytes ?? holder.earlyBytes ?? 0;
    if (events >= MAX_EVENTS || line.length > MAX_LINE_BYTES || bytes + line.length > MAX_BYTES) {
      holder.failed = true;
      return;
    }
    if (holder.capture) {
      holder.capture.sequence++;
      holder.capture.bytes += line.length;
    } else {
      holder.earlyEvents = events + 1;
      holder.earlyBytes = bytes + line.length;
    }
    if (writeSync(2, line) !== line.length) holder.failed = true;
  } catch {
    holder.failed = true;
    // The failed sink cannot attest to its own loss; no complete verdict exists.
  }
}

function stop(
  capture: Capture,
  reason: Reason,
  state: 'capped' | 'capture_error' = 'capture_error',
) {
  if (capture.stopped) return;
  capture.stopped = true;
  emit(capture, { event: 'recipe_create_ci_capture', state, reason }, true);
}

function emit(capture: Capture, fields: object, terminal = false): void {
  if (capture.stopped && !terminal) return;
  if (!terminal && capture.sequence >= MAX_EVENTS - 1) {
    stop(capture, 'events', 'capped');
    return;
  }
  let mono: number;
  try {
    mono = Math.floor(performance.now() * 1000);
  } catch {
    capture.stopped = true;
    unscopedFailure('capture_error', 'clock');
    return;
  }
  if (!Number.isSafeInteger(mono) || mono < 0) {
    capture.stopped = true;
    unscopedFailure('capture_error', 'clock');
    return;
  }
  try {
    const record = readCreateCiRecord({
      v: 2,
      coverage: 'prefix_only',
      pid: capture.pid,
      origin_ms: capture.origin,
      seq: ++capture.sequence,
      mono_us: mono,
      ...fields,
    });
    if (!record) {
      if (!terminal) stop(capture, 'schema');
      return;
    }
    const line = Buffer.from(`${JSON.stringify(record)}\n`, 'utf8');
    if (
      line.length > MAX_LINE_BYTES ||
      capture.bytes + line.length > MAX_BYTES - (terminal ? 0 : MAX_LINE_BYTES)
    ) {
      if (!terminal) stop(capture, 'bytes', 'capped');
      return;
    }
    capture.bytes += line.length;
    if (writeSync(2, line) !== line.length && !terminal) stop(capture, 'short_write');
  } catch {
    if (!terminal) stop(capture, 'sink');
  }
}

function fixtureNonce(input: unknown): number | undefined {
  if (typeof input !== 'object' || input === null) return;
  const property = Object.getOwnPropertyDescriptor(input, 'title');
  if (!property || !('value' in property) || typeof property.value !== 'string') return;
  const title: string = property.value;
  if (title.length !== 31 || !/^E2E target bounds [1-9][0-9]{12}$/.test(title)) return;
  return Number(title.slice(18));
}

function begin(input: unknown): { capture: Capture; invocation: Invocation } | undefined {
  if (process.env.RECIPE_CREATE_CI_DIAGNOSTICS !== '1') return;
  const holder = (host.__heirloomCreateCiV2 ??= {});
  if (!activeVenue()) {
    if (holder.failed) return;
    if (!holder.rejected) {
      holder.rejected = true;
      unscopedFailure('activation_rejected', 'venue_mismatch');
    }
    return;
  }
  if (holder.failed) return;
  try {
    if (!holder.capture) {
      const pid = process.pid;
      const origin = performance.timeOrigin;
      if (
        !Number.isInteger(pid) ||
        pid < 1 ||
        pid > 2147483647 ||
        !Number.isFinite(origin) ||
        origin < 0 ||
        origin > Number.MAX_SAFE_INTEGER
      ) {
        holder.failed = true;
        unscopedFailure('unsupported', 'clock');
        return;
      }
      holder.capture = {
        context: new AsyncLocalStorage<Invocation>(),
        pid,
        origin,
        sequence: holder.earlyEvents ?? 0,
        bytes: holder.earlyBytes ?? 0,
        invocations: 0,
        stopped: false,
        seen: new Map(),
      };
      emit(holder.capture, { event: 'recipe_create_ci_capture', state: 'enabled', reason: 'none' });
    }
    const capture = holder.capture;
    if (capture.stopped) return;
    if (capture.invocations >= MAX_INVOCATIONS) {
      stop(capture, 'invocations', 'capped');
      return;
    }
    const invocation: Invocation = {
      id: ++capture.invocations,
      nonce: fixtureNonce(input),
      ambiguous: false,
      events: 0,
    };
    if (invocation.nonce !== undefined) {
      const previous = capture.seen.get(invocation.nonce);
      if (previous) {
        previous.ambiguous = invocation.ambiguous = true;
        emit(capture, {
          event: 'recipe_create_ci_attribution',
          attribution: 'ambiguous',
          fixture: 1180,
          fixture_nonce: invocation.nonce,
          reason: 'duplicate_nonce',
        });
      } else {
        capture.seen.set(invocation.nonce, invocation);
      }
    }
    return { capture, invocation };
  } catch {
    holder.failed = true;
    if (holder.capture) stop(holder.capture, 'schema');
    else unscopedFailure('unsupported', 'runtime_unavailable');
  }
}

function phase(capture: Capture, invocation: Invocation, stage: Phase, outcome: Outcome): void {
  if (process.env.RECIPE_CREATE_CI_DIAGNOSTICS !== '1' || !activeVenue()) return;
  if (invocation.events >= 16) {
    stop(capture, 'events', 'capped');
    return;
  }
  invocation.events++;
  emit(capture, {
    event: 'recipe_create_ci_phase',
    invocation: invocation.id,
    phase: stage,
    outcome,
    ...(invocation.nonce === undefined
      ? { attribution: 'unlinked' }
      : {
          attribution: invocation.ambiguous ? 'ambiguous' : 'fixture_candidate',
          fixture: 1180,
          fixture_nonce: invocation.nonce,
        }),
  });
}

export function recordCreatePhase(
  stage: Exclude<Phase, 'action_entered' | 'action_settled'>,
): void {
  if (process.env.RECIPE_CREATE_CI_DIAGNOSTICS !== '1' || !activeVenue()) return;
  const capture = host.__heirloomCreateCiV2?.capture;
  const invocation = capture?.context.getStore();
  if (capture && invocation) phase(capture, invocation, stage, 'reached');
}

/**
 * CI-only positive milestones, not HTTP completion, commit durability or a
 * producer frontier. The existing #1180 suffix is an opaque candidate key,
 * never a clock or authorization input; repeated keys invalidate attribution.
 * The existing WebServer stderr pipe is the only output transport.
 */
export function observeCreateRecipe<T extends { ok: boolean }>(
  input: unknown,
  operation: () => Promise<T>,
): Promise<T> {
  const observation = begin(input);
  if (!observation) return operation();
  const { capture, invocation } = observation;
  let called = false;
  let started: Promise<T> | undefined;
  let result: Promise<T>;
  try {
    result = capture.context.run(invocation, () => {
      called = true;
      phase(capture, invocation, 'action_entered', 'reached');
      started = operation();
      return started;
    });
  } catch (error) {
    if (started) {
      stop(capture, 'runtime_unavailable');
      return started;
    }
    if (called) {
      phase(capture, invocation, 'action_settled', 'threw');
      throw error;
    }
    stop(capture, 'runtime_unavailable');
    return operation();
  }
  try {
    void result.then(
      (value) => {
        try {
          const ok = Object.getOwnPropertyDescriptor(value, 'ok');
          if (!ok || !('value' in ok) || typeof ok.value !== 'boolean') stop(capture, 'schema');
          else phase(capture, invocation, 'action_settled', ok.value ? 'ok' : 'refused');
        } catch {
          stop(capture, 'schema');
        }
      },
      () => phase(capture, invocation, 'action_settled', 'threw'),
    );
  } catch {
    stop(capture, 'runtime_unavailable');
  }
  return result;
}
