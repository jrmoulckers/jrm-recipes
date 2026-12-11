// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  chmodSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createWriter,
  decodeSlot,
  encodeSlotRecord,
  inspectCapture,
  limits,
  ownedDirectory,
  retain,
  runControls,
  scenarios,
  validateEvent,
} from './sitemap-evidence.mjs';

const preload = resolve('scripts/sitemap-evidence-preload.mjs');
const probe = resolve('scripts/sitemap-evidence-probe.mjs');
function withoutContinuations(source) {
  const anchor = 'if (continuePart()) {';
  expect(source.split(anchor)).toHaveLength(2);
  return source.replace(anchor, 'if (false) {');
}
function rawEvents(root) {
  return readdirSync(root)
    .filter((name) => /^slot-\d+\.ndjson$/.test(name))
    .flatMap((name) => decodeSlot(readFileSync(join(root, name))));
}

function refusal(run, context = 'evidence') {
  try {
    run();
  } catch (error) {
    if (typeof error.evidenceCode !== 'string') throw error;
    return error.evidenceCode;
  }
  throw new Error(`Expected a named evidence refusal: ${context}`);
}

function temporary(run) {
  const base = ownedDirectory();
  const root = mkdtempSync(join(resolve(base, '..'), 'test-'));
  try {
    return run(root);
  } finally {
    for (const name of readdirSync(root)) {
      if (name === 'published') {
        for (const file of ['summary.json', 'events.ndjson']) unlinkSync(join(root, name, file));
        rmdirSync(join(root, name));
      } else {
        unlinkSync(join(root, name));
      }
    }
    rmdirSync(root);
    const report = join(root, '..', `${basename(root)}-results.json`);
    if (existsSync(report)) unlinkSync(report);
  }
}
function execute(root, enabled, imported = preload, mode = 'normal', extra = {}) {
  const result = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(imported).href, probe, mode],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        SITEMAP_EVIDENCE: enabled ? '1' : '0',
        SITEMAP_EVIDENCE_ROOT: relative(process.cwd(), root),
        SITEMAP_EVIDENCE_SCOPE: 'normal',
        E2E_PORT: '0',
        ...extra,
      },
      encoding: 'utf8',
      maxBuffer: limits.metadata,
      timeout: 20_000,
    },
  );
  expect(result.error, 'synthetic process must start').toBeUndefined();
  expect(result.signal, 'synthetic process must complete').toBeNull();
  expect(result.status, 'synthetic process must pass without exposing its output').toBe(0);
  return JSON.parse(result.stdout);
}

