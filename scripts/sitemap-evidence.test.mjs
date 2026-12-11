// @vitest-environment node
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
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
  validateEvent,
} from './sitemap-evidence.mjs';

const preload = resolve('scripts/sitemap-evidence-preload.mjs');
const probe = resolve('scripts/sitemap-evidence-probe.mjs');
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
function execute(root, enabled, imported = preload) {
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(imported).href, probe, 'normal'], {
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
  });
  expect(result.error, 'synthetic process must start').toBeUndefined();
  expect(result.signal, 'synthetic process must complete').toBeNull();
  expect(result.status, 'synthetic process must pass without exposing its output').toBe(0);
}

describe('bounded sitemap evidence', () => {
  it('proves real API transport normal/reset/reuse/non-arrival/lifetime/error/privacy controls', () => {
    temporary((root) => {
      const controls = runControls(root);
      expect(Object.values(controls).every((state) => state === 'passed')).toBe(true);
      for (const name of readdirSync(root)) {
        expect(readFileSync(join(root, name)).includes('sitemap-canary-'), 'no canary in transient capture').toBe(false);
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
      expect(() => inspectCapture(root, 'normal')).toThrow();
    });
    temporary((root) => {
      const source = readFileSync(preload, 'utf8');
      const anchor = "channel('http.client.request.created',";
      expect(source.split(anchor)).toHaveLength(2);
      const mutant = source.replace(
        "'./sitemap-evidence.mjs'",
        JSON.stringify(pathToFileURL(resolve('scripts/sitemap-evidence.mjs')).href),
      ).replace(anchor, "channel('sitemap.control.removed-publication',");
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
      expect(inspectCapture(root, 'normal').events.some((event) => event.kind === 'request-created')).toBe(true);
    });
  }, 60_000);

  it('refuses unknown/canary fields and preserves missing versus malformed input', () => {
    temporary((root) => {
      expect(() => inspectCapture(root, 'suite')).toThrow();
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
        expect(() => inspectCapture(root, 'suite')).toThrow();
      }
      writeFileSync(path, '{"schema":');
      expect(() => inspectCapture(root, 'suite')).toThrow();
    });
  });

  it('bounds actual bytes/records and refuses an exhausted process-slot population', () => {
    temporary((root) => {
      const writer = createWriter(root, 'suite');
      writer.append('process-start', { node: [24, 22, 3] });
      for (let index = 0; index < limits.records + 1; index++) writer.append('request-created', { requestId: index });
      writer.close();
      const path = join(root, readdirSync(root)[0]);
      expect(statSync(path).size).toBeLessThanOrEqual(limits.bytes);
      const lines = readFileSync(path, 'utf8').trimEnd().split('\n').map(JSON.parse);
      expect(lines.length).toBeLessThanOrEqual(limits.records);
      expect(lines.at(-1)).toMatchObject({ kind: 'capture-fault', fault: 'truncated' });
      expect(() => inspectCapture(root, 'suite')).toThrow();
    });
    temporary((root) => {
      for (let index = 0; index < limits.slots; index++) {
        const writer = createWriter(root, 'suite');
        writer.append('process-start', { node: [24, 22, 3] });
        writer.close();
      }
      expect(() => createWriter(root, 'suite')).toThrow();
      expect(readdirSync(root)).toContain('overflow');
      expect(() => inspectCapture(root, 'suite')).toThrow();
    });
  });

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
});
