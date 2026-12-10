// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  classify,
  FAST_MARKER,
  PRESENTATION_FILES,
  runCommands,
  testCommands,
  verifyRegressions,
} from './bug-loop.mjs';

const sourcePath = 'src/components/ui/badge.tsx';
const before = 'export const Badge = () => <span className="px-2 text-sm" />;';
const after = before.replace('px-2', 'px-3');
const change = (path, extra = {}) => ({ path, status: 'M', binary: false, lines: 2, ...extra });
const eligible = () => [
  change(sourcePath, { before, after }),
  change('src/components/ui/badge.test.tsx'),
  change('tests/e2e/bug-1166.spec.ts', { status: 'A' }),
];
const select = (changes = eligible(), extra = {}) => classify({ optIn: true, changes, ...extra });
const fixtures = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

describe('reported-bug risk boundary', () => {
  it('accepts a bounded class fix and rejects a behavior change in the same fixture', () => {
    expect(select().lane).toBe('fast');
    const changes = eligible();
    changes[0].after = after.replace('<span', '<button');
    expect(select(changes)).toMatchObject({
      lane: 'full',
      reason: expect.stringContaining('class-only'),
    });
  });

  it.each([
    ['imports', `import { secret } from './auth';\n${after}`],
    ['handler', after.replace('/>', 'onClick={() => fetch("/api/delete")} />')],
    ['hidden attribute', after.replace('/>', 'hidden />')],
    ['template expression', 'export const Badge = () => <span className={`px-${size}`} />;'],
    [
      'string-valued API',
      'export const Badge = () => <span className="px-3 text-sm" title="px-3" />;',
    ],
  ])('does not erase %s changes when comparing ASTs', (_name, text) => {
    const changes = eligible();
    changes[0].after = text;
    expect(select(changes).lane).toBe('full');
  });

  it('supports direct cn and cva classes without permitting variant or unrelated string edits', () => {
    for (const original of [
      'const x = cn("px-2 text-sm", props.className);',
      'const x = cva("px-2 text-sm", { defaultVariants: { variant: "default" } });',
    ]) {
      const changes = eligible();
      changes[0] = change(sourcePath, {
        before: original,
        after: original.replace('px-2', 'px-3'),
      });
      expect(select(changes).lane).toBe('fast');
      changes[0].after += '\nconst url = "/api/private";';
      expect(select(changes).lane).toBe('full');
    }
  });

  it('keeps every eligible primitive present on disk and does not allow the whole UI directory', () => {
    expect(PRESENTATION_FILES).toContain(sourcePath);
    for (const path of PRESENTATION_FILES)
      expect(readFileSync(path, 'utf8').length).toBeGreaterThan(0);
    expect(PRESENTATION_FILES).not.toContain('src/components/ui/image-upload.tsx');
  });

  it.each([
    'src/server/auth/index.ts',
    'src/app/api/example/route.ts',
    'src/styles/globals.css',
    'src/components/ui/image-upload.tsx',
    'src/messages/en.json',
    'package.json',
    'pnpm-lock.yaml',
    '.github/workflows/ci.yml',
    'scripts/bug-loop.mjs',
    'drizzle/0001.sql',
    'AGENTS.md',
  ])('routes %s to the full lane even alongside an eligible fix', (path) => {
    expect(select([...eligible(), change(path)]).lane).toBe('full');
  });

  it('requires explicit opt-in and a non-empty bounded diff', () => {
    expect(select(undefined, { optIn: false }).lane).toBe('full');
    expect(select([]).lane).toBe('full');
    expect(
      select([...eligible(), ...Array.from({ length: 6 }, (_, index) => change(`extra-${index}`))])
        .lane,
    ).toBe('full');
    const changes = eligible();
    changes[0].lines = 147;
    expect(select(changes).lane).toBe('full');
    changes[0].lines = 146;
    expect(select(changes).lane).toBe('fast');
  });

  it.each(['D', 'R100', 'mode', 'T'])('rejects file status %s', (status) => {
    const changes = eligible();
    changes[0].status = status;
    expect(select(changes).lane).toBe('full');
  });

  it('rejects binaries, newly added primitives, and unstaged new files', () => {
    const changes = eligible();
    changes[0].binary = true;
    expect(select(changes).lane).toBe('full');
    changes[0].binary = false;
    changes[0].status = 'A';
    expect(select(changes).lane).toBe('full');
    expect(select(undefined, { untracked: ['forgotten.ts'] }).lane).toBe('full');
  });

  it('requires a changed unit test for each primitive and a bug-numbered browser regression', () => {
    expect(select(eligible().slice(0, 2)).lane).toBe('full');
    expect(select(eligible().filter((file) => !file.path.endsWith('.test.tsx'))).lane).toBe('full');
    expect(
      select([...eligible(), change('src/components/ui/card.tsx', { before, after })]).lane,
    ).toBe('full');
    const changes = eligible();
    changes[2].path = 'tests/e2e/smoke.spec.ts';
    expect(select(changes).lane).toBe('full');
  });

  it('surfaces parse failures rather than accepting an unknown AST', () => {
    const changes = eligible();
    changes[0].after = 'export const broken = <';
    expect(() => select(changes)).toThrow('invalid TSX');
  });
});

