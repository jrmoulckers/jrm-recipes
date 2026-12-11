import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { expect, it } from 'vitest';

const require = createRequire(import.meta.url);

it('preserves speech fixture failures in the Playwright report through both journey boundaries', () => {
  const root = mkdtempSync(path.join(process.cwd(), '.silent-speech-control-'));
  const files = ['api.mjs', 'navigation.mjs', 'journeys.ts', 'control.spec.mjs', 'config.mjs'];
  try {
    let journeys = readFileSync('tests/e2e/bug-1186.spec.ts', 'utf8');
    const replacements = [
      ["from '@playwright/test'", "from './api.mjs'"],
      ["from './recipe-paths'", "from './navigation.mjs'"],
      [
        "from './silent-speech'",
        `from ${JSON.stringify(path.resolve('tests/e2e/silent-speech.ts'))}`,
      ],
    ];
    for (const [before, after] of replacements) {
      expect(journeys.split(before)).toHaveLength(2);
      journeys = journeys.replace(before, after);
    }
    writeFileSync(path.join(root, 'journeys.ts'), journeys);
    writeFileSync(
      path.join(root, 'api.mjs'),
      `export { expect } from '@playwright/test';
export const journeys = [];
export const test = Object.assign((title, body) => journeys.push({ title, body }), {
  describe: { configure: options => {
    if (options.retries !== 0) throw new Error('Journey retries changed');
  } },
});
`,
    );
    writeFileSync(
      path.join(root, 'navigation.mjs'),
      'export const gotoSeededRecipe = page => page.navigate();\n',
    );
    writeFileSync(
      path.join(root, 'config.mjs'),
      `export default ${JSON.stringify({
        testDir: root,
        testMatch: 'control.spec.mjs',
        outputDir: path.join(root, 'results'),
        preserveOutput: 'never',
        retries: 0,
        workers: 1,
        reporter: [['json']],
      })};\n`,
    );
    writeFileSync(
      path.join(root, 'control.spec.mjs'),
      `import { test, expect } from '@playwright/test';
import { runInNewContext } from 'node:vm';
import { withSilentSpeech } from ${JSON.stringify(path.resolve('tests/e2e/silent-speech.ts'))};
import { journeys } from './api.mjs';
import './journeys.ts';

function fixture(ownDescriptor = true) {
  const original = {};
  const window = Object.create({ speechSynthesis: original });
  if (ownDescriptor) Object.defineProperty(window, 'speechSynthesis', {
    configurable: true, enumerable: true, get: () => original,
  });
  const descriptor = Object.getOwnPropertyDescriptor(window, 'speechSynthesis');
  const context = { window, SpeechSynthesisUtterance: class {} };
  let init;
  const page = {
    addInitScript: async callback => { init = callback.toString(); },
    evaluate: async callback => runInNewContext('(' + callback.toString() + ')()', context),
    initialize: () => runInNewContext('(' + init + ')()', context),
  };
  return { page, window, original, descriptor };
}

function primaryFailure(message) {
  return new Error(message);
}

async function reportJourney(journey, page, primary) {
  const stack = primary.stack;
  try {
    await journey.body({ page });
  } catch (error) {
    expect(error).toBeInstanceOf(AggregateError);
    expect(error.errors).toHaveLength(2);
    expect(error.errors[0]).toBe(primary);
    expect(error.cause).toBe(primary);
    expect(error.cause.stack).toBe(stack);
    throw error;
  }
  throw new Error('Expected the actual journey to report its primary failure');
}

if (journeys.length !== 2) throw new Error('Expected both real speech journeys');
for (const [index, journey] of journeys.entries()) {
  test('pre-navigation ' + index, async () => {
    const { page } = fixture();
    const primary = primaryFailure('PRIMARY setup ECONNRESET control');
    page.navigate = async () => { throw primary; };
    await reportJourney(journey, page, primary);
  });
  test('body and cleanup ' + index, async () => {
    const { page, window } = fixture();
    const primary = primaryFailure('PRIMARY body control');
    page.navigate = async () => {
      page.initialize();
      delete window.__bug1186Speech;
      throw primary;
    };
    await reportJourney(journey, page, primary);
  });
}
test('cleanup-only missing mock', async () => {
  const { page, window } = fixture();
  await withSilentSpeech(page, async () => {
    page.initialize();
    delete window.__bug1186Speech;
  });
});
for (const key of ['descriptor', 'reference', 'removed']) {
  test('cleanup-only corrupt ' + key, async () => {
    const { page, window } = fixture();
    await withSilentSpeech(page, async () => {
      page.initialize();
      window.__bug1186Speech.restore = () => ({
        descriptor: true, reference: true, removed: true, [key]: false,
      });
    });
  });
}
for (const ownDescriptor of [true, false]) {
  test('normal restoration ' + ownDescriptor, async () => {
    const { page, window, original, descriptor } = fixture(ownDescriptor);
    await withSilentSpeech(page, async () => {
      page.initialize();
      expect(window.speechSynthesis).not.toBe(original);
      expect(window.__bug1186Speech).toBeDefined();
    });
    expect(Object.getOwnPropertyDescriptor(window, 'speechSynthesis')).toEqual(descriptor);
    expect(window.speechSynthesis).toBe(original);
    expect(Object.hasOwn(window, '__bug1186Speech')).toBe(false);
  });
}
test('primary only', async () => {
  const { page } = fixture();
  const primary = new Error('PRIMARY unchanged control');
  await expect(withSilentSpeech(page, async () => {
    page.initialize();
    throw primary;
  })).rejects.toBe(primary);
});
`,
    );
    const run = spawnSync(
      process.execPath,
      [require.resolve('@playwright/test/cli'), 'test', '--config', path.join(root, 'config.mjs')],
      { encoding: 'utf8', timeout: 25000, maxBuffer: 10 * 1024 * 1024 },
    );
    expect(run.error, run.stderr).toBeUndefined();
    expect(run.status, run.stderr || run.stdout).toBe(1);
    const report = JSON.parse(run.stdout);
    expect(report.errors).toEqual([]);
    const specs = report.suites.flatMap((suite) => suite.specs);
    expect(specs).toHaveLength(11);
    console.info(
      'Silent speech first outcomes:',
      JSON.stringify(
        specs.map((spec) => ({
          title: spec.title,
          results: spec.tests.flatMap((test) =>
            test.results.map(({ status, retry, errors }) => ({ status, retry, errors })),
          ),
        })),
      ),
    );
    const result = (title) => {
      const spec = specs.find((candidate) => candidate.title === title);
      expect(spec, title).toBeDefined();
      expect(spec.tests).toHaveLength(1);
      expect(spec.tests[0].results).toHaveLength(1);
      expect(spec.tests[0].results[0].retry).toBe(0);
      return spec.tests[0].results[0];
    };
    for (const index of [0, 1]) {
      for (const [title, primary] of [
        ['pre-navigation', 'PRIMARY setup ECONNRESET control'],
        ['body and cleanup', 'PRIMARY body control'],
      ]) {
        const row = result(`${title} ${index}`);
        expect(row.status).toBe('failed');
        const diagnostic = row.errors[0].message;
        expect(diagnostic).toContain(primary);
        expect(
          diagnostic.startsWith(
            `AggregateError: Error: ${primary}\n\nSecondary cleanup failure: Error: Silent speech mock disappeared before cleanup`,
          ),
        ).toBe(true);
        expect(diagnostic).toContain('Secondary cleanup failure:');
        expect(diagnostic).toContain('Silent speech mock disappeared before cleanup');
        expect(diagnostic.indexOf(primary)).toBeLessThan(
          diagnostic.indexOf('Secondary cleanup failure:'),
        );
        const cause = diagnostic.slice(diagnostic.indexOf('[cause]:'));
        expect(cause.startsWith(`[cause]: Error: ${primary}\n`)).toBe(true);
        expect(cause).toContain('at primaryFailure (');
      }
    }
    const missing = result('cleanup-only missing mock');
    expect(missing.status).toBe('failed');
    expect(missing.errors[0].message).toContain('Silent speech mock disappeared before cleanup');
    for (const key of ['descriptor', 'reference', 'removed']) {
      const corrupt = result(`cleanup-only corrupt ${key}`);
      expect(corrupt.status).toBe('failed');
      expect(corrupt.errors[0].message).toContain(`"${key}": false`);
    }
    for (const title of ['normal restoration true', 'normal restoration false', 'primary only']) {
      expect(result(title).status, title).toBe('passed');
    }
  } finally {
    for (const file of [...files, path.join('results', '.last-run.json')]) {
      rmSync(path.join(root, file), { force: true });
    }
    if (existsSync(path.join(root, 'results'))) rmdirSync(path.join(root, 'results'));
    rmdirSync(root);
  }
}, 30000);
