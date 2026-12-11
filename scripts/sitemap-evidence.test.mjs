// @vitest-environment node
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  chmodSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createWriter,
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
  }
}
function execute(root, enabled, imported = preload, mode = 'normal') {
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
  it('proves real API transport normal/reset/reuse/non-arrival/lifetime/error/privacy controls', () => {
    temporary((root) => {
      const controls = runControls(root);
      expect(Object.values(controls).every((state) => state === 'passed')).toBe(true);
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
      const baseline = JSON.parse(readFileSync(path, 'utf8'));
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
    temporary((root) => {
      const writer = createWriter(root, 'suite');
      writer.append('process-start', { node: [24, 22, 3] });
      for (let index = 0; index < limits.records + 1; index++)
        writer.append('request-created', { requestId: index });
      writer.close();
      const path = join(root, readdirSync(root)[0]);
      expect(statSync(path).size).toBeLessThanOrEqual(limits.bytes);
      const lines = readFileSync(path, 'utf8').trimEnd().split('\n').map(JSON.parse);
      expect(lines.length).toBeLessThanOrEqual(limits.records);
      expect(lines.at(-1)).toMatchObject({ kind: 'capture-fault', fault: 'truncated' });
      expect(refusal(() => inspectCapture(root, 'suite'))).toBe('truncated');
    });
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
        const events = readdirSync(root).flatMap((name) =>
          readFileSync(join(root, name), 'utf8')
            .trimEnd()
            .split('\n')
            .map((line) => JSON.parse(line)),
        );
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
      const rows = readFileSync(path, 'utf8')
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line))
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
      const event = JSON.parse(readFileSync(path, 'utf8'));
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
      expect(retain(root, destination)).toBe(1);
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
});