describe('bounded sitemap evidence', () => {
  it('validates committed chains, missing tails, PID reuse and local-finalization unknowns', () => {
    temporary((root) => {
      const writer = createWriter(root, 'suite');
      writer.append('process-start', { node: [24, 22, 3] });
      writer.append('process-ready');
      for (let id = 1; id <= 3000; id++) {
        writer.append('socket-open', {
          socketId: id,
          side: 'server',
          family: 'ipv4',
          servicePort: 3000,
          clientPort: 20000 + id,
        });
        writer.append('socket-end', { socketId: id });
        writer.append('socket-close', { socketId: id, hadError: false });
      }
      writer.append('process-exit', { exitCode: 0 });
      writer.close();
      const files = readdirSync(root).sort(
        (a, b) =>
          decodeSlot(readFileSync(join(root, a)))[0].sequence -
          decodeSlot(readFileSync(join(root, b)))[0].sequence,
      );
      expect(files.length).toBeGreaterThan(1);
      const snapshot = new Map(files.map((name) => [name, readFileSync(join(root, name))]));
      const restore = () => {
        for (const name of readdirSync(root)) unlinkSync(join(root, name));
        for (const [name, bytes] of snapshot) writeFileSync(join(root, name), bytes);
      };
      const edit = (name, change) => {
        const rows = readFileSync(join(root, name), 'utf8')
          .trimEnd()
          .split('\n')
          .map((line) => JSON.parse(line));
        change(rows);
        writeFileSync(join(root, name), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
      };
      const baseline = inspectCapture(root, 'suite');
      expect(baseline.population.scopedEvents).toBe(9003);
      expect(baseline.population.localFinalizationUnknown).toEqual([]);
      for (const missing of [files[1], files.at(-1)]) {
        unlinkSync(join(root, missing));
        expect(refusal(() => inspectCapture(root, 'suite'))).toBe('incomplete-chain');
        restore();
      }
      edit(files[1], (rows) => {
        rows[0].previous.digest = '0'.repeat(64);
      });
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('incomplete-chain');
      restore();
      edit(files[0], (rows) => {
        rows.at(-1).slot = Number(files[0].match(/\d+/)[0]);
      });
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('incomplete-chain');
      restore();
      writeFileSync(join(root, 'slot-63.ndjson'), snapshot.get(files[1]));
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('incomplete-chain');
      restore();
      writeFileSync(join(root, 'slot-63.ndjson'), '');
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('incomplete-chain');
      restore();
      writeFileSync(join(root, files.at(-1)), '{"format":"part-1"');
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('incomplete-chain');
      restore();
      writeFileSync(
        join(root, files.at(-1)),
        Buffer.concat([snapshot.get(files.at(-1)), Buffer.from('{"partial":')]),
      );
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('incomplete-chain');
      restore();
      edit(files.at(-1), (rows) => {
        rows.pop();
      });
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('incomplete-chain');
      restore();
      edit(files.at(-1), (rows) => {
        rows.pop();
        rows.pop();
      });
      const first = decodeSlot(snapshot.get(files[0]))[0];
      const parent = { ...first, pid: first.pid + 100000, kind: 'process-start' };
      writeFileSync(
        join(root, 'slot-63.ndjson'),
        JSON.stringify(parent) +
          '\n' +
          JSON.stringify({
            ...parent,
            sequence: 2,
            kind: 'child-exit',
            childPid: first.pid,
            exitCode: null,
            signal: 'SIGTERM',
            node: undefined,
          }) +
          '\n',
      );
      expect(inspectCapture(root, 'suite').population.localFinalizationUnknown).toEqual([
        { pid: first.pid, threadId: first.threadId, stream: Number(files[0].match(/\d+/)[0]) },
      ]);
      restore();
      const duplicate = createWriter(root, 'suite');
      duplicate.append('process-start', { node: [24, 22, 3] });
      duplicate.close();
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('invalid');
    });
  });

  it('keeps continuation faults sticky and reports global exhaustion rather than overwriting parts', () => {
    temporary((root) => {
      const writer = createWriter(root, 'suite');
      writer.append('process-start', { node: [24, 22, 3] });
      for (let index = 0; index < 6000; index++)
        writer.append('request-created', { requestId: index });
      expect(readdirSync(root).length).toBeGreaterThan(1);
      writer.fail('capture-failed');
      const before = readdirSync(root).length;
      writer.append('request-created', { requestId: 99999 });
      writer.close();
      expect(readdirSync(root)).toHaveLength(before);
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('capture-failed');
    });
    temporary((root) => {
      const writer = createWriter(root, 'suite');
      writer.append('process-start', { node: [24, 22, 3] });
      const initial = rawEvents(root)[0];
      for (let slot = 1; slot < limits.slots; slot++)
        writeFileSync(
          join(root, `slot-${slot}.ndjson`),
          JSON.stringify({ ...initial, pid: 1000000 + slot }) + '\n',
        );
      for (let index = 0; index < 6000; index++)
        writer.append('request-created', { requestId: index });
      writer.close();
      expect(readdirSync(root).filter((name) => /^slot-/.test(name))).toHaveLength(64);
      expect(
        rawEvents(root).some((row) => row.kind === 'capture-fault' && row.hitLimit === 'slots'),
      ).toBe(true);
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('truncated');
    });
  });

  it('refuses actual reservation/seal/header failures while retaining the written logical prefix', () => {
    const mutations = [
      [
        "write(frame({ seal: 'next', slot: next.slot, sequence: sequence + 1 }));",
        "throw fault('capture-failed');",
      ],
      ['if (continuePart()) {', "if (continuePart()) { throw fault('capture-failed');"],
    ];
    for (const [anchor, replacement] of mutations)
      temporary((root) => {
        const source = readFileSync(resolve('scripts/sitemap-evidence.mjs'), 'utf8');
        expect(source.split(anchor)).toHaveLength(2);
        const file = join(resolve(root, '..'), `${basename(root)}-boundary.mjs`);
        writeFileSync(file, source.replace(anchor, replacement), { flag: 'wx' });
        const code = `import {createWriter} from ${JSON.stringify(pathToFileURL(file).href)};
        const writer=createWriter(${JSON.stringify(root)},'suite');
        writer.append('process-start',{node:[24,22,3]});
        for(let index=0;index<6000;index++)writer.append('request-created',{requestId:index});
        writer.close();`;
        try {
          const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
            encoding: 'utf8',
            maxBuffer: limits.metadata,
            timeout: 20_000,
          });
          expect(result.error).toBeUndefined();
          expect(result.status).toBe(0);
          try {
            inspectCapture(root, 'suite');
            throw new Error('Boundary fault was not refused');
          } catch (error) {
            expect(error.evidenceCode).toBe('capture-failed');
            expect(error.capture.population.scopedEvents).toBeGreaterThan(1);
          }
        } finally {
          unlinkSync(file);
        }
      });
  });

  it('preserves known capture-failed after real short writes of successor headers and seals', () => {
    for (const stage of ['header', 'seal', 'control'])
      temporary((root) => {
        const source = readFileSync(resolve('scripts/sitemap-evidence.mjs'), 'utf8');
        const anchor = 'const repository =';
        expect(source.split(anchor)).toHaveLength(2);
        expect(source.split('  writeSync,')).toHaveLength(2);
        const injection = `let shortened=false; let failNext=false;
        function writeSync(fd,buffer,offset,length) {
          if(failNext) { failNext=false; throw Error('Synthetic partial-write failure'); }
          const text=buffer.toString('utf8');
          const selected=${JSON.stringify(stage)}==='header'
            ? text.startsWith('{"format":"part-1"') && text.includes('"part":1')
            : ${JSON.stringify(stage)}==='seal' && text.startsWith('{"seal":"next"');
          if(!shortened && selected) {
            shortened=true; failNext=true; return actualWriteSync(fd,buffer,offset,7);
          }
          return actualWriteSync(fd,buffer,offset,length);
        }
        ${anchor}`;
        const file = join(resolve(root, '..'), `${basename(root)}-short-write.mjs`);
        writeFileSync(
          file,
          source
            .replace('  writeSync,', '  writeSync as actualWriteSync,')
            .replace(anchor, injection),
          { flag: 'wx' },
        );
        const code = `import {createWriter} from ${JSON.stringify(pathToFileURL(file).href)};
        const writer=createWriter(${JSON.stringify(root)},'suite');
        writer.append('process-start',{node:[24,22,3]});
        for(let index=0;index<6000;index++)writer.append('request-created',{requestId:index});
        writer.close();`;
        try {
          const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
            encoding: 'utf8',
            maxBuffer: limits.metadata,
            timeout: 20_000,
          });
          expect(result.error).toBeUndefined();
          expect(result.status).toBe(0);
          const markers = readdirSync(root).filter((name) => /^fault-/.test(name));
          if (stage === 'control') {
            expect(markers).toHaveLength(0);
            expect(inspectCapture(root, 'suite').population.scopedEvents).toBe(6001);
          } else {
            expect(markers).toHaveLength(1);
            expect(JSON.parse(readFileSync(join(root, markers[0]), 'utf8')).fault).toBe(
              'capture-failed',
            );
            expect(refusal(() => inspectCapture(root, 'suite'))).toBe('capture-failed');
            expect(readdirSync(root).filter((name) => /^slot-/.test(name)).length).toBeGreaterThan(
              1,
            );
          }
        } finally {
          unlinkSync(file);
        }
      });
  });

  it('continues one real hot-server BYTE stream and selects its earliest and post-boundary sentinels', () => {
    for (const dropAfterResponse of [false, true]) {
      temporary((root) =>
        temporary((oldRoot) => {
          const base = join(resolve(root, '..'), basename(root));
          const old = `${base}-old.mjs`;
          const adapter = `${base}-adapter.mjs`;
          const imported = `${base}-preload.mjs`;
          const expectedPrefix = `${base}-expected-`;
          const expectedFiles = [];
          const core = pathToFileURL(resolve('scripts/sitemap-evidence.mjs')).href;
          writeFileSync(
            old,
            withoutContinuations(readFileSync(resolve('scripts/sitemap-evidence.mjs'), 'utf8')),
            { flag: 'wx' },
          );
          writeFileSync(
            adapter,
            `export * from ${JSON.stringify(core)};
        import * as real from ${JSON.stringify(core)};
        import * as old from ${JSON.stringify(pathToFileURL(old).href)};
        import { openSync, writeSync, closeSync } from 'node:fs';
        import { threadId } from 'node:worker_threads';
        export function createWriter(root, scope) {
          const a = real.createWriter(root, scope);
          const b = old.createWriter(real.ownedDirectory(process.env.SITEMAP_EVIDENCE_COMPARE_ROOT), scope);
          const fd = openSync(${JSON.stringify(expectedPrefix)} + process.pid + '.ndjson', 'wx');
          let sequence = 0;
          let bytes = 0;
          return {
            get failed() { return a.failed; },
            append(kind, fields, terminal = false, observed = real.clock()) {
              const event = real.validateEvent({schema:1,scope,pid:process.pid,ppid:process.ppid,
                threadId,workerIndex:process.env.TEST_WORKER_INDEX===undefined?null:Number(process.env.TEST_WORKER_INDEX),
                sequence:++sequence,monoNs:observed.monoNs,wallMs:observed.wallMs,kind,...fields});
              const buffer = Buffer.from(JSON.stringify(event)+'\\n');
              if(sequence>=4096 || bytes+buffer.length>2*1024*1024) throw Error('Expected transcript bound');
              let offset=0;
              while(offset<buffer.length) {
                const count=writeSync(fd,buffer,offset,buffer.length-offset);
                if(!count)throw Error('Expected transcript write failed');
                offset+=count;
              }
              bytes+=buffer.length;
              if (!(${JSON.stringify(dropAfterResponse)} && kind==='server-response' && fields.requestId===742))
                a.append(kind, fields, terminal, observed);
              b.append(kind, fields, terminal, observed);
            },
            fail(...args) { a.fail(...args); b.fail(...args); },
            close() { closeSync(fd); a.close(); b.close(); }
          };
        }`,
            { flag: 'wx' },
          );
          writeFileSync(
            imported,
            readFileSync(preload, 'utf8').replace(
              "'./sitemap-evidence.mjs'",
              JSON.stringify(pathToFileURL(adapter).href),
            ),
            { flag: 'wx' },
          );
          try {
            expect(
              execute(root, false, imported, 'server-bytes', {
                SITEMAP_EVIDENCE_COMPARE_ROOT: relative(process.cwd(), oldRoot),
              }).requests,
            ).toBe(742);
            const capture = inspectCapture(root, 'normal');
            const rows = rawEvents(root);
            const servers = [
              ...new Set(rows.filter((row) => row.kind === 'server-request').map((row) => row.pid)),
            ];
            expect(servers).toHaveLength(1);
            const server = servers[0];
            const stream = rows
              .filter((row) => row.pid === server)
              .sort((a, b) => a.sequence - b.sequence);
            expectedFiles.push(
              ...readdirSync(resolve(root, '..'))
                .filter((name) => name.startsWith(basename(expectedPrefix)))
                .map((name) => join(resolve(root, '..'), name)),
            );
            expect(expectedFiles).toHaveLength(2);
            const expected = readFileSync(expectedPrefix + server + '.ndjson', 'utf8')
              .trimEnd()
              .split('\n')
              .map((line) => JSON.parse(line));
            const digest = (value) =>
              createHash('sha256').update(JSON.stringify(value)).digest('hex');
            console.log(
              JSON.stringify({
                control: 'full-hot-server-transcript',
                droppedAfterResponse: dropAfterResponse,
                expectedEvents: expected.length,
                actualEvents: stream.length,
                expectedSha256: digest(expected),
                actualSha256: digest(stream),
              }),
            );
            const assertComplete = () => {
              expect(stream, 'full hot-server observation transcript').toEqual(expected);
              expect(digest(stream), 'full hot-server observation digest').toBe(digest(expected));
            };
            const oldRows = rawEvents(oldRoot).filter((row) => row.pid === server);
            expect(oldRows.at(-1)).toMatchObject({
              kind: 'capture-fault',
              fault: 'truncated',
              hitLimit: 'bytes',
            });
            expect(oldRows.length).toBeLessThan(4096);
            expect(stream.slice(0, oldRows.length - 1)).toEqual(oldRows.slice(0, -1));
            if (dropAfterResponse) {
              expect(stream.every((row, index) => row.sequence === index + 1)).toBe(true);
              expect(stream.filter((row) => row.kind === 'server-response')).toHaveLength(741);
              const missing = expected.find(
                (row) => row.kind === 'server-response' && row.requestId === 742,
              );
              const first = readdirSync(root)
                .filter((name) => /^slot-/.test(name))
                .map((name) => decodeSlot(readFileSync(join(root, name))))
                .find((part) => part[0].pid === server && part[0].sequence === 1);
              expect(missing.sequence).toBeGreaterThan(first.at(-1).sequence);
              expect(() => assertComplete()).toThrow('full hot-server observation transcript');
              return;
            }
            assertComplete();
            expect(stream.length).toBeLessThan(4096);
            expect(stream.filter((row) => row.kind === 'server-request')).toHaveLength(742);
            for (const kind of ['server-response', 'socket-open', 'socket-close']) {
              expect(stream.filter((row) => row.kind === kind)).toHaveLength(742);
            }
            let live = 0;
            let peak = 0;
            for (const row of stream) {
              if (row.kind === 'socket-open') live++;
              if (row.kind === 'socket-close') live--;
              peak = Math.max(peak, live);
            }
            expect(live).toBe(0);
            expect(peak).toBe(1);
            let expectedLive = 0;
            let expectedPeak = 0;
            for (const row of expected) {
              if (row.kind === 'socket-open') expectedLive++;
              if (row.kind === 'socket-close') expectedLive--;
              expectedPeak = Math.max(expectedPeak, expectedLive);
            }
            expect(expectedLive).toBe(0);
            expect(expectedPeak).toBe(1);
            expect(oldRows.at(-1)).toMatchObject({
              kind: 'capture-fault',
              fault: 'truncated',
              hitLimit: 'bytes',
            });
            expect(oldRows.length).toBeLessThan(4096);
            expect(stream.slice(0, oldRows.length - 1)).toEqual(oldRows.slice(0, -1));
            expect(refusal(() => inspectCapture(oldRoot, 'normal'))).toBe('truncated');
            const parts = readdirSync(root)
              .filter((name) => /^slot-\d+\.ndjson$/.test(name))
              .map((name) => ({ bytes: readFileSync(join(root, name)), name }))
              .filter((part) => decodeSlot(part.bytes)[0].pid === server)
              .sort((a, b) => decodeSlot(a.bytes)[0].sequence - decodeSlot(b.bytes)[0].sequence);
            expect(parts.length).toBeGreaterThan(1);
            const firstHeader = parts[0].bytes.toString().split('\n')[0];
            const oldEncodedBytes =
              Buffer.byteLength(firstHeader + '\n') +
              stream
                .slice(1)
                .reduce((total, row) => total + encodeSlotRecord(row, stream[0]).length, 0) +
              Buffer.byteLength(
                JSON.stringify({ seal: 'terminal', sequence: stream.at(-1).sequence }) + '\n',
              );
            expect(oldEncodedBytes).toBeGreaterThan(limits.bytes);
            expect(
              Number(parts[1].name.match(/\d+/)[0]) - Number(parts[0].name.match(/\d+/)[0]),
            ).toBeGreaterThan(1);
            expect(parts.reduce((total, part) => total + part.bytes.length, 0)).toBeGreaterThan(
              limits.bytes,
            );
            for (const part of parts) {
              expect(part.bytes.length).toBeLessThanOrEqual(limits.bytes);
              expect(part.bytes.toString().trimEnd().split('\n').length).toBeLessThanOrEqual(
                limits.records,
              );
            }
            const selected = capture.events.filter(
              (row) => row.pid === server && row.kind === 'server-request',
            );
            expect(selected.map((row) => row.requestId)).toEqual([1, 742]);
            expect(capture.events.filter((row) => row.kind === 'request-socket')).toHaveLength(2);
            const firstPartLast = decodeSlot(parts[0].bytes).at(-1).sequence;
            expect(selected[0].sequence).toBeLessThan(firstPartLast);
            expect(selected[1].sequence).toBeGreaterThan(firstPartLast);
            expect(digest(stream.slice(0, oldRows.length - 1))).toBe(digest(oldRows.slice(0, -1)));
            console.log(
              JSON.stringify({
                hotServerLogicalEvents: stream.length,
                hotServerParts: parts.length,
                oldByteBoundary: oldRows.length,
                oldEncodedBytes,
                completeObservationSha256: digest(expected),
                selectedBeforeAfter: selected.length,
                peakLiveSockets: peak,
              }),
            );
          } finally {
            for (const file of [imported, adapter, old]) unlinkSync(file);
            if (!expectedFiles.length)
              expectedFiles.push(
                ...readdirSync(resolve(root, '..'))
                  .filter((name) => name.startsWith(basename(expectedPrefix)))
                  .map((name) => join(resolve(root, '..'), name)),
              );
            for (const file of expectedFiles) unlinkSync(file);
          }
        }),
      );
    }
  }, 30_000);
  it('losslessly encodes dynamic worker/parent identities, clocks and explicit sequence', () => {
    const initial = {
      schema: 1,
      scope: 'suite',
      pid: 10,
      ppid: 1,
      threadId: 0,
      workerIndex: null,
      sequence: 1,
      monoNs: '100',
      wallMs: 1000,
      kind: 'process-start',
      node: [24, 22, 3],
    };
    const later = {
      ...initial,
      ppid: 2,
      workerIndex: 7,
      sequence: 2,
      monoNs: '99',
      wallMs: 998,
      kind: 'request-socket',
      requestId: 11,
      socketId: 12,
      sitemapOrdinal: 3,
      reusedSocket: true,
    };
    delete later.node;
    const first = encodeSlotRecord(initial);
    const second = encodeSlotRecord(later, initial);
    expect(decodeSlot(Buffer.concat([first, second]))).toEqual([initial, later]);
    expect(
      decodeSlot(Buffer.from(`${JSON.stringify(initial)}\n${JSON.stringify(later)}\n`)),
    ).toEqual([initial, later]);
    const corrupted = JSON.parse(second.toString('utf8'));
    corrupted.push('sitemap-canary-extra-field');
    expect(() =>
      decodeSlot(Buffer.concat([first, Buffer.from(`${JSON.stringify(corrupted)}\n`)])),
    ).toThrow();
    expect(() => encodeSlotRecord({ ...later, pid: 20 }, initial)).toThrow();
    const skipped = { ...later, sequence: 17 };
    const incomplete = Buffer.concat([first, encodeSlotRecord(skipped, initial)]);
    expect(decodeSlot(incomplete)[1].sequence).toBe(17);
    temporary((root) => {
      writeFileSync(join(root, 'slot-0.ndjson'), incomplete);
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('invalid');
    });
  });

  it('fits a fixed 500-socket lifecycle replay while a serialization-only legacy mutant exhausts bytes', () => {
    temporary((root) => {
      const source = withoutContinuations(
        readFileSync(resolve('scripts/sitemap-evidence.mjs'), 'utf8'),
      );
      const start = source.indexOf('export function encodeSlotRecord(');
      const end = source.indexOf('export function decodeSlot(', start);
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      const legacy = `export function encodeSlotRecord(event) {
        return Buffer.from(JSON.stringify(validateEvent(event)) + '\\n');
      }\n`;
      const file = join(resolve(root, '..'), `${basename(root)}-encoder-mutant.mjs`);
      const baseline = join(resolve(root, '..'), `${basename(root)}-bounded.mjs`);
      writeFileSync(baseline, source, { flag: 'wx' });
      const oldCodec = (source.slice(0, start) + legacy + source.slice(end)).replace(
        'for (const tuple of encoded.slice(1)) {',
        'for (const tuple of encoded.slice(1)) { if (!Array.isArray(tuple)) { rows.push(validateEvent(tuple)); continue; }',
      );
      writeFileSync(file, oldCodec, { flag: 'wx' });
      const run = (module, directory) => {
        const code = `import * as api from ${JSON.stringify(pathToFileURL(module).href)};
          import { readFileSync, readdirSync } from 'node:fs';
          import { join } from 'node:path';
          const root = ${JSON.stringify(directory)};
          const writer = api.createWriter(root, 'suite');
          writer.append('process-start', { node: process.versions.node.split('.').map(Number) });
          for (let socketId = 1; socketId <= 500; socketId++) {
            writer.append('socket-open', { socketId, side: 'server', family: 'ipv4',
              servicePort: 3000, clientPort: 20000 + socketId });
            writer.append('socket-end', { socketId });
            writer.append('socket-close', { socketId, hadError: false });
          }
          writer.append('process-exit', { exitCode: 0 });
          writer.close();
          let state = 'complete';
          try { api.inspectCapture(root, 'suite'); } catch (error) {
            if (error.evidenceCode !== 'truncated' || error.hitLimit !== 'bytes') throw error;
            state = 'truncated';
          }
          const slots = readdirSync(root).filter(name => /^slot-\\d+\\.ndjson$/.test(name));
          if (slots.length !== 1) throw Error('Expected one saturation slot');
          const bytes = readFileSync(join(root, slots[0]));
          const rows = api.decodeSlot(bytes);
          console.log(JSON.stringify({ state, bytes: bytes.length, records: rows.length,
            sockets: rows.filter(row => row.kind === 'socket-open').length }));`;
        const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
          encoding: 'utf8',
          maxBuffer: limits.metadata,
          timeout: 20_000,
          env: { ...process.env, SITEMAP_EVIDENCE: '0' },
        });
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
        expect(result.status).toBe(0);
        return JSON.parse(result.stdout);
      };
      try {
        const compact = run(baseline, root);
        expect(compact.state).toBe('complete');
        expect(compact.records).toBe(1502);
        expect(compact.sockets).toBe(500);
        expect(compact.bytes).toBeLessThan(limits.bytes - 1024);
        for (const name of readdirSync(root)) unlinkSync(join(root, name));
        const flat = run(file, root);
        expect(flat.state).toBe('truncated');
        expect(flat.records).toBeLessThan(1502);
        expect(flat.bytes).toBeLessThanOrEqual(limits.bytes);
      } finally {
        unlinkSync(file);
        unlinkSync(baseline);
      }
    });
  }, 20_000);

  it('retains the same 2252-record lifecycle replay that the record-quota-only 2048 mutant truncates', () => {
    temporary((root) => {
      temporary((oldRoot) => {
        const source = readFileSync(resolve('scripts/sitemap-evidence.mjs'), 'utf8');
        const anchor = '  records: 4096,';
        expect(source.split(anchor)).toHaveLength(2);
        const mutant = join(resolve(root, '..'), `${basename(root)}-quota-mutant.mjs`);
        writeFileSync(mutant, withoutContinuations(source.replace(anchor, '  records: 2048,')), {
          flag: 'wx',
        });
        const code = `import * as actual from ${JSON.stringify(pathToFileURL(resolve('scripts/sitemap-evidence.mjs')).href)};
          import * as old from ${JSON.stringify(pathToFileURL(mutant).href)};
          import assert from 'node:assert/strict';
          import { readFileSync, readdirSync } from 'node:fs';
          import { join } from 'node:path';
          const replay = (api, root) => {
            const writer = api.createWriter(root, 'suite');
            let sequence = 0;
            const emit = (kind, fields) => {
              sequence++;
              writer.append(kind, fields, false, {
                monoNs: String(900000000000000000n + BigInt(sequence)),
                wallMs: 1700000000000 + sequence,
              });
            };
            emit('process-start', { node: process.versions.node.split('.').map(Number) });
            for (let socketId = 1; socketId <= 750; socketId++) {
              emit('socket-open', { socketId, side: 'server', family: 'ipv4',
                servicePort: 3000, clientPort: 20000 + socketId });
              emit('socket-end', { socketId });
              emit('socket-close', { socketId, hadError: false });
            }
            emit('process-exit', { exitCode: 0 });
            writer.close();
            let state = 'complete';
            try { api.inspectCapture(root, 'suite'); } catch (error) {
              assert.equal(error.evidenceCode, 'truncated');
              assert.equal(error.hitLimit, 'records');
              state = 'truncated';
            }
            const names = readdirSync(root);
            assert.deepEqual(names, ['slot-0.ndjson']);
            const buffer = readFileSync(join(root, names[0]));
            return { state, rows: api.decodeSlot(buffer), bytes: buffer.length };
          };
          const full = replay(actual, ${JSON.stringify(root)});
          const prefix = replay(old, ${JSON.stringify(oldRoot)});
          assert.equal(full.state, 'complete');
          assert.equal(prefix.state, 'truncated');
          assert.equal(full.rows.length, 2252);
          assert.equal(prefix.rows.length, 2047);
          assert.deepEqual(prefix.rows.slice(0, -1), full.rows.slice(0, prefix.rows.length - 1));
          assert.deepEqual(prefix.rows.at(-1), {
            ...prefix.rows.at(-1), kind: 'capture-fault', fault: 'truncated', hitLimit: 'records',
          });
          const ids = Array.from({ length: 750 }, (_, index) => index + 1);
          assert.deepEqual(full.rows.filter(row => row.kind === 'socket-open').map(row => row.socketId), ids);
          assert.deepEqual(full.rows.filter(row => row.kind === 'socket-close').map(row => row.socketId), ids);
          const live = new Set();
          let peak = 0;
          for (const row of full.rows) {
            if (row.kind === 'socket-open') live.add(row.socketId);
            if (row.kind === 'socket-close') live.delete(row.socketId);
            peak = Math.max(peak, live.size);
          }
          assert.equal(live.size, 0);
          assert.equal(peak, 1);
          console.log(JSON.stringify({ records: full.rows.length, oldRecords: prefix.rows.length,
            bytes: full.bytes, oldBytes: prefix.bytes, peakSocketRecords: peak, samePrefix: true }));`;
        try {
          const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
            encoding: 'utf8',
            maxBuffer: limits.metadata,
            timeout: 20_000,
            env: { ...process.env, SITEMAP_EVIDENCE: '0' },
          });
          expect(result.error).toBeUndefined();
          expect(result.signal).toBeNull();
          expect(result.status).toBe(0);
          const proof = JSON.parse(result.stdout);
          expect(proof.records).toBe(2252);
          expect(proof.oldRecords).toBe(2047);
          expect(proof.samePrefix).toBe(true);
          expect(proof.peakSocketRecords).toBeLessThanOrEqual(limits.sockets);
          expect(proof.bytes).toBeLessThan(limits.bytes - 1024);
          expect(proof.oldBytes).toBeLessThan(limits.bytes - 1024);
        } finally {
          unlinkSync(mutant);
        }
      });
    });
  }, 20_000);

  it('refuses one actual uninitialized worker alongside a valid worker and server', () => {
    temporary((root) => {
      expect(execute(root, false, preload, 'worker-init').requests).toBe(2);
      const report = JSON.parse(
        readFileSync(join(root, '..', `${basename(root)}-results.json`), 'utf8'),
      );
      const workers = new Set();
      const walk = (suite) => {
        for (const spec of suite.specs ?? []) {
          for (const test of spec.tests) {
            expect(test.results).toHaveLength(1);
            expect(test.results[0].status).toBe('passed');
            workers.add(test.results[0].workerIndex);
          }
        }
        for (const child of suite.suites ?? []) walk(child);
      };
      for (const suite of report.suites) walk(suite);
      expect(workers.size).toBe(2);
      const invoke = (file) => {
        const result = spawnSync(process.execPath, [file, 'retain'], {
          cwd: process.cwd(),
          env: {
            ...process.env,
            SITEMAP_EVIDENCE: '0',
            SITEMAP_EVIDENCE_ROOT: relative(process.cwd(), root),
          },
          encoding: 'utf8',
          maxBuffer: limits.metadata,
          timeout: 20_000,
        });
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
        const directory = join(root, 'published');
        return {
          status: result.status,
          summary: JSON.parse(readFileSync(join(directory, 'summary.json'), 'utf8')),
          events: readFileSync(join(directory, 'events.ndjson')),
        };
      };
      const clearPublication = () => {
        unlinkSync(join(root, 'published', 'summary.json'));
        unlinkSync(join(root, 'published', 'events.ndjson'));
        rmdirSync(join(root, 'published'));
      };
      const actual = invoke(resolve('scripts/sitemap-evidence.mjs'));
      expect(actual.status).toBe(1);
      expect(actual.summary.state).toBe('missing-producer');
      expect(actual.summary.workerCoverage.expected).toEqual([...workers].sort((a, b) => a - b));
      expect(actual.summary.workerCoverage.initialized).toHaveLength(1);
      expect(actual.summary.workerCoverage.missing).toHaveLength(1);
      expect(actual.summary.population.clientRequests).toBeGreaterThan(0);
      expect(actual.summary.population.serverArrivals).toBeGreaterThan(0);
      expect(actual.events.length).toBeGreaterThan(0);
      const digest = createHash('sha256').update(actual.events).digest('hex');
      clearPublication();
      const source = readFileSync(resolve('scripts/sitemap-evidence.mjs'), 'utf8');
      const frame = "const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');";
      expect(source.split(frame)).toHaveLength(2);
      const baseline = source.replace(
        frame,
        `const repository = ${JSON.stringify(process.cwd())};`,
      );
      const guard = /missing\.length\s*\|\|\s*/g;
      expect([...baseline.matchAll(guard)]).toHaveLength(1);
      const file = join(resolve(root, '..'), `${basename(root)}-retain.mjs`);
      writeFileSync(file, baseline, { flag: 'wx' });
      try {
        const control = invoke(file);
        expect(control.status).toBe(1);
        expect(control.summary.state).toBe('missing-producer');
        expect(createHash('sha256').update(control.events).digest('hex')).toBe(digest);
        clearPublication();
        writeFileSync(file, baseline.replace(guard, ''));
        const mutant = invoke(file);
        expect(mutant.status).toBe(0);
        expect(mutant.summary.state).toBe('captured');
        expect(mutant.summary.workerCoverage.missing).toHaveLength(1);
        expect(createHash('sha256').update(mutant.events).digest('hex')).toBe(digest);
      } finally {
        unlinkSync(file);
      }
    });
  }, 30_000);

  it('bounds server-only outstanding responses and releases finished and aborted responses', () => {
    for (const mode of ['server-cap', 'server-finish', 'server-close']) {
      temporary((root) => {
        const outcome = execute(root, false, preload, mode);
        const events = rawEvents(root);
        expect(events.some((event) => event.kind === 'request-created')).toBe(false);
        expect(events.filter((event) => event.kind === 'socket-open').length).toBeLessThanOrEqual(
          3,
        );
        expect(events.length).toBeLessThan(limits.records);
        for (const name of readdirSync(root)) {
          expect(statSync(join(root, name)).size).toBeLessThan(limits.bytes - 1024);
        }
        if (mode === 'server-cap') {
          expect(outcome.requests).toBe(258);
          expect(refusal(() => inspectCapture(root, 'normal'), mode)).toBe('truncated');
          expect(events.find((event) => event.kind === 'capture-fault')?.hitLimit).toBe('requests');
        } else {
          const expected = mode === 'server-close' ? 513 : 257;
          expect(outcome.requests).toBe(expected);
          expect(outcome.statusCode).toBe(200);
          expect(events.filter((event) => event.kind === 'server-request')).toHaveLength(expected);
          expect(events.some((event) => event.kind === 'capture-fault')).toBe(false);
          inspectCapture(root, 'normal');
        }
      });
    }
  }, 60_000);

  it('isolates removal of the server request cap without changing the client guard', () => {
    temporary((root) => {
      const source = readFileSync(preload, 'utf8').replace(
        "'./sitemap-evidence.mjs'",
        JSON.stringify(pathToFileURL(resolve('scripts/sitemap-evidence.mjs')).href),
      );
      const start = source.indexOf("channel('http.server.request.start'");
      const end = source.indexOf("channel('http.server.response.finish'", start);
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      const rule = "if (activeRequests >= limits.requests) throw fault('truncated', 'requests');";
      const block = source.slice(start, end);
      expect(block.split(rule)).toHaveLength(2);
      const mutated = source.slice(0, start) + block.replace(rule, '') + source.slice(end);
      expect(mutated.slice(0, start)).toBe(source.slice(0, start));
      expect(mutated.slice(0, start)).toContain(rule);
      const file = join(resolve(root, '..'), `${basename(root)}-server-mutant.mjs`);
      writeFileSync(file, mutated, { flag: 'wx' });
      try {
        expect(execute(root, false, file, 'server-cap').requests).toBe(258);
        inspectCapture(root, 'normal');
        const events = rawEvents(root);
        expect(events.filter((event) => event.kind === 'server-request')).toHaveLength(258);
        expect(events.some((event) => event.kind === 'capture-fault')).toBe(false);
      } finally {
        unlinkSync(file);
      }
    });
  }, 20_000);

  it('proves real API transport normal/reset/reuse/non-arrival/lifetime/error/privacy controls', () => {
    temporary((root) => {
      const controls = runControls(root);
      expect(Object.values(controls).every((state) => state === 'passed')).toBe(true);
      const slots = readdirSync(root).filter((name) => /^slot-\d+\.ndjson$/.test(name));
      expect(slots.length).toBeGreaterThan(0);
      for (const name of slots) {
        const first = readFileSync(join(root, name), 'utf8').split('\n')[0];
        expect(JSON.parse(first).format).toBe('part-1');
      }
      for (const name of readdirSync(root)) {
        expect(
          readFileSync(join(root, name)).includes('sitemap-canary-'),
          'no canary in transient capture',
        ).toBe(false);
      }
      const privacy = inspectCapture(root, 'privacy');
      expect(privacy.events.filter((event) => event.kind === 'request-created')).toHaveLength(1);
      expect(privacy.events.filter((event) => event.kind === 'server-request')).toHaveLength(1);
      expect(privacy.population.transientBytes).toBeLessThanOrEqual(limits.slots * limits.bytes);
      expect(privacy.output.length).toBeLessThanOrEqual(limits.selected);
    });
  }, 60_000);

  it('rejects missing activation and a removed public subscription by the observation assertion', () => {
    temporary((root) => {
      execute(root, false);
      expect(refusal(() => inspectCapture(root, 'normal'))).toBe('missing');
    });
    temporary((root) => {
      const source = readFileSync(preload, 'utf8');
      const anchor = "channel('http.client.request.created',";
      expect(source.split(anchor)).toHaveLength(2);
      const mutant = source
        .replace(
          "'./sitemap-evidence.mjs'",
          JSON.stringify(pathToFileURL(resolve('scripts/sitemap-evidence.mjs')).href),
        )
        .replace(anchor, "channel('sitemap.control.removed-publication',");
      expect(mutant).not.toBe(source);
      const path = join(root, 'mutant.mjs');
      writeFileSync(path, mutant);
      execute(root, true, path);
      unlinkSync(path);
      const capture = inspectCapture(root, 'normal');
      expect(capture.events.some((event) => event.kind === 'request-created')).toBe(false);
      expect(capture.population.clientSockets).toBe(0);
    });
    temporary((root) => {
      execute(root, true);
      expect(
        inspectCapture(root, 'normal').events.some((event) => event.kind === 'request-created'),
      ).toBe(true);
    });
  }, 60_000);

  it('refuses unknown/canary fields and preserves missing versus malformed input', () => {
    temporary((root) => {
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('missing');
      const writer = createWriter(root, 'suite');
      writer.append('process-start', { node: [24, 22, 3] });
      writer.close();
      const path = join(root, readdirSync(root)[0]);
      const baseline = decodeSlot(readFileSync(path))[0];
      expect(validateEvent(baseline)).toEqual(baseline);
      for (const corrupted of [
        { ...baseline, arbitrary: 'sitemap-canary-field' },
        { ...baseline, kind: 'sitemap-canary-kind' },
        { ...baseline, workerIndex: 'sitemap-canary-worker' },
      ]) {
        expect(() => validateEvent(corrupted)).toThrow();
        writeFileSync(path, `${JSON.stringify(corrupted)}\n`);
        expect(refusal(() => inspectCapture(root, 'suite'))).toBe('invalid');
      }
      writeFileSync(path, '{"schema":');
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('invalid');
    });
  });

  it('bounds actual bytes/records and refuses an exhausted process-slot population', () => {
    for (const mode of ['records', 'bytes']) {
      temporary((root) => {
        const file = join(resolve(root, '..'), `${basename(root)}-limit.mjs`);
        writeFileSync(
          file,
          withoutContinuations(readFileSync(resolve('scripts/sitemap-evidence.mjs'), 'utf8')),
          { flag: 'wx' },
        );
        const code = `import * as api from ${JSON.stringify(pathToFileURL(file).href)};
          const writer = api.createWriter(${JSON.stringify(root)}, 'suite');
          writer.append('process-start', { node: [24,22,3] }, false, { monoNs:'0',wallMs:0 });
          for(let index=0;index<=api.limits.records;index++) {
            if (${JSON.stringify(mode)} === 'records') writer.append('request-created',
              {requestId:index},false,{monoNs:String(index+1),wallMs:index+1});
            else writer.append('request-socket',{requestId:Number.MAX_SAFE_INTEGER,
              socketId:Number.MAX_SAFE_INTEGER,sitemapOrdinal:Number.MAX_SAFE_INTEGER,
              reusedSocket:false},false,{monoNs:'999999999999999999999999',wallMs:Number.MAX_SAFE_INTEGER});
          }
          writer.close();`;
        try {
          const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
            encoding: 'utf8',
            maxBuffer: limits.metadata,
            timeout: 20_000,
          });
          expect(result.error).toBeUndefined();
          expect(result.status).toBe(0);
          const path = join(root, 'slot-0.ndjson');
          const bytes = readFileSync(path);
          expect(bytes.length).toBeLessThanOrEqual(limits.bytes);
          const physical = bytes.toString().trimEnd().split('\n').length;
          if (mode === 'records') expect(physical).toBe(limits.records);
          else expect(physical).toBeLessThan(limits.records);
          const row = decodeSlot(bytes).at(-1);
          expect(row).toMatchObject({ kind: 'capture-fault', fault: 'truncated', hitLimit: mode });
          const { hitLimit, ...legacy } = row;
          expect(hitLimit).toBe(mode);
          expect(validateEvent(legacy).hitLimit).toBeNull();
          expect(() => validateEvent({ ...legacy, hitLimit: 'sitemap-canary-limit' })).toThrow();
          expect(refusal(() => inspectCapture(root, 'suite'))).toBe('truncated');
        } finally {
          unlinkSync(file);
        }
      });
    }
    temporary((root) => {
      for (let index = 0; index < limits.slots; index++) {
        const writer = createWriter(root, 'suite');
        writer.append('process-start', { node: [24, 22, 3] });
        writer.close();
      }
      expect(refusal(() => createWriter(root, 'suite'))).toBe('truncated');
      expect(readdirSync(root)).toContain('overflow');
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('truncated');
    });
  });

  it('exercises live socket/request/child bounds and reports unsupported or unwritable capture distinctly', () => {
    for (const mode of ['socket-cap', 'request-cap', 'child-cap', 'unsupported']) {
      temporary((root) => {
        execute(root, true, preload, mode);
        const reason = mode === 'unsupported' ? 'unsupported' : 'truncated';
        expect(refusal(() => inspectCapture(root, 'normal'), mode)).toBe(reason);
        const events = rawEvents(root);
        expect(
          events.some((event) => event.kind === 'capture-fault' && event.fault === reason),
        ).toBe(true);
        expect(events.length).toBeLessThan(limits.records);
      });
    }
    temporary((root) => {
      const off = execute(root, false);
      chmodSync(root, 0o500);
      try {
        expect(refusal(() => createWriter(root, 'suite'))).toBe('capture-failed');
        expect(execute(root, true)).toEqual(off);
        expect(refusal(() => inspectCapture(root, 'normal'))).toBe('missing');
      } finally {
        chmodSync(root, 0o700);
      }
    });
  }, 60_000);

  it('cannot publish malformed input as successful empty evidence', () => {
    temporary((root) => {
      const destination = join(root, 'published');
      expect(retain(root, destination)).toBe(1);
      const summary = JSON.parse(readFileSync(join(destination, 'summary.json'), 'utf8'));
      expect(summary.state).not.toBe('captured');
      expect(readFileSync(join(destination, 'events.ndjson'))).toHaveLength(0);
    });
    expect(() => ownedDirectory('../outside')).toThrow();
  });

  it('publishes server metadata only for a unique bounded connection, not an ambiguous tuple', () => {
    temporary((root) => {
      const writer = createWriter(root, 'suite');
      writer.append('process-start', { node: [24, 22, 3] });
      writer.append('socket-open', {
        socketId: 1,
        side: 'client',
        family: 'ipv4',
        servicePort: 3000,
        clientPort: 20000,
      });
      writer.append('request-created', { requestId: 1 });
      writer.append('request-socket', {
        requestId: 1,
        socketId: 1,
        sitemapOrdinal: 1,
        reusedSocket: false,
      });
      for (const socketId of [2, 3]) {
        writer.append('socket-open', {
          socketId,
          side: 'server',
          family: 'ipv4',
          servicePort: 3000,
          clientPort: 20000,
        });
      }
      writer.append('server-request', { requestId: 2, socketId: 2, sitemapOrdinal: 1 });
      for (const socketId of [1, 2, 3]) {
        writer.append('socket-close', { socketId, hadError: false });
      }
      writer.append('process-exit', { exitCode: 0 });
      writer.close();
      const ambiguous = inspectCapture(root, 'suite');
      expect(ambiguous.population.correlatedServerSockets).toBe(0);
      expect(ambiguous.events.some((event) => event.kind === 'server-request')).toBe(false);
      const path = join(root, readdirSync(root)[0]);
      const rows = decodeSlot(readFileSync(path))
        .filter((event) => event.socketId !== 3)
        .map((event, index) => ({ ...event, sequence: index + 1 }));
      writeFileSync(path, rows.map((event) => JSON.stringify(event)).join('\n') + '\n');
      const unique = inspectCapture(root, 'suite');
      expect(unique.population.correlatedServerSockets).toBe(1);
      expect(unique.events.some((event) => event.kind === 'server-request')).toBe(true);
    });
  });

  it('rejects a canary-bearing extra field through the actual retention entry point', () => {
    temporary((root) => {
      const writer = createWriter(root, 'suite');
      writer.append('process-start', { node: [24, 22, 3] });
      writer.close();
      const path = join(root, readdirSync(root)[0]);
      const event = decodeSlot(readFileSync(path))[0];
      event.unexpected = 'sitemap-canary-publication';
      writeFileSync(path, `${JSON.stringify(event)}\n`);
      writeFileSync(
        join(root, 'controls.json'),
        JSON.stringify({
          schema: 1,
          results: Object.fromEntries(scenarios.map((name) => [name, 'passed'])),
          fault: null,
        }),
      );
      const destination = join(root, 'published');
      const result = spawnSync(
        process.execPath,
        [resolve('scripts/sitemap-evidence.mjs'), 'retain'],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            SITEMAP_EVIDENCE: '0',
            SITEMAP_EVIDENCE_ROOT: relative(process.cwd(), root),
          },
          encoding: 'utf8',
          maxBuffer: limits.metadata,
          timeout: 20_000,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.status).toBe(1);
      expect(result.stdout.includes('Sitemap evidence: invalid;')).toBe(true);
      const summary = readFileSync(join(destination, 'summary.json'), 'utf8');
      expect(JSON.parse(summary).state).toBe('invalid');
      expect(summary.includes('sitemap-canary-')).toBe(false);
      expect(readFileSync(join(destination, 'events.ndjson'))).toHaveLength(0);
    });
  });

  it('cannot certify a valid prefix after its event sink fails, or join reused process identities', () => {
    temporary((root) => {
      expect(execute(root, false, preload, 'closed-stderr').statusCode).toBe(204);
    });
    temporary((root) => {
      const writer = createWriter(root, 'suite');
      writer.append('process-start', { node: [24, 22, 3] });
      writer.close();
      expect(() => writer.append('process-exit', { exitCode: 0 })).toThrow();
      writer.fail('capture-failed');
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('capture-failed');
    });
    temporary((root) => {
      for (let index = 0; index < 2; index++) {
        const writer = createWriter(root, 'suite');
        writer.append('process-start', { node: [24, 22, 3] });
        writer.close();
      }
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('invalid');
    });
  });

  it('uses the real socket close before a later parent exit across slots and reused ports', () => {
    temporary((root) => {
      const make = (pid, rows) =>
        rows.map(([kind, time, fields], index) => ({
          schema: 1,
          scope: 'suite',
          pid,
          ppid: 1,
          threadId: 0,
          workerIndex: pid === 30 ? 0 : null,
          sequence: index + 1,
          monoNs: String(time),
          wallMs: time,
          kind,
          ...fields,
        }));
      const open = (socketId, side) => ({
        socketId,
        side,
        family: 'ipv4',
        servicePort: 3000,
        clientPort: 20000,
      });
      const slots = [
        make(10, [
          ['process-start', 1, { node: [24, 22, 3] }],
          ['child-exit', 1000, { childPid: 20, exitCode: 0, signal: null }],
        ]),
        make(20, [
          ['process-start', 1, { node: [24, 22, 3] }],
          ['socket-open', 10, open(1, 'server')],
          ['socket-close', 20, { socketId: 1, hadError: false }],
          ['socket-open', 110, open(2, 'server')],
          ['server-request', 130, { requestId: 2, socketId: 2, sitemapOrdinal: 1 }],
          ['socket-close', 160, { socketId: 2, hadError: false }],
          ['process-exit', 900, { exitCode: 0 }],
        ]),
        make(30, [
          ['process-start', 1, { node: [24, 22, 3] }],
          ['socket-open', 100, open(1, 'client')],
          ['request-created', 115, { requestId: 1 }],
          [
            'request-socket',
            120,
            { requestId: 1, socketId: 1, sitemapOrdinal: 1, reusedSocket: false },
          ],
          ['request-close', 150, { requestId: 1 }],
          ['socket-close', 170, { socketId: 1, hadError: false }],
        ]),
      ];
      slots.forEach((rows, index) =>
        writeFileSync(
          join(root, `slot-${index}.ndjson`),
          rows.map((event) => JSON.stringify(event)).join('\n') + '\n',
        ),
      );
      const capture = inspectCapture(root, 'suite');
      expect(capture.population.correlatedServerSockets).toBe(1);
      expect(capture.population.serverArrivals).toBe(1);
      const serverSockets = capture.events.filter(
        (event) => event.kind === 'socket-open' && event.side === 'server',
      );
      expect(serverSockets.map((event) => event.socketId)).toEqual([2]);
      const source = readFileSync(resolve('scripts/sitemap-evidence.mjs'), 'utf8');
      const start = source.indexOf('  const endFor = (opened) =>');
      const end = source.indexOf('  for (const client of clients)', start);
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      const legacy = `  const endFor = (opened) => events.find(event =>
        (event.kind === 'socket-close' && socketKey(event) === socketKey(opened)) ||
        (event.kind === 'process-exit' && event.pid === opened.pid) ||
        (event.kind === 'child-exit' && event.childPid === opened.pid));
`;
      const good = join(resolve(root, '..'), `${basename(root)}-core.mjs`);
      const bad = join(resolve(root, '..'), `${basename(root)}-core-mutant.mjs`);
      const compare = (file) => {
        const code = `import { inspectCapture } from ${JSON.stringify(pathToFileURL(file).href)};
          import { createHash } from 'node:crypto';
          const value = inspectCapture(${JSON.stringify(root)}, 'suite');
          console.log(JSON.stringify({ sockets: value.population.correlatedServerSockets,
            arrivals: value.population.serverArrivals, clients: value.population.clientRequests,
            digest: createHash('sha256').update(value.output).digest('hex') }));`;
        const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
          encoding: 'utf8',
          maxBuffer: limits.metadata,
          timeout: 20_000,
          env: { ...process.env, SITEMAP_EVIDENCE: '0' },
        });
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
        expect(result.status).toBe(0);
        return JSON.parse(result.stdout);
      };
      writeFileSync(good, source, { flag: 'wx' });
      writeFileSync(bad, source.slice(0, start) + legacy + source.slice(end), { flag: 'wx' });
      try {
        const baseline = compare(good);
        expect(baseline.sockets).toBe(1);
        expect(baseline.arrivals).toBe(1);
        expect(baseline.clients).toBe(1);
        expect(baseline.digest).toBe(createHash('sha256').update(capture.output).digest('hex'));
        const mutant = compare(bad);
        expect(mutant.clients).toBe(1);
        expect(mutant.sockets).toBe(0);
        expect(mutant.arrivals).toBe(0);
        expect(mutant.digest).not.toBe(baseline.digest);
      } finally {
        unlinkSync(good);
        unlinkSync(bad);
      }
    });
  });

  it('rejects zeroed exit-7 and erased SIGTERM recordings through real transport controls', () => {
    const cases = [
      ['process', '          exitCode,', '          exitCode: 0,'],
      [
        'signal',
        "signal === null || ['SIGINT', 'SIGTERM', 'SIGKILL'].includes(signal) ? signal : 'other'",
        'null',
      ],
    ];
    for (const [mode, anchor, replacement] of cases) {
      temporary((root) => {
        const source = readFileSync(preload, 'utf8');
        expect(source.split(anchor)).toHaveLength(2);
        const mutant = source
          .replace(
            "'./sitemap-evidence.mjs'",
            JSON.stringify(pathToFileURL(resolve('scripts/sitemap-evidence.mjs')).href),
          )
          .replace(anchor, replacement);
        expect(mutant).not.toBe(source);
        const file = join(resolve(root, '..'), `${basename(root)}-mutant.mjs`);
        writeFileSync(file, mutant, { flag: 'wx' });
        try {
          expect(refusal(() => runControls(root, file), mode)).toBe('lifecycle-mismatch');
          const checkpoint = JSON.parse(readFileSync(join(root, 'controls.json'), 'utf8'));
          expect(checkpoint.results[mode]).toBe('failed');
          expect(checkpoint.fault).toBe('lifecycle-mismatch');
        } finally {
          unlinkSync(file);
        }
      });
    }
  }, 60_000);
});