describe('test execution and production wiring', () => {
  // These steps run in Ubuntu's Bash shell. Windows still exercises the Node
  // helper's raw-output and failure-state coverage below without a shell.
  const test = it.skipIf(process.platform === 'win32');
  const discoveryFixture = () => {
    const root = mkdtempSync(resolve('node_modules', '.discovery-policy-'));
    fixtures.push(root);
    mkdirSync(join(root, 'scripts'));
    for (const name of ['check-e2e-skips.mjs', 'playwright-discovery.mjs']) {
      copyFileSync(resolve('scripts', name), join(root, 'scripts', name));
    }
    mkdirSync(join(root, 'ci-artifact'));
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(
      join(root, 'playwright.config.mjs'),
      `export default {
        testDir: '.', testMatch: 'collection.spec.mjs',
        projects: [{ name: 'chromium' }],
      };`,
    );
    writeFileSync(
      join(root, 'collection.spec.mjs'),
      `import { test } from '@playwright/test';
       test('collection inventory positive', () => {});`,
    );
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    const runStep = (name) => {
      const body = ci.match(
        new RegExp(
          `      - name: ${name}\\n(?:        if: always\\(\\)\\n)?        run: \\|\\n((?:          [^\\n]*\\n|\\n)+)`,
        ),
      )?.[1];
      expect(body, `Actual CI step must exist: ${name}`).toBeTruthy();
      const result = spawnSync('bash', ['-euo', 'pipefail', '-c', body.replace(/^ {10}/gm, '')], {
        cwd: root,
        encoding: 'utf8',
        timeout: 20000,
        maxBuffer: 8 * 1024 * 1024,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(
              ([name]) => !name.toUpperCase().startsWith('PLAYWRIGHT_JSON_'),
            ),
          ),
          CI: 'true',
          TMPDIR: root,
          TMP: root,
          TEMP: root,
          PLAYWRIGHT_TRANSFORM_CACHE_DIR: join(root, 'transform-cache'),
          PWTEST_CACHE_DIR: join(root, 'transform-cache'),
        },
      });
      expect(result.error, result.stderr).toBeUndefined();
      expect(result.pid, result.stderr).toBeGreaterThan(0);
      expect(result.signal, result.stderr).toBeNull();
      return result;
    };
    return { root, runStep };
  };

  test('retains accepted real collection and raw diagnostics after the HTML reporter replaces its directory', () => {
    const { root, runStep } = discoveryFixture();
    const collection = runStep('Collect full Playwright discovery');
    expect(collection.status, collection.stderr).toBe(0);
    mkdirSync(join(root, 'playwright-report'));
    writeFileSync(join(root, 'playwright-report', 'stale.txt'), 'old HTML report');
    rmSync(join(root, 'playwright-report'), { recursive: true });
    mkdirSync(join(root, 'playwright-report'));
    writeFileSync(join(root, 'playwright-report', 'index.html'), 'current HTML report');
    const retention = runStep('Retain Playwright discovery');
    expect(retention.status, retention.stderr).toBe(0);
    const report = join(root, 'playwright-report');
    expect(
      existsSync(join(report, 'discovery.status.json')),
      'Accepted collection must retain its actual command/exit status',
    ).toBe(true);
    expect(JSON.parse(readFileSync(join(report, 'discovery.status.json'), 'utf8'))).toMatchObject({
      state: 'accepted',
      command: ['pnpm', 'exec', 'playwright', 'test', '--list', '--reporter=json'],
      exitCode: 0,
      signal: null,
      testCount: 1,
    });
    const accepted = readFileSync(join(report, 'discovery.json'));
    expect(readFileSync(join(report, 'discovery.pending.json'))).toEqual(accepted);
    expect(readFileSync(join(report, 'discovery.stderr.log'))).toEqual(Buffer.alloc(0));
    const inventory = JSON.parse(accepted.toString('utf8'));
    expect(inventory.errors).toEqual([]);
    expect(inventory.suites[0].specs[0].title).toBe('collection inventory positive');
    expect(readFileSync(join(report, 'index.html'), 'utf8')).toBe('current HTML report');
    expect(existsSync(join(report, 'stale.txt'))).toBe(false);
  }, 30000);

  test('retains the named real collection failure without accepting its payload or stale inventory', () => {
    const { root, runStep } = discoveryFixture();
    const stale = JSON.stringify({ suites: [{ specs: [{ title: 'stale inventory' }] }] });
    writeFileSync(join(root, 'ci-artifact', 'playwright-discovery.json'), stale);
    mkdirSync(join(root, 'playwright-report'));
    writeFileSync(join(root, 'playwright-report', 'discovery.json'), stale);
    writeFileSync(
      join(root, 'collection.spec.mjs'),
      `process.stderr.write('collection-1279-controlled-stderr\\n');
       throw new Error('collection-1279-controlled-import-failure');`,
    );
    const collection = runStep('Collect full Playwright discovery');
    expect(collection.status, collection.stdout + collection.stderr).toBe(1);
    const retention = runStep('Retain Playwright discovery');
    expect(retention.status, retention.stdout + retention.stderr).toBe(1);
    const report = join(root, 'playwright-report');
    expect(
      existsSync(join(report, 'discovery.status.json')),
      'Failed collection must retain its actual command/exit status',
    ).toBe(true);
    expect(JSON.parse(readFileSync(join(report, 'discovery.status.json'), 'utf8'))).toMatchObject({
      state: 'command-failed',
      command: ['pnpm', 'exec', 'playwright', 'test', '--list', '--reporter=json'],
      exitCode: 1,
      signal: null,
    });
    const pending = readFileSync(join(report, 'discovery.pending.json'));
    expect(pending).toEqual(
      readFileSync(join(root, 'ci-artifact', 'playwright-discovery.pending.json')),
    );
    expect(pending.toString('utf8')).toContain('collection-1279-controlled-import-failure');
    expect(readFileSync(join(report, 'discovery.stderr.log'), 'utf8')).toContain(
      'collection-1279-controlled-stderr',
    );
    expect(existsSync(join(report, 'discovery.json'))).toBe(false);
    expect(existsSync(join(root, 'ci-artifact', 'playwright-discovery.json'))).toBe(false);
  }, 30000);

  it('distinguishes invalid output, nonzero exits, spawn failure and missing diagnostics from inventory', () => {
    const { root } = discoveryFixture();
    const helper = resolve('scripts/playwright-discovery.mjs');
    const invoke = (...args) => {
      const result = spawnSync(process.execPath, [helper, ...args], {
        cwd: root,
        encoding: 'utf8',
        timeout: 5000,
      });
      expect(result.error, result.stderr).toBeUndefined();
      expect(result.signal, result.stderr).toBeNull();
      expect(result.pid, result.stderr).toBeGreaterThan(0);
      return result;
    };
    const valid = JSON.stringify({
      errors: [],
      suites: [{ specs: [{ title: 'fixture', tests: [{}] }] }],
    });
    for (const [payload, exitCode, state] of [
      ['{"suites":', 0, 'validation-failed'],
      ['', 0, 'validation-failed'],
      [JSON.stringify({ errors: [], suites: [] }), 0, 'validation-failed'],
      [
        JSON.stringify({ ...JSON.parse(valid), errors: [{ message: 'collection error' }] }),
        0,
        'validation-failed',
      ],
      [valid, 23, 'command-failed'],
    ]) {
      const command = [
        process.execPath,
        '-e',
        `process.stdout.write(${JSON.stringify(payload)});
         process.stderr.write('raw-stderr\\r\\n'); process.exit(${exitCode});`,
      ];
      const collection = invoke('collect', '--', ...command);
      expect(collection.status, collection.stderr).toBe(exitCode || 1);
      expect(invoke('retain').status).toBe(1);
      const report = join(root, 'playwright-report');
      const status = JSON.parse(readFileSync(join(report, 'discovery.status.json'), 'utf8'));
      expect(status).toMatchObject({
        command,
        state,
        exitCode,
        signal: null,
        ...(state === 'validation-failed' ? { error: { message: expect.any(String) } } : {}),
      });
      expect(readFileSync(join(report, 'discovery.pending.json'))).toEqual(Buffer.from(payload));
      const stderr = readFileSync(join(report, 'discovery.stderr.log'));
      expect(stderr).toEqual(Buffer.from('raw-stderr\r\n'));
      expect(existsSync(join(report, 'discovery.json'))).toBe(false);
    }
    const absentCommand = join(root, 'missing-collection-command');
    expect(invoke('collect', '--', absentCommand).status).toBe(1);
    expect(invoke('retain').status).toBe(1);
    const statusPath = join(root, 'playwright-report', 'discovery.status.json');
    expect(JSON.parse(readFileSync(statusPath, 'utf8'))).toMatchObject({
      state: 'spawn-failed',
      exitCode: null,
      signal: null,
      error: { code: 'ENOENT', message: expect.stringContaining(absentCommand) },
    });
    rmSync(join(root, 'ci-artifact', 'playwright-discovery.status.json'));
    expect(invoke('retain').status).toBe(1);
    expect(existsSync(statusPath)).toBe(false);
    expect(
      readFileSync(join(root, 'playwright-report', 'discovery.retention-error.log'), 'utf8'),
    ).toContain('playwright-discovery.status.json');
  }, 20000);

  it('requires executed passing tests in each exact changed unit file, not just another badge file', () => {
    const selection = select();
    const file = { name: resolve(selection.unit[0]), assertionResults: [{ status: 'passed' }] };
    expect(() => verifyRegressions({ testResults: [file] }, 'unit', selection)).not.toThrow();
    for (const replacement of [
      { ...file, name: resolve('src/components/dietary/dietary-assessment-badge.test.tsx') },
      { ...file, assertionResults: [] },
      { ...file, assertionResults: [{ status: 'pending' }] },
    ]) {
      expect(() => verifyRegressions({ testResults: [replacement] }, 'unit', selection)).toThrow(
        'Regression must execute',
      );
    }
    expect(() => verifyRegressions({}, 'unit', selection)).toThrow('Invalid unit');
  });

  it('does not let smoke, skipped, expected-failing or unexecuted tests mask a missing browser regression', () => {
    const selection = select();
    const test = { expectedStatus: 'passed', results: [{ status: 'passed' }] };
    const spec = { file: 'bug-1166.spec.ts', tests: [test] };
    const report = (specs) => ({ suites: [{ suites: [{ specs }] }] });
    expect(() => verifyRegressions(report([spec]), 'e2e', selection)).not.toThrow();
    for (const replacement of [
      { ...spec, file: 'smoke.spec.ts' },
      { ...spec, tests: [] },
      { ...spec, tests: [{ ...test, expectedStatus: 'failed' }] },
      { ...spec, tests: [{ ...test, results: [] }] },
      { ...spec, tests: [{ ...test, results: [{ status: 'skipped' }] }] },
    ]) {
      expect(() => verifyRegressions(report([replacement]), 'e2e', selection)).toThrow(
        'Regression must execute',
      );
    }
    expect(() => verifyRegressions({}, 'e2e', selection)).toThrow('Invalid browser');
  });

  it('runs related unit tests and both smoke and bug browser tests only for fast selections', () => {
    const selection = select();
    expect(testCommands(selection, 'unit')).toEqual([
      ['exec', 'vitest', 'related', '--run', sourcePath, 'src/components/ui/badge.test.tsx'],
    ]);
    expect(testCommands(selection, 'e2e')).toEqual([
      ['exec', 'playwright', 'test', 'tests/e2e/smoke.spec.ts', 'tests/e2e/bug-1166.spec.ts'],
    ]);
    expect(testCommands(select([], {}), 'unit')).toEqual([['test']]);
    expect(testCommands(select([], {}), 'e2e')).toEqual([['exec', 'playwright', 'test']]);
  });

  it('stops at a failed command instead of continuing to build or publishing', () => {
    const seen = [];
    expect(() =>
      runCommands([['lint'], ['test'], ['check:bundle']], (args) => {
        seen.push(args[0]);
        if (args[0] === 'test') throw new Error('test failed');
      }),
    ).toThrow('test failed');
    expect(seen).toEqual(['lint', 'test']);
  });

  it('wires both actual CI test entry points without weakening the aggregate', () => {
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(ci).toContain('test-command: pnpm test:bug');
    expect(ci).toMatch(/name: E2E tests\s+run: pnpm test:e2e:bug/);
    expect(pkg.scripts['test:bug']).toBe('node scripts/bug-loop.mjs unit');
    expect(pkg.scripts['test:e2e:bug']).toBe('node scripts/bug-loop.mjs e2e');
    expect(ci).toContain('name: Quality gate');
  });

  it('accepts clean CI runs and rejects retry-to-green through the real Playwright config', () => {
    const root = mkdtempSync(resolve('node_modules', '.playwright-policy-'));
    fixtures.push(root);
    const config = join(root, 'playwright.config.mjs');
    writeFileSync(
      config,
      `
      import config from '../../playwright.config.ts';
      export default {
        ...config,
        testDir: '.',
        testMatch: 'policy.spec.mjs',
        webServer: undefined,
        reporter: 'json',
        outputDir: './test-output',
        use: { ...config.use, trace: 'off', screenshot: 'off', video: 'off' },
      };
      `,
    );
    writeFileSync(
      join(root, 'policy.spec.mjs'),
      `
      import { test } from '@playwright/test';
      test('CI policy clean', () => {});
      test('CI policy retries once', ({}, testInfo) => {
        if (testInfo.retry === 0) throw new Error('Controlled policy first-attempt failure');
      });
      `,
    );
    const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
    for (const [title, flaky] of [
      ['CI policy clean', false],
      ['CI policy retries once', true],
    ]) {
      const result = spawnSync(
        process.execPath,
        [cli, 'test', '--config', config, '--grep', `${title}$`],
        {
          cwd: root,
          encoding: 'utf8',
          timeout: 20000,
          maxBuffer: 8 * 1024 * 1024,
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(
                ([name]) => !name.toUpperCase().startsWith('PLAYWRIGHT_JSON_'),
              ),
            ),
            CI: 'true',
            TMPDIR: root,
            TMP: root,
            TEMP: root,
            PLAYWRIGHT_TRANSFORM_CACHE_DIR: join(root, 'transform-cache'),
            PWTEST_CACHE_DIR: join(root, 'transform-cache'),
          },
        },
      );
      expect(result.error, result.stderr).toBeUndefined();
      expect(result.pid, result.stderr).toBeGreaterThan(0);
      expect(result.signal, result.stderr).toBeNull();
      const report = JSON.parse(result.stdout);
      expect(report.errors).toEqual([]);
      expect(report.stats).toMatchObject({
        expected: flaky ? 0 : 1,
        unexpected: 0,
        flaky: flaky ? 1 : 0,
        skipped: 0,
      });
      const specs = [];
      const visit = (suite) => {
        specs.push(...(suite.specs ?? []));
        for (const child of suite.suites ?? []) visit(child);
      };
      for (const suite of report.suites) visit(suite);
      expect(specs).toHaveLength(1);
      expect(specs[0]).toMatchObject({ title, file: 'policy.spec.mjs' });
      expect(specs[0].tests).toHaveLength(1);
      const [test] = specs[0].tests;
      expect(test).toMatchObject({
        projectName: 'chromium',
        expectedStatus: 'passed',
        status: flaky ? 'flaky' : 'expected',
      });
      expect(test.results.map(({ retry, status }) => ({ retry, status }))).toEqual(
        flaky
          ? [
              { retry: 0, status: 'failed' },
              { retry: 1, status: 'passed' },
            ]
          : [{ retry: 0, status: 'passed' }],
      );
      expect(test.results[0].errors).toHaveLength(flaky ? 1 : 0);
      if (flaky) {
        expect(test.results[0].errors[0].message).toContain(
          'Controlled policy first-attempt failure',
        );
      }
      expect(test.results.at(-1).errors).toEqual([]);
      expect(
        result.status,
        `Real repository CI exit policy for ${title}\nControlled Playwright JSON:\n${result.stdout}`,
      ).toBe(flaky ? 1 : 0);
    }
  }, 60000);

  it('drives the real entry point against a real diff, event and argument-safe test launcher', () => {
    const root = mkdtempSync(resolve('node_modules', '.bug-loop-fixture-'));
    fixtures.push(root);
    const git = (...args) => execFileSync('git', args, { cwd: root }).toString('utf8').trim();
    const put = (path, content) => {
      mkdirSync(resolve(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), content);
    };
    git('init', '-q', '-b', 'main');
    git('remote', 'add', 'origin', '.');
    put('.gitignore', 'event.json\nlauncher.cjs\nnode_modules/\nplaywright-report/\n');
    put(sourcePath, before);
    put('src/components/ui/badge.test.tsx', 'initial unit');
    git('add', '.');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qm',
      'base',
    );
    const base = git('rev-parse', 'HEAD');
    put(sourcePath, after);
    put('src/components/ui/badge.test.tsx', 'changed regression');
    put('tests/e2e/bug-1166.spec.ts', 'browser regression');
    git('add', '.');
    mkdirSync(join(root, 'node_modules'));
    put(
      'launcher.cjs',
      `
      const fs = require('fs'), path = require('path'), args = process.argv.slice(2);
      console.log("LAUNCHED " + JSON.stringify(args));
      const output = args.find(arg => arg.startsWith('--outputFile.json='));
      if (output) fs.writeFileSync(output.slice('--outputFile.json='.length), JSON.stringify({
        testResults: [{ name: path.resolve('src/components/ui/badge.test.tsx'), assertionResults: [{ status: 'passed' }] }]
      }));
      if (args.includes('playwright')) {
        fs.mkdirSync('playwright-report', { recursive: true });
        fs.writeFileSync('playwright-report/results.json', JSON.stringify({
          suites: [{ specs: [{ file: 'bug-1166.spec.ts', tests: [{ expectedStatus: 'passed', results: [{ status: 'passed' }] }] }] }]
        }));
      }
    `,
    );
    const event = { pull_request: { base: { sha: base, ref: 'main' }, body: FAST_MARKER } };
    const invoke = (mode, eventName = 'pull_request') => {
      put('event.json', JSON.stringify(event));
      // Exercise Windows' case-insensitive environment keys even outside pnpm run.
      const inherited = { ...process.env, NPM_EXECPATH: 'fixture-must-not-run.cjs' };
      return execFileSync(process.execPath, [resolve('scripts/bug-loop.mjs'), mode], {
        cwd: root,
        stdio: 'pipe',
        env: {
          ...Object.fromEntries(
            Object.entries(inherited).filter(([name]) => name.toLowerCase() !== 'npm_execpath'),
          ),
          GITHUB_ACTIONS: 'true',
          GITHUB_EVENT_NAME: eventName,
          GITHUB_EVENT_PATH: join(root, 'event.json'),
          npm_execpath: join(root, 'launcher.cjs'),
        },
      }).toString('utf8');
    };
    expect(invoke('unit')).toContain('"exec","vitest","related","--run"');
    expect(invoke('e2e')).toContain('tests/e2e/bug-1166.spec.ts');
    const launcher = readFileSync(join(root, 'launcher.cjs'), 'utf8');
    put(
      'launcher.cjs',
      launcher.replace("assertionResults: [{ status: 'passed' }]", 'assertionResults: []'),
    );
    expect(() => invoke('unit')).toThrow('Regression must execute');
    put('launcher.cjs', launcher.replace("file: 'bug-1166.spec.ts'", "file: 'smoke.spec.ts'"));
    expect(() => invoke('e2e')).toThrow('Regression must execute');
    put('launcher.cjs', launcher);
    event.pull_request.body = '';
    expect(invoke('unit')).toContain('LAUNCHED ["test"]');
    event.pull_request.body = FAST_MARKER;
    event.pull_request.base.ref = 'staging';
    expect(invoke('unit')).toContain('LAUNCHED ["test"]');
    expect(invoke('unit', 'push')).toContain('LAUNCHED ["test"]');
    event.pull_request.base.ref = 'main';
    put('untracked.ts', 'missed file');
    expect(invoke('unit')).toContain('LAUNCHED ["test"]');
    git('add', 'untracked.ts');
    expect(invoke('unit')).toContain('LAUNCHED ["test"]');
  }, 30000);
});
