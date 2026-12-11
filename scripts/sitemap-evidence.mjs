/**
 * #1310: metadata only, for the EXISTING public-repository Actions-reader audience,
 * not maintainer-private storage. The existing playwright-report uploader and its
 * retention remain unchanged (the inspected reference artifact retained 90 days).
 *
 * prepare -> controls -> ordinary E2E -> retain. Never upload the transient root.
 * Only summary.json and events.ndjson pass the publication schema below.
 * No bodies, headers, URLs, paths, environment or arbitrary errors are serialized.
 * Public experimental Node channels are exercised against the installed runtime,
 * not presumed supported because channel(name) exists. No HTTP policy is changed.
 *
 * Reviewed diagnostic record quota: 2048 -> 4096 per slot. Run48748230503
 * stopped at 261232 bytes / 1230 records (bytes); after lossless encoding,
 * run48761643760 stopped at 153019 bytes / 2048 records (records).
 * The 64-slot / 16MiB transient, 256KiB-slot and 4MiB-selected byte caps stay.
 * Decoding can materialize at most 64 * 4096 closed-schema records. This raises
 * allowed memory and nested correlation work; no exact CPU/timing guarantee or
 * future uncapped-capacity claim follows from this measured quota revision.
 * Append-only part-1 continuations share that same atomic pool; framing counts
 * against physical limits. Successor seals and exact predecessor digests bind
 * ordered parts without resetting logical identities or observation clocks.
 * Allocation tries at most 64 slots; hashing covers only newly written slices.
 * A valid tail without its own process-exit/seal means local finalization unknown,
 * regardless of a parent's child-exit. Committed missing successors are faults.
 *
 * Checkpoints perturb scheduling. They do not prove a reset's cause or repair it.
 * Exact pool-idle age, kernel reset origin and missing process exits remain unknown.
 * If both storage and stderr become unavailable, fault delivery itself is unknown;
 * no observation here establishes absence of capture failures or server arrivals.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { threadId } from 'node:worker_threads';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const limits = Object.freeze({
  slots: 64,
  bytes: 256 * 1024,
  records: 4096,
  sockets: 256,
  requests: 256,
  children: 64,
  selected: 4 * 1024 * 1024,
  metadata: 64 * 1024,
});
export const scenarios = Object.freeze([
  'normal',
  'reuse',
  'reset',
  'no-arrival',
  'privacy',
  'unhandled',
  'process',
  'signal',
  'unverified',
]);
const scopes = ['suite', ...scenarios];
const faults = [
  'missing',
  'invalid',
  'unsupported',
  'truncated',
  'capture-failed',
  'target-unverified',
  'wiring-failed',
  'control-failed',
  'lifecycle-mismatch',
  'missing-producer',
  'incomplete-chain',
];
const limitNames = [...Object.keys(limits), 'pending'];
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const nullable = (test) => (value) => value === null || test(value);
const port = (value) => integer(value) && value > 0 && value <= 65535;
const code = (value) =>
  ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'other', 'unavailable'].includes(value);
const signal = nullable((value) => ['SIGTERM', 'SIGKILL', 'SIGINT', 'other'].includes(value));
const version = (value) => Array.isArray(value) && value.length === 3 && value.every(integer);
const common = {
  schema: (value) => value === 1,
  scope: (value) => scopes.includes(value),
  pid: integer,
  ppid: integer,
  threadId: integer,
  workerIndex: nullable(integer),
  sequence: integer,
  monoNs: (value) => typeof value === 'string' && /^\d{1,24}$/.test(value),
  wallMs: integer,
};
const request = { requestId: integer };
const socket = { socketId: integer };
const shapes = {
  'process-start': { node: version },
  'process-ready': {},
  'process-exit': { exitCode: integer },
  'child-start': { childPid: integer },
  'child-exit': { childPid: integer, exitCode: nullable(integer), signal },
  listening: { servicePort: port },
  'socket-open': {
    ...socket,
    side: (value) => ['client', 'server'].includes(value),
    family: (value) => ['ipv4', 'ipv6'].includes(value),
    servicePort: port,
    clientPort: port,
  },
  'socket-end': socket,
  'socket-close': { ...socket, hadError: (value) => typeof value === 'boolean' },
  'socket-error': { ...socket, errorCode: code },
  'request-created': request,
  'request-start': request,
  'request-socket': {
    ...request,
    ...socket,
    sitemapOrdinal: integer,
    reusedSocket: nullable((value) => typeof value === 'boolean'),
  },
  'request-finish': request,
  'request-close': request,
  'request-error': { ...request, errorCode: code },
  'client-response': { ...request, statusCode: port },
  'response-end': { ...request, complete: (value) => typeof value === 'boolean' },
  'response-close': { ...request, complete: (value) => typeof value === 'boolean' },
  'server-request': { ...request, ...socket, sitemapOrdinal: integer },
  'server-response': { ...request, statusCode: port },
  'capture-fault': {
    fault: (value) => faults.includes(value),
    hitLimit: nullable((value) => limitNames.includes(value)),
  },
};

class EvidenceFault extends Error {
  constructor(code, hitLimit) {
    super('Sitemap evidence fault');
    this.evidenceCode = faults.includes(code) ? code : 'capture-failed';
    this.hitLimit = limitNames.includes(hitLimit) ? hitLimit : null;
  }
}

export function fault(code, hitLimit = null) {
  return new EvidenceFault(code, hitLimit);
}

export function validateEvent(event) {
  if (!event || typeof event.kind !== 'string' || !Object.hasOwn(shapes, event.kind)) {
    throw fault('invalid');
  }
  if (event.kind === 'capture-fault' && !Object.hasOwn(event, 'hitLimit')) {
    event = { ...event, hitLimit: null };
  }
  const shape = { ...common, kind: (value) => value === event.kind, ...shapes[event.kind] };
  if (
    Object.keys(event).length !== Object.keys(shape).length ||
    !Object.entries(shape).every(([key, test]) => Object.hasOwn(event, key) && test(event[key]))
  ) {
    throw fault('invalid');
  }
  return event;
}

export function encodeSlotRecord(event, initial) {
  event = validateEvent(event);
  if (!initial) {
    if (event.kind !== 'process-start' || event.sequence !== 1) throw fault('invalid');
    return Buffer.from(`${JSON.stringify({ format: 'tuple-1', event })}\n`);
  }
  if (['schema', 'scope', 'pid', 'threadId'].some((key) => event[key] !== initial[key])) {
    throw fault('invalid');
  }
  return Buffer.from(
    `${JSON.stringify([
      event.kind,
      event.ppid,
      event.workerIndex,
      event.sequence,
      event.monoNs,
      event.wallMs,
      ...Object.keys(shapes[event.kind]).map((key) => event[key]),
    ])}\n`,
  );
}

export function decodeSlot(buffer) {
  return readPart(buffer).rows;
}

function decodeLegacySlot(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.at(-1) !== 10) throw fault('invalid');
  let encoded;
  try {
    encoded = buffer
      .toString('utf8')
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line));
  } catch {
    throw fault('invalid');
  }
  const first = encoded[0];
  if (!first || !Object.hasOwn(first, 'format')) return encoded.map(validateEvent);
  if (first.format !== 'tuple-1' || Object.keys(first).sort().join(',') !== 'event,format') {
    throw fault('invalid');
  }
  const initial = validateEvent(first.event);
  if (initial.kind !== 'process-start' || initial.sequence !== 1) throw fault('invalid');
  const rows = [initial];
  for (const tuple of encoded.slice(1)) {
    if (!Array.isArray(tuple) || !Object.hasOwn(shapes, tuple[0])) throw fault('invalid');
    const keys = Object.keys(shapes[tuple[0]]);
    if (tuple.length !== keys.length + 6) throw fault('invalid');
    rows.push(
      validateEvent({
        schema: initial.schema,
        scope: initial.scope,
        pid: initial.pid,
        ppid: tuple[1],
        threadId: initial.threadId,
        workerIndex: tuple[2],
        sequence: tuple[3],
        monoNs: tuple[4],
        wallMs: tuple[5],
        kind: tuple[0],
        ...Object.fromEntries(keys.map((key, index) => [key, tuple[index + 6]])),
      }),
    );
  }
  return rows;
}

const slotNumber = (value) => integer(value) && value < limits.slots;
const exactKeys = (value, keys) =>
  value && typeof value === 'object' && Object.keys(value).sort().join(',') === keys;

function readPart(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw fault('incomplete-chain');
  let first;
  try {
    first = JSON.parse(buffer.toString('utf8').split('\n', 1)[0]);
  } catch {
    throw fault('invalid');
  }
  if (first?.format !== 'part-1') {
    const rows = decodeLegacySlot(buffer);
    return { rows, frame: null, seal: null, physical: rows.length };
  }
  const lines = buffer.toString('utf8').split('\n');
  let incomplete = buffer.at(-1) !== 10;
  if (!incomplete) lines.pop();
  const physical = lines.length;
  const entries = [];
  for (const line of lines) {
    try {
      entries.push(JSON.parse(line));
    } catch {
      incomplete = true;
      break;
    }
  }
  if (
    !exactKeys(first, 'event,format,initial,part,previous,stream') ||
    !slotNumber(first.stream) ||
    !slotNumber(first.part) ||
    (first.part === 0
      ? first.previous !== null
      : !exactKeys(first.previous, 'digest,slot') ||
        !slotNumber(first.previous.slot) ||
        typeof first.previous.digest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(first.previous.digest))
  )
    throw fault('invalid');
  const initial = validateEvent(first.initial);
  const event = validateEvent(first.event);
  if (
    initial.kind !== 'process-start' ||
    initial.sequence !== 1 ||
    ['schema', 'scope', 'pid', 'threadId'].some((key) => event[key] !== initial[key]) ||
    (first.part === 0
      ? JSON.stringify(event) !== JSON.stringify(initial)
      : event.kind === 'process-start' || event.sequence <= 1)
  )
    throw fault('invalid');
  let seal = null;
  if (entries.length > 1 && entries.at(-1)?.seal) {
    seal = entries.pop();
    if (
      !integer(seal.sequence) ||
      (seal.seal === 'next'
        ? !exactKeys(seal, 'seal,sequence,slot') || !slotNumber(seal.slot)
        : seal.seal !== 'terminal' || !exactKeys(seal, 'seal,sequence'))
    )
      throw fault('invalid');
  }
  const legacy = Buffer.from(
    `${JSON.stringify({ format: 'tuple-1', event: initial })}\n` +
      entries
        .slice(1)
        .map((tuple) => JSON.stringify(tuple))
        .join('\n') +
      (entries.length > 1 ? '\n' : ''),
  );
  const rows = [event, ...decodeLegacySlot(legacy).slice(1)];
  if (rows.some((row, index) => row.sequence !== event.sequence + index)) throw fault('invalid');
  if (seal && seal.sequence !== rows.at(-1).sequence + (seal.seal === 'next' ? 1 : 0)) {
    throw fault('invalid');
  }
  return { rows, frame: first, seal, physical, incomplete };
}

export function ownedDirectory(name = 'ci-artifact/sitemap-evidence/run') {
  const parts = name.split(/[\\/]/);
  if (
    parts.length !== 3 ||
    parts[0] !== 'ci-artifact' ||
    parts[1] !== 'sitemap-evidence' ||
    !/^(run|test-[A-Za-z0-9_-]+)$/.test(parts[2])
  ) {
    throw fault('invalid');
  }
  return makeDirectory(parts);
}

function makeDirectory(parts) {
  if (!parts.length || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
    throw fault('invalid');
  }
  let directory = repository;
  for (const part of parts) {
    directory = join(directory, part);
    try {
      mkdirSync(directory);
    } catch (error) {
      if (error.code !== 'EEXIST') throw fault('capture-failed');
    }
    if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) {
      throw fault('invalid');
    }
  }
  return directory;
}

function readOwned(path, maximum) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    throw fault(error.code === 'ENOENT' ? 'missing' : 'capture-failed');
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maximum) throw fault('invalid');
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function errorCode(error) {
  return code(error?.code) ? error.code : 'other';
}

export function clock() {
  return { monoNs: process.hrtime.bigint().toString(), wallMs: Date.now() };
}

export function notifyCaptureFailure() {
  try {
    writeSync(2, 'SITEMAP_EVIDENCE_CAPTURE_FAILED\n');
    return 'notified';
  } catch {
    // A failed diagnostic sink must not throw into the HTTP/error path.
    return 'notification-unavailable';
  }
}

export function createWriter(directory, scope) {
  if (!scopes.includes(scope)) throw fault('invalid');
  function reserve() {
    for (let slot = 0; slot < limits.slots; slot++) {
      try {
        return { fd: openSync(join(directory, `slot-${slot}.ndjson`), 'wx', 0o600), slot };
      } catch (error) {
        if (error.code !== 'EEXIST') throw fault('capture-failed');
      }
    }
    try {
      const marker = openSync(join(directory, 'overflow'), 'wx', 0o600);
      closeSync(marker);
    } catch (error) {
      if (error.code !== 'EEXIST') throw fault('capture-failed');
    }
    throw fault('truncated', 'slots');
  }
  const first = reserve();
  let fd = first.fd;
  let reservedSlot = first.slot;
  let part = 0;
  let previous = null;
  let digest = createHash('sha256');
  let bytes = 0;
  let records = 0;
  let sequence = 0;
  let failed = false;
  let closed = false;
  let initial;
  function write(buffer) {
    if (closed) throw fault('capture-failed');
    if (bytes + buffer.length > limits.bytes || records >= limits.records) {
      throw fault('truncated', bytes + buffer.length > limits.bytes ? 'bytes' : 'records');
    }
    let written = 0;
    while (written < buffer.length) {
      const count = writeSync(fd, buffer, written, buffer.length - written);
      if (count === 0) throw fault('capture-failed');
      digest.update(buffer.subarray(written, written + count));
      written += count;
    }
    bytes += buffer.length;
    records++;
  }
  const frame = (value) => Buffer.from(`${JSON.stringify(value)}\n`);
  function continuePart() {
    const next = reserve();
    let prior;
    try {
      write(frame({ seal: 'next', slot: next.slot, sequence: sequence + 1 }));
      prior = { slot: reservedSlot, digest: digest.copy().digest('hex') };
      closeSync(fd);
    } catch (error) {
      closeSync(next.fd);
      throw error;
    }
    fd = next.fd;
    reservedSlot = next.slot;
    part++;
    previous = prior;
    bytes = 0;
    records = 0;
    digest = createHash('sha256');
    return true;
  }
  function append(kind, fields = {}, terminal = false, observed = clock()) {
    if (failed && !terminal) return;
    if (
      !Object.hasOwn(shapes, kind) ||
      Object.keys(fields).some((key) => !Object.hasOwn(shapes[kind], key))
    ) {
      throw fault('invalid');
    }
    const worker = process.env.TEST_WORKER_INDEX;
    const event = validateEvent({
      schema: 1,
      scope,
      pid: process.pid,
      ppid: process.ppid,
      threadId,
      workerIndex: worker !== undefined && /^\d+$/.test(worker) ? Number(worker) : null,
      sequence: sequence + 1,
      monoNs: observed.monoNs,
      wallMs: observed.wallMs,
      kind,
      ...fields,
    });
    if (!initial && kind !== 'process-start') throw fault('invalid');
    let buffer =
      records === 0
        ? frame({
            format: 'part-1',
            stream: first.slot,
            part,
            previous,
            initial: initial ?? event,
            event,
          })
        : encodeSlotRecord(event, initial);
    if (
      !terminal &&
      (records >= limits.records - 2 || bytes + buffer.length > limits.bytes - 1024)
    ) {
      try {
        if (continuePart()) {
          buffer = frame({ format: 'part-1', stream: first.slot, part, previous, initial, event });
          write(buffer);
          sequence++;
          return;
        }
      } catch (error) {
        fail(error.evidenceCode ?? 'capture-failed', error.hitLimit ?? null);
        return;
      }
      fail('truncated', records >= limits.records - 2 ? 'records' : 'bytes');
      return;
    }
    write(buffer);
    if (!initial) initial = event;
    sequence++;
  }
  function fail(reason, hitLimit = null) {
    if (failed) return;
    failed = true;
    const persistFailure = () => {
      try {
        writeFileSync(
          join(directory, `fault-${reservedSlot}.json`),
          JSON.stringify({ schema: 1, scope, fault: 'capture-failed' }),
          { flag: 'wx', mode: 0o600 },
        );
      } catch (error) {
        if (error.code !== 'EEXIST') notifyCaptureFailure();
      }
    };
    if (reason === 'capture-failed') persistFailure();
    try {
      append('capture-fault', { fault: reason, hitLimit }, true);
    } catch {
      persistFailure();
    }
  }
  return {
    get failed() {
      return failed;
    },
    append,
    fail,
    close() {
      if (closed) throw fault('capture-failed');
      write(frame({ seal: 'terminal', sequence }));
      closeSync(fd);
      closed = true;
    },
  };
}

const socketKey = (event) => `${event.pid}:${event.threadId}:${event.socketId}`;
const requestKey = (event) => `${event.pid}:${event.threadId}:${event.requestId}`;
const processKey = (event) => `${event.pid}:${event.threadId}`;

export function inspectCapture(directory, scope) {
  if (!scopes.includes(scope)) throw fault('invalid');
  const names = readdirSync(directory);
  let chainFailure = names.includes('overflow') ? fault('truncated', 'slots') : null;
  if (
    names.some((name) => !/^(slot-\d+\.ndjson|fault-\d+\.json|controls\.json|overflow)$/.test(name))
  ) {
    throw fault('invalid');
  }
  const slots = names.filter((name) => /^slot-\d+\.ndjson$/.test(name)).sort();
  if (!slots.length) throw fault('missing');
  if (slots.length > limits.slots) throw fault('truncated', 'slots');
  const all = [];
  const identities = new Set();
  const slotPopulations = [];
  const parts = new Map();
  const localFinalizationUnknown = [];
  let bytes = 0;
  const markers = names.filter((name) => /^fault-\d+\.json$/.test(name));
  if (markers.length > limits.slots) throw fault('truncated', 'metadata');
  const metadataBytes = names
    .filter((name) => name === 'controls.json' || /^fault-\d+\.json$/.test(name))
    .reduce((total, name) => total + lstatSync(join(directory, name)).size, 0);
  if (metadataBytes > limits.metadata) throw fault('truncated', 'metadata');
  for (const name of markers) {
    let marker;
    try {
      marker = JSON.parse(readOwned(join(directory, name), 512).toString('utf8'));
    } catch {
      throw fault('invalid');
    }
    if (
      !marker ||
      Object.keys(marker).sort().join(',') !== 'fault,schema,scope' ||
      marker.schema !== 1 ||
      !scopes.includes(marker.scope) ||
      marker.fault !== 'capture-failed'
    ) {
      throw fault('invalid');
    }
    if (marker.scope === scope) chainFailure = fault('capture-failed');
  }
  for (const name of slots) {
    const buffer = readOwned(join(directory, name), limits.bytes);
    bytes += buffer.length;
    const slot = Number(name.match(/^slot-(\d+)\.ndjson$/)[1]);
    if (!slotNumber(slot) || name !== `slot-${slot}.ndjson` || parts.has(slot))
      throw fault('invalid');
    let decoded;
    try {
      decoded = readPart(buffer);
    } catch (error) {
      if (!(error instanceof EvidenceFault)) throw error;
      chainFailure ??= error;
      continue;
    }
    const { rows, physical, frame: header } = decoded;
    if (decoded.incomplete) chainFailure ??= fault('incomplete-chain');
    if (physical > limits.records) throw fault('truncated', 'records');
    parts.set(slot, {
      ...decoded,
      slot,
      digest: createHash('sha256').update(buffer).digest('hex'),
    });
    slotPopulations.push({
      pid: rows[0].pid,
      threadId: rows[0].threadId,
      scope: rows[0].scope,
      bytes: buffer.length,
      records: physical,
      logicalEvents: rows.length,
      stream: header?.stream ?? slot,
      part: header?.part ?? 0,
      hitLimit: rows.find((event) => event.kind === 'capture-fault')?.hitLimit ?? null,
    });
  }
  const visited = new Set();
  for (const root of parts.values()) {
    if (root.frame && root.frame.part !== 0) continue;
    const initial = root.frame?.initial ?? root.rows[0];
    if (initial.kind !== 'process-start' || initial.sequence !== 1) throw fault('invalid');
    if (identities.has(processKey(initial))) {
      if (chainFailure) continue;
      throw fault('invalid');
    }
    identities.add(processKey(initial));
    let current = root;
    let expected = 1;
    let ordinal = 0;
    let starts = 0;
    let readiness = 0;
    let ownExited = false;
    while (current) {
      if (visited.has(current.slot)) {
        chainFailure ??= fault('incomplete-chain');
        break;
      }
      const header = current.frame;
      if (
        header &&
        (header.stream !== root.slot ||
          header.part !== ordinal ||
          JSON.stringify(header.initial) !== JSON.stringify(initial))
      ) {
        chainFailure ??= fault('incomplete-chain');
        break;
      }
      if (
        current.rows.some(
          (event, index) =>
            event.sequence !== expected + index ||
            processKey(event) !== processKey(initial) ||
            event.scope !== initial.scope,
        )
      ) {
        chainFailure ??= fault('invalid');
        break;
      }
      starts += current.rows.filter((event) => event.kind === 'process-start').length;
      readiness += current.rows.filter((event) => event.kind === 'process-ready').length;
      if (starts !== 1 || readiness > 1) {
        chainFailure ??= fault('invalid');
        break;
      }
      visited.add(current.slot);
      all.push(...current.rows);
      ownExited ||= current.rows.some((event) => event.kind === 'process-exit');
      expected += current.rows.length;
      if (current.seal?.seal === 'next') {
        const next = parts.get(current.seal.slot);
        if (
          !next?.frame ||
          next.frame.previous?.slot !== current.slot ||
          next.frame.previous.digest !== current.digest ||
          current.seal.sequence !== expected
        ) {
          if (!chainFailure || chainFailure.evidenceCode === 'invalid')
            chainFailure = fault('incomplete-chain');
          break;
        }
        current = next;
        ordinal++;
      } else {
        if (header && !current.seal) {
          if (ownExited) {
            chainFailure ??= fault('incomplete-chain');
          } else if (initial.scope === scope) {
            localFinalizationUnknown.push({
              pid: initial.pid,
              threadId: initial.threadId,
              stream: root.slot,
            });
          }
        }
        current = null;
      }
    }
  }
  if ([...parts.keys()].some((slot) => !visited.has(slot)))
    chainFailure ??= fault('incomplete-chain');
  const events = all.filter((event) => event.scope === scope);
  const failed = events.find((event) => event.kind === 'capture-fault');
  const ready = new Set(events.filter((event) => event.kind === 'process-ready').map(processKey));
  const starts = new Map(
    events
      .filter((event) => event.kind === 'process-start')
      .map((event) => [processKey(event), event]),
  );
  const initializedWorkers = new Set();
  for (const event of events) {
    if (
      event.workerIndex !== null &&
      event.threadId === 0 &&
      ready.has(processKey(event)) &&
      starts.get(processKey(event))?.workerIndex === null
    ) {
      initializedWorkers.add(event.workerIndex);
    }
  }
  const relevantActors = new Map();
  for (const event of events) {
    if (
      event.kind === 'request-socket' ||
      event.kind === 'server-request' ||
      (event.kind === 'socket-open' && event.side === 'server')
    ) {
      relevantActors.set(processKey(event), { pid: event.pid, threadId: event.threadId });
    }
  }
  const opens = events.filter((event) => event.kind === 'socket-open');
  const clients = opens.filter((event) => event.side === 'client');
  const selectedSockets = new Set(clients.map(socketKey));
  const selectedRequests = new Set(
    events.filter((event) => event.kind === 'request-socket').map(requestKey),
  );
  const servers = new Set();
  const earliest = (rows) =>
    rows.reduce(
      (chosen, event) => (!chosen || BigInt(event.monoNs) < BigInt(chosen.monoNs) ? event : chosen),
      undefined,
    );
  const endFor = (opened) => {
    const closed = earliest(
      events.filter(
        (event) => event.kind === 'socket-close' && socketKey(event) === socketKey(opened),
      ),
    );
    if (closed) return closed;
    return earliest(
      events.filter(
        (event) =>
          (event.kind === 'process-exit' && processKey(event) === processKey(opened)) ||
          (event.kind === 'child-exit' && event.childPid === opened.pid),
      ),
    );
  };
  for (const client of clients) {
    const clientEnd = endFor(client);
    const candidates = opens.filter((server) => {
      if (
        server.side !== 'server' ||
        server.family !== client.family ||
        server.servicePort !== client.servicePort ||
        server.clientPort !== client.clientPort
      )
        return false;
      const serverEnd = endFor(server);
      return (
        clientEnd &&
        serverEnd &&
        BigInt(server.monoNs) <= BigInt(clientEnd.monoNs) &&
        BigInt(client.monoNs) <= BigInt(serverEnd.monoNs)
      );
    });
    if (candidates.length === 1) {
      const serverKey = socketKey(candidates[0]);
      selectedSockets.add(serverKey);
      servers.add(serverKey);
      const assigned = events.filter(
        (event) => event.kind === 'request-socket' && socketKey(event) === socketKey(client),
      );
      for (const arrived of events.filter(
        (event) => event.kind === 'server-request' && socketKey(event) === serverKey,
      )) {
        const matching = assigned.filter((sent) => {
          if (sent.sitemapOrdinal !== arrived.sitemapOrdinal) return false;
          const created = events.find(
            (event) => event.kind === 'request-created' && requestKey(event) === requestKey(sent),
          );
          const closed = events.find(
            (event) => event.kind === 'request-close' && requestKey(event) === requestKey(sent),
          );
          return (
            created &&
            BigInt(created.monoNs) <= BigInt(arrived.monoNs) &&
            (!closed || BigInt(arrived.monoNs) <= BigInt(closed.monoNs))
          );
        });
        if (matching.length === 1) selectedRequests.add(requestKey(arrived));
      }
    }
  }
  const relevantProcesses = new Set(
    events
      .filter(
        (event) =>
          ('socketId' in event && selectedSockets.has(socketKey(event))) ||
          ('requestId' in event && selectedRequests.has(requestKey(event))),
      )
      .map((event) => event.pid),
  );
  for (const event of events) {
    if (event.kind === 'child-exit' && relevantProcesses.has(event.childPid)) {
      relevantProcesses.add(event.pid);
    }
  }
  const selected = events.filter((event) => {
    if ('socketId' in event && !selectedSockets.has(socketKey(event))) return false;
    if ('requestId' in event) return selectedRequests.has(requestKey(event));
    if (event.kind.startsWith('child-')) return relevantProcesses.has(event.childPid);
    return relevantProcesses.has(event.pid);
  });
  const output = Buffer.from(
    selected.map((event) => JSON.stringify(event)).join('\n') + (selected.length ? '\n' : ''),
  );
  if (output.length > limits.selected) throw fault('truncated', 'selected');
  const capture = {
    events: selected,
    output,
    producerCoverage: {
      initializedWorkers: [...initializedWorkers].sort((a, b) => a - b),
      unreadyActors: [...relevantActors]
        .filter(([key]) => !ready.has(key))
        .map(([, actor]) => actor),
      unsupportedThreads: [...relevantActors.values()].filter((actor) => actor.threadId !== 0),
      localFinalizationUnknown,
    },
    population: {
      slots: slots.length,
      slotPopulations,
      transientBytes: bytes,
      metadataBytes,
      transientEvents: all.length,
      transientPhysicalRecords: slotPopulations.reduce((total, entry) => total + entry.records, 0),
      decodedParts: parts.size,
      streams: identities.size,
      scopedEvents: events.length,
      selectedBytes: output.length,
      selectedEvents: selected.length,
      localFinalizationUnknown,
      clientSockets: clients.length,
      correlatedServerSockets: servers.size,
      requestObjects: selectedRequests.size,
      clientRequests: selected.filter((event) => event.kind === 'request-socket').length,
      serverArrivals: selected.filter((event) => event.kind === 'server-request').length,
    },
  };
  if (failed) {
    const error = fault(failed.fault, failed.hitLimit);
    error.capture = capture;
    throw error;
  }
  if (chainFailure) {
    chainFailure.capture = capture;
    throw chainFailure;
  }
  return capture;
}

const defaultPreload = join(repository, 'scripts', 'sitemap-evidence-preload.mjs');

function runProbe(mode, enabled, root, preloader) {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(preloader).href,
      join(repository, 'scripts', 'sitemap-evidence-probe.mjs'),
      mode,
    ],
    {
      cwd: repository,
      env: {
        ...process.env,
        SITEMAP_EVIDENCE: enabled ? '1' : '0',
        SITEMAP_EVIDENCE_ROOT: relative(repository, root),
        SITEMAP_EVIDENCE_SCOPE: mode,
        SITEMAP_CANARY: 'sitemap-canary-environment',
        E2E_PORT: '0',
      },
      encoding: 'utf8',
      maxBuffer: limits.metadata,
      timeout: 20_000,
    },
  );
  if (result.error) throw fault('capture-failed');
  if (result.signal || result.status !== 0) throw fault('control-failed');
  let outcome;
  try {
    outcome = JSON.parse(result.stdout);
  } catch {
    throw fault('control-failed');
  }
  if (
    Object.keys(outcome).sort().join(',') !==
      'childExit,childSignal,errorCode,requests,statusCode' ||
    !integer(outcome.requests) ||
    !nullable(integer)(outcome.statusCode) ||
    !nullable(integer)(outcome.childExit) ||
    !signal(outcome.childSignal) ||
    !(outcome.errorCode === null || code(outcome.errorCode)) ||
    result.stdout.includes('sitemap-canary-') ||
    result.stderr.includes('sitemap-canary-')
  )
    throw fault('control-failed');
  return outcome;
}

export function runControls(root, preloader = defaultPreload) {
  if (
    preloader !== defaultPreload &&
    !preloader.startsWith(join(repository, 'ci-artifact') + sep)
  ) {
    throw fault('invalid');
  }
  const results = Object.fromEntries(scenarios.map((name) => [name, 'not-run']));
  let controlFault = null;
  const persist = (flag = 'w') =>
    writeFileSync(
      join(root, 'controls.json'),
      JSON.stringify({ schema: 1, results, fault: controlFault }),
      { flag, mode: 0o600 },
    );
  persist('wx');
  for (const mode of scenarios) {
    try {
      const off = runProbe(mode, false, root, preloader);
      const on = runProbe(mode, true, root, preloader);
      if (JSON.stringify(off) !== JSON.stringify(on)) throw fault('control-failed');
      if (mode === 'unverified') {
        try {
          inspectCapture(root, mode);
        } catch (error) {
          if (error.evidenceCode !== 'target-unverified') throw error;
          results[mode] = 'passed';
          persist();
          continue;
        }
        throw fault('control-failed');
      }
      const capture = inspectCapture(root, mode);
      if (capture.output.includes('sitemap-canary-')) throw fault('control-failed');
      const has = (kind) => capture.events.some((event) => event.kind === kind);
      if (
        !has('request-created') ||
        !has('request-socket') ||
        !has('socket-open') ||
        !has('process-ready')
      ) {
        throw fault('wiring-failed');
      }
      if (
        ['normal', 'reuse', 'privacy', 'process', 'signal'].includes(mode) &&
        (!has('request-start') ||
          !has('request-finish') ||
          !has('client-response') ||
          !has('server-request') ||
          !has('server-response') ||
          !has('response-end') ||
          on.statusCode !== 200 ||
          on.requests !== (mode === 'reuse' ? 2 : mode === 'privacy' ? 3 : 1))
      ) {
        throw fault('unsupported');
      }
      if (
        mode === 'reuse' &&
        !capture.events.some(
          (event) => event.kind === 'request-socket' && event.reusedSocket === true,
        )
      ) {
        throw fault('unsupported');
      }
      if (!has('listening')) throw fault('unsupported');
      if (
        ['reset', 'no-arrival', 'unhandled'].includes(mode) &&
        (!has('request-error') || on.errorCode !== 'ECONNRESET')
      )
        throw fault('control-failed');
      if (mode === 'reset' && !has('server-request')) throw fault('wiring-failed');
      if (
        ['no-arrival', 'unhandled'].includes(mode) &&
        (has('server-request') || !capture.population.correlatedServerSockets)
      )
        throw fault('wiring-failed');
      if (mode === 'unhandled' && (on.childExit !== 1 || !has('socket-error')))
        throw fault('control-failed');
      if (['process', 'signal'].includes(mode) && !has('child-exit')) throw fault('wiring-failed');
      if (['process', 'signal'].includes(mode)) {
        const servers = new Set(
          capture.events.filter((event) => event.kind === 'listening').map((event) => event.pid),
        );
        const exits = capture.events.filter(
          (event) => event.kind === 'child-exit' && servers.has(event.childPid),
        );
        const expectedCode = mode === 'process' ? 7 : null;
        const expectedSignal = mode === 'signal' ? 'SIGTERM' : null;
        if (
          exits.length !== 1 ||
          exits[0].exitCode !== expectedCode ||
          exits[0].signal !== expectedSignal
        ) {
          throw fault('lifecycle-mismatch');
        }
      }
      results[mode] = 'passed';
      persist();
    } catch (error) {
      results[mode] = 'failed';
      controlFault = error instanceof EvidenceFault ? error.evidenceCode : 'capture-failed';
      persist();
      error.evidenceScenario = mode;
      throw error;
    }
  }
  return results;
}

function expectedWorkers(report) {
  if (!report || !Array.isArray(report.suites)) throw fault('invalid');
  const workers = new Set();
  let unassigned = 0;
  const walk = (suite) => {
    if (
      !suite ||
      (Object.hasOwn(suite, 'specs') && !Array.isArray(suite.specs)) ||
      (Object.hasOwn(suite, 'suites') && !Array.isArray(suite.suites))
    ) {
      throw fault('invalid');
    }
    for (const spec of suite.specs ?? []) {
      if (!Array.isArray(spec.tests) || !spec.tests.length) throw fault('invalid');
      for (const test of spec.tests) {
        if (!Array.isArray(test.results)) throw fault('invalid');
        if (!test.results.length) unassigned++;
        for (const result of test.results) {
          if (!Number.isSafeInteger(result.workerIndex) || result.workerIndex < -1) {
            throw fault('unsupported');
          }
          if (result.workerIndex === -1) unassigned++;
          else workers.add(result.workerIndex);
        }
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites) walk(suite);
  if (!workers.size) throw fault('missing-producer');
  return { workers: [...workers].sort((a, b) => a - b), unassigned };
}

export function retain(
  root,
  destination = join(repository, 'playwright-report', 'sitemap-evidence'),
  reportFile = join(repository, 'playwright-report', 'results.json'),
) {
  const summary = {
    schema: 1,
    state: 'missing',
    audience: 'existing-public-repository-actions-readers',
    retention: 'existing-uploader-unchanged',
    storage: 'append-only-parts-1-lossless-tuples-1',
    runtime: { node: process.versions.node.split('.').map(Number), playwright: null },
    limits,
    unknowns: [
      'exact-idle-age',
      'kernel-reset-origin',
      'local-finalization-unobserved-even-with-parent-exit',
      'unrelated-wrapper-initialization',
      'undiscovered-thread-or-server-replacement',
      'unobserved-concurrent-service-producer',
      'fault-delivery-if-all-sinks-unavailable',
    ],
  };
  let output = Buffer.alloc(0);
  let exitCode = 1;
  try {
    const installed = createRequire(import.meta.url)('@playwright/test/package.json').version;
    if (typeof installed !== 'string') throw fault('unsupported');
    summary.runtime.playwright = installed.split('.').map(Number);
    if (!version(summary.runtime.playwright)) throw fault('unsupported');
    const slots = readdirSync(root).filter((name) => /^slot-\d+\.ndjson$/.test(name));
    summary.population = {
      slots: slots.length,
      transientBytes: slots.reduce((total, name) => total + lstatSync(join(root, name)).size, 0),
      transientEvents: null,
      selectedBytes: 0,
      selectedEvents: 0,
    };
    const controlBytes = readOwned(join(root, 'controls.json'), limits.metadata);
    let controls;
    try {
      controls = JSON.parse(controlBytes.toString('utf8'));
    } catch {
      throw fault('invalid');
    }
    if (
      !controls ||
      Object.keys(controls).sort().join(',') !== 'fault,results,schema' ||
      controls.schema !== 1 ||
      !controls.results ||
      Object.keys(controls.results).length !== scenarios.length ||
      !scenarios.every((name) =>
        ['passed', 'failed', 'not-run'].includes(controls.results[name]),
      ) ||
      !(controls.fault === null || faults.includes(controls.fault))
    ) {
      throw fault('invalid');
    }
    summary.controls = controls.results;
    if (controls.fault !== null) throw fault(controls.fault);
    if (!scenarios.every((name) => controls.results[name] === 'passed')) {
      throw fault('control-failed');
    }
    const capture = inspectCapture(root, 'suite');
    summary.population = capture.population;
    output = capture.output;
    const reportBytes = readOwned(reportFile, limits.slots * limits.bytes);
    let report;
    try {
      report = JSON.parse(reportBytes.toString('utf8'));
    } catch {
      throw fault('invalid');
    }
    const expected = expectedWorkers(report);
    const observed = capture.producerCoverage.initializedWorkers;
    const missing = expected.workers.filter((index) => !observed.includes(index));
    summary.workerCoverage = {
      expected: expected.workers,
      initialized: observed,
      missing,
      unassignedResults: expected.unassigned,
      unreadyActors: capture.producerCoverage.unreadyActors,
      unsupportedThreads: capture.producerCoverage.unsupportedThreads,
      scope: 'pinned-api-main-thread-workers-and-observed-service-actors',
    };
    if (capture.producerCoverage.unsupportedThreads.length) throw fault('unsupported');
    if (missing.length || capture.producerCoverage.unreadyActors.length || expected.unassigned) {
      throw fault('missing-producer');
    }
    if (
      !capture.events.some(
        (event) => event.kind === 'client-response' && event.statusCode === 200,
      ) ||
      !capture.events.some(
        (event) => event.kind === 'server-response' && event.statusCode === 200,
      ) ||
      !capture.events.some((event) => event.kind === 'request-socket' && event.workerIndex !== null)
    ) {
      throw fault('wiring-failed');
    }
    summary.support = {
      requiredPublications: 'observed-in-controls-and-suite',
      exactIdleAge: 'unavailable',
      missingProcessExits: 'unknown',
      absentServerArrivals: 'unknown',
    };
    summary.state = 'captured';
    exitCode = 0;
  } catch (error) {
    summary.state = faults.includes(error.evidenceCode) ? error.evidenceCode : 'capture-failed';
    summary.hitLimit = limitNames.includes(error.hitLimit) ? error.hitLimit : null;
    if (error instanceof EvidenceFault && error.capture) {
      summary.population = error.capture.population;
      output = error.capture.output;
    }
  }
  makeDirectory(relative(repository, destination).split(sep));
  summary.selectedSha256 = createHash('sha256').update(output).digest('hex');
  const metadata = Buffer.from(`${JSON.stringify(summary, null, 2)}\n`);
  if (metadata.length > limits.metadata) throw fault('truncated');
  writeFileSync(join(destination, 'events.ndjson'), output, { flag: 'wx' });
  writeFileSync(join(destination, 'summary.json'), metadata, { flag: 'wx' });
  console.log(
    `Sitemap evidence: ${summary.state}; events=${summary.population?.selectedEvents ?? 0}; bytes=${output.length}.`,
  );
  return exitCode;
}

export function main(mode) {
  const root = ownedDirectory(process.env.SITEMAP_EVIDENCE_ROOT);
  if (mode === 'prepare') {
    if (readdirSync(root).length) throw fault('invalid');
    return 0;
  }
  if (mode === 'controls') {
    runControls(root);
    console.log(`Sitemap evidence: ${scenarios.length} synthetic controls passed.`);
    return 0;
  }
  if (mode === 'retain') {
    const destination = basename(root).startsWith('test-') ? join(root, 'published') : undefined;
    const report = basename(root).startsWith('test-')
      ? join(root, '..', `${basename(root)}-results.json`)
      : undefined;
    return retain(root, destination, report);
  }
  throw fault('invalid');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main(process.argv[2]);
  } catch (error) {
    const scenario = scenarios.includes(error.evidenceScenario) ? error.evidenceScenario : 'suite';
    console.error(
      `Sitemap evidence: ${faults.includes(error.evidenceCode) ? error.evidenceCode : 'capture-failed'}; scenario=${scenario}.`,
    );
    process.exitCode = 1;
  }
}
