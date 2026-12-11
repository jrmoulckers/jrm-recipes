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
  let fd;
  let reservedSlot;
  for (let slot = 0; slot < limits.slots; slot++) {
    try {
      fd = openSync(join(directory, `slot-${slot}.ndjson`), 'wx', 0o600);
      reservedSlot = slot;
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw fault('capture-failed');
    }
  }
  if (fd === undefined) {
    try {
      const marker = openSync(join(directory, 'overflow'), 'wx', 0o600);
      closeSync(marker);
    } catch (error) {
      if (error.code !== 'EEXIST') throw fault('capture-failed');
    }
    throw fault('truncated', 'slots');
  }
  let bytes = 0;
  let records = 0;
  let failed = false;
  let initial;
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
      sequence: records + 1,
      monoNs: observed.monoNs,
      wallMs: observed.wallMs,
      kind,
      ...fields,
    });
    const buffer = encodeSlotRecord(event, initial);
    if (
      !terminal &&
      (records >= limits.records - 1 || bytes + buffer.length > limits.bytes - 1024)
    ) {
      fail('truncated', records >= limits.records - 1 ? 'records' : 'bytes');
      return;
    }
    if (bytes + buffer.length > limits.bytes || records >= limits.records) throw fault('truncated');
    let written = 0;
    while (written < buffer.length) {
      const count = writeSync(fd, buffer, written, buffer.length - written);
      if (count === 0) throw fault('capture-failed');
      written += count;
    }
    bytes += buffer.length;
    if (!initial) initial = event;
    records++;
  }
  function fail(reason, hitLimit = null) {
    if (failed) return;
    failed = true;
    try {
      append('capture-fault', { fault: reason, hitLimit }, true);
    } catch {
      try {
        writeFileSync(
          join(directory, `fault-${reservedSlot}.json`),
          JSON.stringify({ schema: 1, scope, fault: 'capture-failed' }),
          { flag: 'wx', mode: 0o600 },
        );
      } catch {
        notifyCaptureFailure();
      }
    }
  }
  return {
    get failed() {
      return failed;
    },
    append,
    fail,
    close() {
      closeSync(fd);
    },
  };
}

const socketKey = (event) => `${event.pid}:${event.threadId}:${event.socketId}`;
const requestKey = (event) => `${event.pid}:${event.threadId}:${event.requestId}`;
const processKey = (event) => `${event.pid}:${event.threadId}`;

export function inspectCapture(directory, scope) {
  if (!scopes.includes(scope)) throw fault('invalid');
  const names = readdirSync(directory);
  if (names.includes('overflow')) throw fault('truncated', 'slots');
  if (names.some((name) => !/^(slot-\d+\.ndjson|fault-\d+\.json|controls\.json)$/.test(name))) {
    throw fault('invalid');
  }
  const slots = names.filter((name) => /^slot-\d+\.ndjson$/.test(name)).sort();
  if (!slots.length) throw fault('missing');
  if (slots.length > limits.slots) throw fault('truncated', 'slots');
  const all = [];
  const identities = new Set();
  const slotPopulations = [];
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
    if (marker.scope === scope) throw fault('capture-failed');
  }
  for (const name of slots) {
    const buffer = readOwned(join(directory, name), limits.bytes);
    bytes += buffer.length;
    if (!buffer.length || buffer.at(-1) !== 10) throw fault('invalid');
    const rows = decodeSlot(buffer);
    if (rows.length > limits.records) throw fault('truncated');
    if (
      rows[0].kind !== 'process-start' ||
      identities.has(processKey(rows[0])) ||
      rows.some(
        (event, index) =>
          event.sequence !== index + 1 ||
          processKey(event) !== processKey(rows[0]) ||
          event.scope !== rows[0].scope,
      )
    ) {
      throw fault('invalid');
    }
    identities.add(processKey(rows[0]));
    slotPopulations.push({
      pid: rows[0].pid,
      threadId: rows[0].threadId,
      scope: rows[0].scope,
      bytes: buffer.length,
      records: rows.length,
      hitLimit: rows.find((event) => event.kind === 'capture-fault')?.hitLimit ?? null,
    });
    all.push(...rows);
  }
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
    },
    population: {
      slots: slots.length,
      slotPopulations,
      transientBytes: bytes,
      metadataBytes,
      transientEvents: all.length,
      scopedEvents: events.length,
      selectedBytes: output.length,
      selectedEvents: selected.length,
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
    storage: 'lossless-tuples-1-with-explicit-sequence-and-clocks',
    runtime: { node: process.versions.node.split('.').map(Number), playwright: null },
    limits,
    unknowns: [
      'exact-idle-age',
      'kernel-reset-origin',
      'unobserved-process-termination',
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
