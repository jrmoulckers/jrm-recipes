// @vitest-environment node
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applicability,
  conformanceSamples,
  decode,
  digest,
  limits,
  line,
  metadataWrite,
  receipt,
  runDirectory,
  scanBuild,
  selected,
  sourceState,
  visit,
} from './recipe-create-evidence.mjs';
import {
  cases,
  childEnvironment,
  atStage,
  instantiate,
  nativeIdentity,
  registration,
  refusalRecord,
  resolveBinding,
  runtimeShape,
  selectOriginalFactory,
  verifyChild,
} from './recipe-create-compiled-probe.mjs';

const script = resolve('scripts/recipe-create-evidence.mjs');
const compiled = resolve('scripts/recipe-create-compiled-probe.mjs');
const roots = [];
const reporters = [];
const T = 1234567890123;
const U = 1234567890124;
const V = 1234567890125;
const project = { name: 'chromium', repeatEach: 1 };
const require = createRequire(import.meta.url);
const playwrightRequire = createRequire(require.resolve('@playwright/test/package.json'));
const { runnerReporters } = playwrightRequire('playwright/lib/runner');
if (typeof runnerReporters?.createReporters !== 'function') {
  throw new Error('unsupported-installed-configured-reporter-loader');
}
const reporterPath = resolve('scripts/recipe-create-reporter.mjs');
const put = (root, path, value) => {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, value);
};
const fetchCachePath = `.next/cache/fetch-cache/${'a'.repeat(64)}`;
const routeCacheRoot = '.next/server/route-cache/APP_ROUTE';
const manifestOwner = digest(Buffer.from('/manifest.webmanifest/route', 'utf8'));
const sitemapOwner = digest(Buffer.from('/sitemap.xml/route', 'utf8'));
const manifestCachePath = `${routeCacheRoot}/${manifestOwner}/$/manifest.webmanifest`;
const runtimeCacheFiles = [
  [fetchCachePath, 'synthetic fetch cache data\n'],
  [`${manifestCachePath}.body`, '{"name":"synthetic PWA"}\n'],
  [`${manifestCachePath}.meta`, '{"status":200}\n'],
];
// Independently authored runtime model; only the real CI build supplies the same-run canary.
const runtimeModel = `(() => {
  "use strict";
  var prototype, table = {};
  function dispatch(id) {
    const record = { exports: {} };
    dispatch.m[id](record, record.exports, dispatch);
    return record.exports;
  }
  dispatch.m = table;
  prototype = Object.getPrototypeOf ? item => Object.getPrototypeOf(item) : item => item.__proto__;
  dispatch.n = prototype;
  dispatch.f = {};
  dispatch.f.require = () => { throw new Error("unexpected-chunk-startup"); };
  dispatch.t = function(id) { return this(id); };
  dispatch.nc = void 0;
  dispatch.b = require("url").pathToFileURL(__dirname + "/./chunks/");
  dispatch.C = function(chunk) {
    if (this !== dispatch) throw new Error("original-C-original-receiver");
    for (const id of Object.keys(chunk.modules)) dispatch.m[id] = chunk.modules[id];
  };
  dispatch.X = () => { throw new Error("original-startup-must-not-run"); };
  module.exports = dispatch;
})();`;
function fixture(present = false) {
  const base = resolve('ci-artifact', 'recipe-create-controls');
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, 'case-'));
  roots.push(root);
  put(
    root,
    'src/server/recipes/actions.ts',
    present
      ? "import { observeCreateRecipe, recordCreatePhase } from './create-ci-diagnostics'; observeCreateRecipe({}, () => Promise.resolve({ok:true})); recordCreatePhase('handler_entered');"
      : 'export async function createRecipeAction(input) { return runCreateRecipe(input); }',
  );
  put(
    root,
    'src/server/recipes/mutations.ts',
    present
      ? "import { recordCreatePhase } from './create-ci-diagnostics'; recordCreatePhase('write_entered');"
      : 'export {};',
  );
  put(
    root,
    'tests/e2e/bug-1180.spec.ts',
    present
      ? `test(${JSON.stringify(selected.title)}, () => {});\nexport function retainCreateFixtureKey() { return ${JSON.stringify(selected.attachment)}; }\n`
      : 'export {};',
  );
  // A deliberately tiny dispatch double, not copied backend code or compiled proof.
  // Its validator borrows the transport decoder ONLY to reach finalizer wiring.
  if (present) {
    put(
      root,
      'src/server/recipes/create-ci-diagnostics.ts',
      `
import { decode } from ${JSON.stringify(pathToFileURL(script).href)};
export function readCreateCiRecord(value) { return decode(value); }
export function assessCreateCiEvidence(records, nonce) {
  return {state:'fixture_candidate',coverage:'prefix_only',
    records:records.filter(r=>r.event==='recipe_create_ci_phase'&&r.fixture_nonce===nonce)};
}
export function observeCreateRecipe() {}
export function recordCreatePhase() {}
const marker = 'recipe_create_ci_capture';
`,
    );
  }
  put(
    root,
    '.next/server/chunks/1.js',
    "'use strict';exports.id=1;exports.ids=[1];exports.modules={" +
      `1:(m,e,r)=>{${present ? "const marker='recipe_create_ci_phase';" : ''}` +
      'const dependency=r(2);function lazy(a,b,r){return{get:()=>r()}}m.exports=dependency;},' +
      '2:(m)=>{m.exports=0;}};',
  );
  put(root, '.next/server/webpack-runtime.js', runtimeModel);
  put(root, '.next/BUILD_ID', 'control-build\n');
  return root;
}
function execute(path, args) {
  const result = spawnSync(
    process.execPath,
    ['--conditions=react-server', '--import=tsx', path, ...args],
    {
      cwd: process.cwd(),
      env: {
        CI: 'true',
        NEXT_PUBLIC_DEV_AUTH_BYPASS: '1',
        NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      },
      timeout: 10_000,
      maxBuffer: 64 * 1024,
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  if (result.error) throw result.error;
  expect(result.signal, result.stderr).toBeNull();
  return result;
}
function expectRefusal(result, code, assertion = 'recipe-create-integrity-refusal') {
  expect(result.status, `${assertion}: ${result.stderr}`).toBe(1);
  expect(result.stderr).toContain(`recipe-create-evidence:${code}`);
}
const enabled = {
  v: 2,
  coverage: 'prefix_only',
  pid: 7,
  origin_ms: 10,
  seq: 1,
  mono_us: 0,
  event: 'recipe_create_ci_capture',
  state: 'enabled',
  reason: 'none',
};
const phase = (n = T, seq = 2, extra = {}) => ({
  v: 2,
  coverage: 'prefix_only',
  pid: 7,
  origin_ms: 10,
  seq,
  mono_us: seq,
  event: 'recipe_create_ci_phase',
  invocation: 1,
  phase: 'action_entered',
  outcome: 'reached',
  attribution: 'fixture_candidate',
  fixture: 1180,
  fixture_nonce: n,
  ...extra,
});
const receiptValue = (n = T) => ({
  schema: 1,
  fixture: 1180,
  fixture_nonce: n,
  worker: 2,
  retry: 0,
  save: 1,
});
function attachment(value = receiptValue()) {
  return {
    name: selected.attachment,
    contentType: 'application/json',
    body: Buffer.from(JSON.stringify(value)),
  };
}
const testCase = (root) => ({
  id: 'selected-case-1',
  title: selected.title,
  repeatEachIndex: 0,
  location: { file: join(root, 'tests/e2e/bug-1180.spec.ts'), line: 1, column: 1 },
  parent: { project: () => project },
});
function report(root, results) {
  return {
    config: { projects: [project], rootDir: join(root, 'tests', 'e2e') },
    errors: [],
    suites: [
      {
        specs: [
          {
            id: 'selected-case-1',
            title: selected.title,
            file: selected.file,
            line: 1,
            column: 1,
            tests: [{ projectName: 'chromium', results }],
          },
        ],
      },
    ],
  };
}
async function loadConfigured(root, reporterFile = reporterPath) {
  const wrapper = join(root, 'configured-reporter.mjs');
  put(
    root,
    'configured-reporter.mjs',
    `
import Reporter from ${JSON.stringify(pathToFileURL(reporterFile).href)};
export default class ObservedReporter extends Reporter {
  constructor(options) { super(options); options.observe(this); }
}
`,
  );
  let reporter;
  const loaded = await runnerReporters.createReporters(
    {
      configDir: root,
      config: {
        rootDir: root,
        tags: [],
        reporter: [
          [
            wrapper,
            {
              root,
              observe: (value) => {
                reporter = value;
              },
            },
          ],
        ],
      },
    },
    'test',
  );
  expect(reporter, 'actual configured loader must construct the reporter').toBeDefined();
  // The actual loader wraps the public reporter and prepends its stdio fallback.
  expect(loaded).toHaveLength(2);
  expect(loaded[0].printsToStdio?.() ?? true).toBe(true);
  reporters.push(reporter);
  reporter.adapter = loaded[1];
  return reporter;
}
async function configured(root, beforeBegin, reporterFile) {
  const reporter = await loadConfigured(root, reporterFile);
  reporter.adapter.onConfigure({ projects: [project] });
  beforeBegin?.(reporter.adapter, reporter);
  reporter.adapter.onBegin({});
  return reporter;
}
async function ready(
  n = T,
  records = [enabled, phase(n)],
  beforeFinish,
  beforeBegin,
  reporterFile,
) {
  const root = fixture(true);
  const state = applicability(root);
  metadataWrite(root, 'applicability.json', state);
  // Synthetic availability controls earn no authentic compiled/runtime credit.
  metadataWrite(root, 'compiled.json', { state: 'proved', artifact: state.artifact, cases });
  const reporter = await configured(root, beforeBegin, reporterFile);
  for (const record of records)
    reporter.adapter.onStdErr(`[WebServer] ${line(record).toString('utf8')}`);
  beforeFinish?.(reporter.adapter, reporter, root);
  const a = attachment(receiptValue(n));
  reporter.adapter.onTestEnd(testCase(root), { workerIndex: 2, retry: 0, attachments: [a] });
  await reporter.adapter.onEnd({ status: 'passed' });
  put(
    root,
    'playwright-report/results.json',
    line(
      report(root, [
        { workerIndex: 2, retry: 0, attachments: [{ ...a, body: a.body.toString('base64') }] },
      ]),
    ),
  );
  put(root, 'ci-artifact/playwright-discovery.json', line(report(root, [])));
  return { root, reporter };
}
function duplicateDiscriminators(mode) {
  const fault = { ...enabled, seq: 3, state: 'capped', reason: 'events' };
  let prefix = JSON.stringify(fault);
  if (mode !== 'plain') {
    prefix = prefix
      .replace('"event"', String.raw`"\u0065vent"`)
      .replace('"coverage"', String.raw`"\u0063overage"`)
      .replace('"recipe_create_ci_capture"', String.raw`"recipe_\u0063reate_ci_capture"`)
      .replace('"prefix_only"', String.raw`"prefix_\u006fnly"`);
  }
  if (mode === 'encoded-middle') {
    prefix =
      String.raw`{"ev\u0065nt":"or\u0064inary","cover\u0061ge":"or\u0064inary",` + prefix.slice(1);
  }
  const overrides =
    mode === 'plain'
      ? ',"event":"ordinary","coverage":"ordinary"}\n'
      : String.raw`,"ev\u0065nt":"or\u0064inary","cover\u0061ge":"or\u0064inary"}` + '\n';
  return { fault, prefix, raw: prefix.slice(0, -1) + overrides };
}
function sinkOutageRecovery(adapter, publicReporter, directory) {
  const capture = publicReporter.capture;
  const names = ['events.ndjson', 'control.ndjson'];
  const before = names.map((name) => readFileSync(join(runDirectory(directory), name)));
  // Real OS writes fail on these owned read-only descriptors; no builtin is patched.
  for (const name of names) closeSync(capture.fds[name]);
  for (const name of names) {
    capture.fds[name] = openSync(join(runDirectory(directory), name), constants.O_RDONLY);
  }
  adapter.onStdErr(`[WebServer] ${line(phase(T, 3))}`);
  expect(capture.faults.has('capture_failed')).toBe(true);
  expect(capture.records).toBe(2);
  for (const [index, name] of names.entries()) {
    expect(readFileSync(join(runDirectory(directory), name))).toEqual(before[index]);
  }
  for (const name of names) closeSync(capture.fds[name]);
  for (const name of names) {
    capture.fds[name] = openSync(
      join(runDirectory(directory), name),
      constants.O_WRONLY | constants.O_APPEND,
    );
  }
}
function counterfactualReporter(kind) {
  const root = fixture(true);
  let source = readFileSync(script, 'utf8');
  let reporter = readFileSync(reporterPath, 'utf8');
  const replace = (text, from, to) => {
    expect(text.split(from), 'counterfactual must change one executable anchor').toHaveLength(2);
    const changed = text.replace(from, to);
    expect(changed).not.toBe(text);
    return changed;
  };
  if (kind === 'public-lifecycle') {
    reporter = replace(reporter, 'onBegin(config)', 'onConfigure(config)');
  } else if (kind === 'lost-fault-snapshot') {
    source = replace(source, 'return codes;', 'return [];');
  } else {
    const predicate =
      kind === 'literal-classifier'
        ? 'diagnostic.test(candidate)'
        : '(typeof collapsed.event === "string" && collapsed.event.startsWith("recipe_create_ci_")) || collapsed.coverage === "prefix_only"';
    source = replace(
      source,
      'envelope = diagnosticEnvelope(candidate);',
      `const collapsed = JSON.parse(candidate); envelope = {value: collapsed, candidate: ${predicate}, duplicate: false};`,
    );
  }
  put(root, 'mutant/recipe-create-evidence.mjs', source);
  put(root, 'mutant/recipe-create-reporter.mjs', reporter);
  return join(root, 'mutant/recipe-create-reporter.mjs');
}
async function counterfactualScene(kind, reporterFile) {
  if (kind === 'public-lifecycle') {
    return ready(
      T,
      [phase()],
      undefined,
      (adapter) => {
        adapter.onStdErr(`[WebServer] ${line(enabled)}`);
      },
      reporterFile,
    );
  }
  const beforeFinish =
    kind === 'lost-fault-snapshot'
      ? sinkOutageRecovery
      : (adapter) => {
          const raw =
            kind === 'literal-classifier'
              ? line({ ...enabled, seq: 3, state: 'capped', reason: 'events' })
                  .toString('utf8')
                  .replace('recipe_create_ci_capture', String.raw`recipe_\u0063reate_ci_capture`)
              : duplicateDiscriminators('encoded-middle').raw;
          adapter.onStdErr(`[WebServer] ${raw}`);
        };
  const scene = await ready(T, [enabled, phase()], beforeFinish, undefined, reporterFile);
  return { ...scene, result: execute(script, ['retain', scene.root]) };
}
function assertScene(kind, scene) {
  if (kind === 'public-lifecycle') {
    expect(scene.reporter.capture, 'public-adapter-capture-initialized').toBeDefined();
    const result = execute(script, ['retain', scene.root]);
    expect(result.status, result.stderr).toBe(0);
  } else {
    expectRefusal(scene.result, 'capture_failed', `source-control-${kind}-must-refuse`);
  }
}
function removeTree(path) {
  // Only test-created roots are passed; enumerate each concrete child for cleanup.
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) removeTree(child);
    else unlinkSync(child);
  }
  rmdirSync(path);
}
afterEach(() => {
  for (const reporter of reporters.splice(0)) {
    for (const fd of Object.values(reporter.capture?.fds ?? {})) closeSync(fd);
  }
  for (const root of roots.splice(0)) removeTree(root);
});

describe('recipe-create availability CLI (bootstrap, not backend activation)', () => {
  it('dispatches complete absence explicitly, without compiled or receipt credit', () => {
    const root = fixture();
    const prepare = execute(script, ['prepare', root]);
    expect(prepare.status, prepare.stderr).toBe(0);
    expect(prepare.stdout).toContain(
      'feature_absent compiled_not_applicable receipt_not_applicable',
    );
    const proof = execute(compiled, [root]);
    expect(proof.status, proof.stderr).toBe(0);
    expect(proof.stdout).toContain('compiled_not_applicable');
    const retained = execute(script, ['retain', root]);
    expect(retained.status, retained.stderr).toBe(0);
    expect(
      JSON.parse(
        readFileSync(join(root, 'playwright-report/recipe-create-evidence/summary.json'), 'utf8'),
      ),
    ).toEqual({
      state: 'feature_absent',
      compiled: 'compiled_not_applicable',
      receipt: 'receipt_not_applicable',
    });
  });

  it('reaches source-present dispatch and refuses an absent compiled binding', () => {
    const root = fixture(true);
    const prepare = execute(script, ['prepare', root]);
    expect(prepare.status, prepare.stderr).toBe(0);
    expect(prepare.stdout).toContain('feature_present compiled_required receipt_required');
    const proof = execute(compiled, [root]);
    expectRefusal(proof, 'unsupported');
    expect(existsSync(join(runDirectory(root), 'compiled.json'))).toBe(false);
  });

  // Seven bounded child checks use independent append-only evidence fixtures.
  it('reports the changed immutable binding dimension before refusing server JavaScript corruption', () => {
    const root = fixture();
    const prepared = execute(script, ['prepare', root]);
    expect(prepared.status, prepared.stderr).toBe(0);
    const path = join(root, '.next/server/chunks/1.js');
    const original = readFileSync(path, 'utf8');
    const changed = original.replace('exports.id=1', 'exports.id=2');
    expect(Buffer.byteLength(changed)).toBe(Buffer.byteLength(original));
    writeFileSync(path, changed);
    expectRefusal(
      execute(compiled, [root]),
      'artifact_mismatch',
      'probe-server-JS-change-must-refuse',
    );
    const result = execute(script, ['retain', root]);
    expectRefusal(result, 'artifact_mismatch', 'server-JS-change-must-refuse');
    const observation = result.stdout
      .split('\n')
      .filter(Boolean)
      .map((text) => JSON.parse(text))
      .find((record) => record.event === 'recipe_create_artifact_binding');
    expect(observation.changed).toContain('artifact');
    expect(observation.changed).not.toContain('serverBytes');
    const renamed = fixture();
    expect(execute(script, ['prepare', renamed]).status).toBe(0);
    renameSync(
      join(renamed, '.next/server/chunks/1.js'),
      join(renamed, '.next/server/chunks/2.js'),
    );
    expectRefusal(
      execute(script, ['retain', renamed]),
      'artifact_mismatch',
      'server-JS-rename-must-refuse',
    );
    const changedBuild = fixture();
    expect(execute(script, ['prepare', changedBuild]).status).toBe(0);
    put(changedBuild, '.next/BUILD_ID', 'changed-build\n');
    expectRefusal(
      execute(script, ['retain', changedBuild]),
      'artifact_mismatch',
      'build-identity-change-must-refuse',
    );
  }, 30_000);

  it('retains complete source/artifact absence across fixed runtime-data growth through the real lifecycle', () => {
    const root = fixture();
    const prepared = execute(script, ['prepare', root]);
    expect(prepared.status, prepared.stderr).toBe(0);
    const probe = execute(compiled, [root]);
    expect(probe.status, probe.stderr).toBe(0);
    expect(probe.stdout).toContain('compiled_not_applicable');
    for (const [path, data] of runtimeCacheFiles) put(root, path, data);
    const changedProbe = execute(compiled, [root]);
    expect(changedProbe.status, changedProbe.stderr).toBe(0);
    expect(changedProbe.stdout).toContain('compiled_not_applicable');
    const retained = execute(script, ['retain', root]);
    expect(retained.status, 'bounded runtime data is not implementation identity').toBe(0);
    expect(retained.stdout).toContain(
      'feature_absent compiled_not_applicable receipt_not_applicable',
    );
    const source = readFileSync(script, 'utf8');
    const anchor = 'sameApplicability(state, actual)';
    expect(source.split(anchor)).toHaveLength(2);
    const old = fixture();
    expect(execute(script, ['prepare', old]).status).toBe(0);
    for (const [path, data] of runtimeCacheFiles) put(old, path, data);
    const mutant = join(old, 'old-resource-equality.mjs');
    put(
      old,
      'old-resource-equality.mjs',
      source.replace(anchor, 'line(state).equals(line(actual))'),
    );
    expectRefusal(
      execute(mutant, ['retain', old]),
      'artifact_mismatch',
      'old-resource-equality-must-reject',
    );
    console.info(
      JSON.stringify({
        event: 'recipe_create_resource_identity_control',
        boundedRuntimeData: 'retained',
        oldEquality: 'named_artifact_mismatch',
        credit: 'compiled_not_applicable',
      }),
    );
  }, 30_000);

  it('refuses executable and unknown additions inside runtime-data namespaces', () => {
    for (const path of [
      `${fetchCachePath}.js`,
      `${manifestCachePath}.js`,
      '.next/cache/fetch-cache/not-a-hashed-key',
      '.next/cache/unknown.bin',
      `${manifestCachePath}.meta.extra`,
      `${routeCacheRoot}/${'b'.repeat(64)}/$/manifest.webmanifest.body`,
      `${routeCacheRoot}/${sitemapOwner}/$/sitemap.xml.body`,
    ]) {
      const root = fixture();
      expect(execute(script, ['prepare', root]).status).toBe(0);
      put(root, path, 'synthetic unrecognized data\n');
      expectRefusal(
        execute(script, ['retain', root]),
        'artifact_mismatch',
        'unrecognized-runtime-member-must-refuse',
      );
    }
  }, 30_000);

  it.each(['removed', 'renamed'])('refuses a %s runtime-data member', (mode) => {
    const root = fixture();
    put(root, fetchCachePath, 'synthetic original cache data\n');
    expect(execute(script, ['prepare', root]).status).toBe(0);
    if (mode === 'removed') unlinkSync(join(root, fetchCachePath));
    else
      renameSync(
        join(root, fetchCachePath),
        join(root, `.next/cache/fetch-cache/${'b'.repeat(64)}`),
      );
    expectRefusal(
      execute(script, ['retain', root]),
      'artifact_mismatch',
      'runtime-member-removal-must-refuse',
    );
  });

  it('rechecks the unchanged expanded-byte cap at its exact threshold and one byte beyond', () => {
    for (const extra of [0, 1]) {
      const root = fixture();
      expect(execute(script, ['prepare', root]).status).toBe(0);
      const initial = JSON.parse(
        readFileSync(join(runDirectory(root), 'applicability.json'), 'utf8'),
      );
      put(root, fetchCachePath, '');
      truncateSync(join(root, fetchCachePath), limits.expanded - initial.expandedBytes + extra);
      const result = execute(script, ['retain', root]);
      if (extra === 0) expect(result.status, result.stderr).toBe(0);
      else expectRefusal(result, 'truncated', 'expanded-byte-overflow-must-refuse');
    }
  }, 30_000);

  it.each(['partial', 'renamed', 'compiled-only'])(
    'refuses the %s corrupted-positive input through prepare',
    (mode) => {
      const root = fixture(mode !== 'compiled-only');
      if (mode === 'partial') unlinkSync(join(root, 'src/server/recipes/create-ci-diagnostics.ts'));
      if (mode === 'renamed')
        put(
          root,
          'src/server/recipes/actions.ts',
          "import { observeCreateRecipe as other, recordCreatePhase } from './create-ci-diagnostics'; other(); recordCreatePhase();",
        );
      if (mode === 'compiled-only')
        put(root, '.next/server/chunks/1.js', "'recipe_create_ci_phase';");
      expectRefusal(
        execute(script, ['prepare', root]),
        mode === 'compiled-only' ? 'artifact_mismatch' : 'source_mismatch',
      );
    },
  );
});

describe('recipe-create closed transport', () => {
  it('initializes through the actual public Reporter adapter and replays deferred startup stderr', async () => {
    const { root, reporter } = await ready(T, [phase()], undefined, (adapter, publicReporter) => {
      adapter.onStdErr(`[WebServer] ${line(enabled)}`);
      expect(publicReporter.capture).toBeUndefined();
    });
    expect(reporter.capture, 'public onBegin(config, suite) must initialize capture').toBeDefined();
    expect(reporter.capture.records).toBe(2);
    const result = execute(script, ['retain', root]);
    expect(result.status, result.stderr).toBe(0);
    const output = JSON.parse(
      readFileSync(join(root, 'playwright-report/recipe-create-evidence/summary.json'), 'utf8'),
    );
    expect(output.state).toBe('fixture_candidate');
  });

  it('refuses missing lifecycle status when the public adapter ends before onBegin', async () => {
    const root = fixture(true);
    const state = applicability(root);
    metadataWrite(root, 'applicability.json', state);
    metadataWrite(root, 'compiled.json', { state: 'proved', artifact: state.artifact, cases });
    const reporter = await loadConfigured(root);
    const adapter = reporter.adapter;
    adapter.onConfigure({ projects: [project] });
    adapter.onStdErr(`[WebServer] ${line(enabled)}`);
    await adapter.onEnd({ status: 'failed' });
    expectRefusal(execute(script, ['retain', root]), 'missing');
    const output = JSON.parse(
      readFileSync(join(root, 'playwright-report/recipe-create-evidence/summary.json'), 'utf8'),
    );
    expect(output.state).toBe('unknown');
  });

  it('accepts known envelopes and rejects schema drift, accessors and hidden extra keys', () => {
    expect(decode(enabled)).toEqual(enabled);
    expect(decode(phase())).toEqual(phase());
    for (const value of [
      { ...enabled, v: 3 },
      { ...enabled, private: 'CANARY' },
      { ...phase(), phase: 'other' },
      { ...phase(), outcome: 'ok' },
      { ...phase(), seq: 4097 },
      { ...phase(), fixture_nonce: 1 },
      { ...enabled, state: 'capped', reason: 'none' },
      { ...enabled, pid: 0 },
      Object.defineProperty({ ...enabled }, 'private', { value: 'CANARY' }),
      Object.defineProperty({}, 'v', {
        get() {
          throw new Error('must not execute');
        },
      }),
    ])
      expect(decode(value)).toBeUndefined();
    const samples = conformanceSamples();
    expect(samples.some((v) => decode(v))).toBe(true);
    expect(samples.some((v) => !decode(v))).toBe(true);
  });

  it('preserves bytes in the model fanout around the installed public adapter', async () => {
    const root = fixture(true);
    const reporter = await loadConfigured(root);
    const record = line(phase()).toString('utf8');
    const chunks = [
      Buffer.from(`[WebServer] ${line(enabled)}`),
      Buffer.from(`\u001b[2m[WebServer] \u001b[22m${record.slice(0, 40)}`),
      Buffer.from(`[WebServer] ${record.slice(40)}`),
      Buffer.from(
        '[WebServer] ordinary PRIVATE_CANARY\n[WebServer] {"message":"PRIVATE_CANARY"}\n' +
          String.raw`[WebServer] {"message":"PRIVATE_\u0043ANARY"}` +
          '\n' +
          '[WebServer] {"payload":{"event":"recipe_create_ci_capture","coverage":"prefix_only"},"event":"ordinary","coverage":"ordinary"}\n' +
          '[WebServer] {"message":"escaped quote: \\"; braces: {}; PRIVATE_CANARY"}\n',
      ),
    ];
    const before = [];
    const after = [];
    const expected = chunks.map((chunk) => Buffer.from(chunk));
    reporter.adapter.onConfigure({ projects: [project] });
    reporter.adapter.onBegin({});
    for (const chunk of chunks) {
      before.push(Buffer.from(chunk));
      reporter.adapter.onStdErr(chunk);
      after.push(Buffer.from(chunk));
    }
    await reporter.adapter.onEnd({ status: 'passed' });
    expect(before).toEqual(expected);
    expect(after).toEqual(expected);
    expect(chunks).toEqual(expected);
    const events = readFileSync(join(runDirectory(root), 'events.ndjson'), 'utf8');
    expect(events).toBe(Buffer.concat([line(enabled), line(phase())]).toString('utf8'));
    expect(events).not.toContain('PRIVATE_CANARY');
    expect(reporter.printsToStdio()).toBe(false);
    expect(reporter.capture.faults.size).toBe(0);
    expect(reporter.capture.bytes).toBe(Buffer.concat(chunks.slice(0, 3)).length);
  });

  it('loads the configured reporter and stdio fallback through the real no-browser CLI runner', () => {
    const root = fixture(true);
    put(
      root,
      'list-fixture.spec.mjs',
      "import { test } from '@playwright/test'; test('reporter lifecycle fixture', () => {});",
    );
    const config = join(root, 'playwright.config.mjs');
    put(
      root,
      'playwright.config.mjs',
      `export default {
      testDir: '.', testMatch: 'list-fixture.spec.mjs',
      reporter: [[${JSON.stringify(reporterPath)}, {root: ${JSON.stringify(root)}}]],
      projects: [{name:'chromium'}],
    };`,
    );
    const cli = join(dirname(playwrightRequire.resolve('playwright/package.json')), 'cli.js');
    const result = execute(cli, ['test', '--list', '--config', config]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('1 test in 1 file');
    const control = readFileSync(join(runDirectory(root), 'control.ndjson'), 'utf8')
      .trimEnd()
      .split('\n')
      .map((text) => JSON.parse(text));
    expect(control.map((record) => record.kind)).toEqual(['begin', 'end']);
    expect(control.every((record) => record.faults.length === 0)).toBe(true);
    expect(control.at(-1).records).toBe(0);
  });

  it('delivers complete worker streams to a real configured companion without consuming diagnostic bytes', () => {
    const root = fixture(true);
    const stdout = 'fixed worker stdout first\nfixed worker stdout second\n';
    const stderr =
      'fixed worker stderr first\n' +
      `[WebServer] ${line(enabled)}[WebServer] ${line(phase())}` +
      'fixed worker stderr last\n';
    put(
      root,
      'fanout-fixture.spec.mjs',
      `
import { test } from '@playwright/test';
test('real companion worker fixture', async () => {
  await Promise.all([
    new Promise((resolve, reject) => process.stdout.write(${JSON.stringify(stdout)}, error => error ? reject(error) : resolve())),
    new Promise((resolve, reject) => process.stderr.write(${JSON.stringify(stderr)}, error => error ? reject(error) : resolve())),
  ]);
});
`,
    );
    put(
      root,
      'companion.mjs',
      `
import { openSync, writeSync, closeSync } from 'node:fs';
import { join } from 'node:path';
export default class Companion {
  constructor(options) {
    this.fds = {out:openSync(join(options.root,'companion.out'),'wx'),err:openSync(join(options.root,'companion.err'),'wx')};
    this.bytes = {out:0,err:0};
  }
  printsToStdio() { return false; }
  append(stream, chunk, test) {
    if (test?.title !== 'real companion worker fixture') return;
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk,'utf8');
    this.bytes[stream] += bytes.length;
    if (this.bytes[stream] > 8192 || writeSync(this.fds[stream],bytes) !== bytes.length) throw Error('companion-boundary');
  }
  onStdOut(chunk,test) { this.append('out',chunk,test); }
  onStdErr(chunk,test) { this.append('err',chunk,test); }
  onEnd() { for (const fd of Object.values(this.fds)) closeSync(fd); }
}
`,
    );
    const config = join(root, 'playwright.config.mjs');
    put(
      root,
      'playwright.config.mjs',
      `export default {
      testDir: '.', testMatch: 'fanout-fixture.spec.mjs', workers: 1,
      reporter: [
        [${JSON.stringify(reporterPath)}, {root: ${JSON.stringify(root)}}],
        [${JSON.stringify(join(root, 'companion.mjs'))}, {root: ${JSON.stringify(root)}}],
      ],
      projects: [{name:'chromium'}],
    };`,
    );
    const cli = join(dirname(playwrightRequire.resolve('playwright/package.json')), 'cli.js');
    const result = execute(cli, ['test', '--config', config]);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(root, 'companion.out'))).toEqual(Buffer.from(stdout, 'utf8'));
    expect(readFileSync(join(root, 'companion.err'))).toEqual(Buffer.from(stderr, 'utf8'));
    const control = readFileSync(join(runDirectory(root), 'control.ndjson'), 'utf8')
      .trimEnd()
      .split('\n')
      .map((text) => JSON.parse(text));
    expect(control.map((record) => record.kind)).toEqual(['begin', 'end']);
    expect(control.every((record) => record.faults.length === 0)).toBe(true);
    // Test-associated worker stderr is not admissible server phase evidence.
    expect(control.at(-1).records).toBe(0);
    expect(readFileSync(join(runDirectory(root), 'events.ndjson'))).toEqual(Buffer.alloc(0));
    console.info(
      JSON.stringify({
        event: 'recipe_create_companion_control',
        scope: 'worker',
        stdoutBytes: Buffer.byteLength(stdout, 'utf8'),
        stderrBytes: Buffer.byteLength(stderr, 'utf8'),
        perStreamBytesAndOrder: 'equal',
        serverPhaseRecords: 0,
      }),
    );
  }, 30_000);

  it.each(['schema', 'framing', 'partial', 'late', 'truncated', 'sink'])(
    'keeps %s sticky beside valid selected evidence',
    async (mode) => {
      const { root, reporter } = await ready();
      if (mode === 'schema')
        reporter.onStdErr(
          '[WebServer] {"event":"recipe_create_ci_phase","v":99,"canary":"PRIVATE_CANARY"}\n',
        );
      if (mode === 'framing') reporter.onStdErr(`OTHER ${line(phase())}`);
      if (mode === 'partial') {
        reporter.capture.ended = false;
        reporter.onStdErr('[WebServer] {"event":"recipe_create_ci_phase"');
        reporter.onEnd();
      }
      if (mode === 'late') reporter.onStdErr(`[WebServer] ${line(phase())}`);
      if (mode === 'truncated')
        reporter.onStdErr(
          '[WebServer] {"event":"recipe_create_ci_phase","canary":"' +
            'x'.repeat(limits.candidate) +
            '"}\n',
        );
      if (mode === 'sink') {
        closeSync(reporter.capture.fds['events.ndjson']);
        delete reporter.capture.fds['events.ndjson'];
        reporter.onStdErr(`[WebServer] ${line(phase())}`);
      }
      expectRefusal(execute(script, ['retain', root]), 'capture_failed');
      const persisted = ['events.ndjson', 'control.ndjson', 'ledger.ndjson']
        .map((name) => readFileSync(join(runDirectory(root), name), 'utf8'))
        .join('');
      expect(persisted).not.toContain('PRIVATE_CANARY');
    },
  );

  it.each(['capped', 'damaged'])(
    'refuses an escaped semantic %s record beside a valid selected peer',
    async (mode) => {
      const fault = { ...enabled, seq: 3, state: 'capped', reason: 'events' };
      const damaged = mode === 'damaged' ? { ...fault, v: 99 } : fault;
      const raw = line(damaged)
        .toString('utf8')
        .replace('recipe_create_ci_capture', String.raw`recipe_\u0063reate_ci_capture`);
      expect(JSON.parse(raw)).toEqual(damaged);
      expect(raw).not.toContain('recipe_create_ci_');
      if (mode === 'capped') expect(decode(JSON.parse(raw))).toEqual(fault);
      else expect(decode(JSON.parse(raw))).toBeUndefined();
      const { root, reporter } = await ready(T, [enabled, phase()], (adapter) => {
        adapter.onStdErr(`[WebServer] ${raw}`);
      });
      expect(reporter.capture.faults.has('late')).toBe(false);
      expect(reporter.capture.records).toBe(2);
      expectRefusal(execute(script, ['retain', root]), 'capture_failed');
      expect(reporter.capture.faults.has('schema')).toBe(true);
      const retained = JSON.parse(
        readFileSync(join(root, 'playwright-report/recipe-create-evidence/summary.json'), 'utf8'),
      );
      expect(retained.state).toBe('unknown');
    },
  );

  it.each(['plain', 'encoded', 'encoded-middle'])(
    'refuses %s duplicate event/coverage overwrites beside a valid selected peer',
    async (mode) => {
      const { fault, prefix, raw } = duplicateDiscriminators(mode);
      expect(decode(JSON.parse(prefix))).toEqual(fault);
      expect(Buffer.byteLength(raw, 'utf8')).toBeLessThanOrEqual(limits.line);
      expect(Buffer.byteLength(`[WebServer] ${raw}`, 'utf8')).toBeLessThanOrEqual(limits.candidate);
      const collapsed = JSON.parse(raw);
      expect(collapsed.event).toBe('ordinary');
      expect(collapsed.coverage).toBe('ordinary');
      expect(decode(collapsed)).toBeUndefined();
      if (mode !== 'plain') {
        expect(raw).not.toContain('recipe_create_ci_');
        expect(raw).not.toContain('prefix_only');
      }
      const { root, reporter } = await ready(T, [enabled, phase()], (adapter) => {
        adapter.onStdErr(`[WebServer] ${raw}`);
      });
      expect(reporter.capture.records).toBe(2);
      expect(reporter.capture.faults.has('late')).toBe(false);
      expectRefusal(execute(script, ['retain', root]), 'capture_failed');
      expect(reporter.capture.faults.has('schema')).toBe(true);
      const output = JSON.parse(
        readFileSync(join(root, 'playwright-report/recipe-create-evidence/summary.json'), 'utf8'),
      );
      expect(output.state).toBe('unknown');
      expect(readFileSync(join(runDirectory(root), 'events.ndjson'), 'utf8')).toBe(
        Buffer.concat([line(enabled), line(phase())]).toString('utf8'),
      );
    },
  );

  it('persists a latched event/control sink outage after recovery instead of certifying the surviving peer', async () => {
    const { root, reporter } = await ready(T, [enabled, phase()], sinkOutageRecovery);
    const control = readFileSync(join(runDirectory(root), 'control.ndjson'), 'utf8')
      .trimEnd()
      .split('\n')
      .map((text) => JSON.parse(text));
    expect(control.map((record) => record.kind)).toEqual(['begin', 'end']);
    expect(reporter.capture.receipts).toBe(1);
    expectRefusal(execute(script, ['retain', root]), 'capture_failed');
    expect(control.at(-1).faults).toEqual(['capture_failed']);
    const checkpoint = JSON.parse(readFileSync(join(runDirectory(root), 'ledger.ndjson'), 'utf8'));
    expect(checkpoint.faults).toEqual(['capture_failed']);
  });

  it('rejects duplicate JSON keys and counts the receipt in physical UTF8 bytes', () => {
    const bytes = Buffer.from(JSON.stringify(receiptValue()));
    expect(receipt(bytes, 2, 0)).toEqual(receiptValue());
    expect(() =>
      receipt(Buffer.from('{"schema":1,' + bytes.toString('utf8').slice(1)), 2, 0),
    ).toThrow('receipt_integrity');
    expect(() => receipt(Buffer.from(' '.repeat(limits.line) + bytes), 2, 0)).toThrow(
      'receipt_integrity',
    );
  });

  it('refuses a ninth stream without allocating or retaining it', async () => {
    const root = fixture(true);
    const reporter = await configured(root);
    for (let pid = 1; pid <= 9; pid++) {
      reporter.onStdErr(`[WebServer] ${line({ ...enabled, pid })}`);
    }
    expect(reporter.capture.records).toBe(8);
    expect(reporter.capture.streams.size).toBe(8);
    expect(reporter.capture.faults.has('truncated')).toBe(true);
  });

  it('enforces accepted-record and physical framing-byte quotas independently', async () => {
    for (const fragmented of [false, true]) {
      const root = fixture(true);
      const reporter = await configured(root);
      let acceptedPhysical = 0;
      for (let index = 0; index <= limits.records; index++) {
        const text = line(
          phase(T, 1 + (index % 4096), {
            pid: 1 + Math.floor(index / 4096),
          }),
        ).toString('utf8');
        const chunks = fragmented ? text.match(/[\s\S]{1,10}/g) : [text];
        const before = reporter.capture.records;
        const framed = chunks.map((part) => `[WebServer] ${part}`);
        for (const part of framed) reporter.onStdErr(part);
        if (reporter.capture.records > before) {
          acceptedPhysical += Buffer.byteLength(framed.join(''), 'utf8');
        } else {
          expect(reporter.capture.faults.has('truncated')).toBe(true);
          if (fragmented) {
            expect(reporter.capture.records).toBeLessThan(limits.records);
            expect(acceptedPhysical + Buffer.byteLength(framed.join(''), 'utf8')).toBeGreaterThan(
              limits.events,
            );
          } else expect(reporter.capture.records).toBe(limits.records);
          break;
        }
      }
      expect(reporter.capture.bytes).toBe(acceptedPhysical);
      expect(reporter.capture.bytes).toBeLessThanOrEqual(limits.events);
      expect(reporter.capture.faults.has('truncated')).toBe(true);
    }
  }, 30_000);

  it('counts framing/newlines against inbound and metadata caps without rolling loss', async () => {
    const root = fixture(true);
    const reporter = await configured(root);
    const full = '[WebServer] ' + 'x'.repeat(limits.inbound - 13) + '\n';
    expect(Buffer.byteLength(full, 'utf8')).toBe(limits.inbound);
    reporter.onStdErr(full);
    expect(reporter.capture.faults.has('truncated')).toBe(false);
    reporter.onStdErr('[WebServer] x\n');
    expect(reporter.capture.faults.has('truncated')).toBe(true);
    const control = join(runDirectory(root), 'control.ndjson');
    const existing = readFileSync(control).length;
    const probe = line({ kind: 'probe', faults: [...reporter.capture.faults].sort() });
    put(
      root,
      'ci-artifact/recipe-create-evidence/run/applicability.json',
      Buffer.alloc(limits.metadata - existing - probe.length, 32),
    );
    reporter.capture.control({ kind: 'probe' });
    const before = readFileSync(control);
    expect(() => reporter.capture.control({ kind: 'probe' })).toThrow('truncated');
    expect(readFileSync(control)).toEqual(before);
  });
});

describe('independent receipt ledger and real finalizer dispatch', () => {
  it('retains T with its observed server phase through the synthetic contract wiring', async () => {
    const { root } = await ready();
    const retained = execute(script, ['retain', root]);
    expect(retained.status, retained.stderr).toBe(0);
    const summary = JSON.parse(
      readFileSync(join(root, 'playwright-report/recipe-create-evidence/summary.json'), 'utf8'),
    );
    expect(summary.state).toBe('fixture_candidate');
    expect(summary.coverage).toBe('prefix_only');
    expect(summary.receipts).toEqual([receiptValue()]);
    expect(summary.conformance.accepted).toBeGreaterThan(0);
    expect(summary.conformance.rejected).toBeGreaterThan(0);
  });

  it.each([
    'nonce',
    'worker',
    'retry',
    'save',
    'missing',
    'duplicate',
    'key',
    'identity',
    'repeat',
  ])('refuses raw %s corruption without changing the prior onTestEnd ledger', async (mode) => {
    const { root } = await ready();
    const ledger = readFileSync(join(runDirectory(root), 'ledger.ndjson'));
    const path = join(root, 'playwright-report/results.json');
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    const spec = raw.suites[0].specs[0];
    const result = spec.tests[0].results[0];
    const value = receiptValue();
    if (mode === 'nonce') value.fixture_nonce = U;
    if (mode === 'worker') value.worker = 3;
    if (mode === 'retry') value.retry = 1;
    if (mode === 'save') value.save = 2;
    result.attachments[0].body = Buffer.from(JSON.stringify(value)).toString('base64');
    if (mode === 'missing') result.attachments = [];
    if (mode === 'duplicate') result.attachments.push(result.attachments[0]);
    if (mode === 'key')
      result.attachments[0].body = Buffer.from(
        '{"schema":1,' + JSON.stringify(value).slice(1),
      ).toString('base64');
    if (mode === 'identity') spec.id = 'other-test';
    if (mode === 'repeat') raw.config.projects[0].repeatEach = 2;
    writeFileSync(path, line(raw));
    expectRefusal(execute(script, ['retain', root]), 'receipt_integrity');
    expect(readFileSync(join(runDirectory(root), 'ledger.ndjson'))).toEqual(ledger);
  });

  it.each([T, V])('cannot fill selected nonce %s from a positive U phase', async (n) => {
    const { root } = await ready(n, [enabled, phase(U)]);
    expectRefusal(execute(script, ['retain', root]), 'candidate_integrity');
  });

  it('cannot certify a selected phase without its matching enabled stream', async () => {
    const { root } = await ready(T, [phase(T)]);
    expectRefusal(execute(script, ['retain', root]), 'candidate_integrity');
  });
});

describe('named source counterfactuals through the installed adapter and real finalizer', () => {
  it.each([
    'public-lifecycle',
    'literal-classifier',
    'collapsed-discriminators',
    'lost-fault-snapshot',
  ])(
    'kills %s at the same named assertion as its intact positive control',
    async (kind) => {
      const intact = await counterfactualScene(kind, reporterPath);
      assertScene(kind, intact);
      const mutant = await counterfactualScene(kind, counterfactualReporter(kind));
      if (kind !== 'public-lifecycle') {
        expect(
          mutant.result.status,
          'mutant must reach finalization, not a loader/spawn error',
        ).toBe(0);
        const summary = JSON.parse(
          readFileSync(
            join(mutant.root, 'playwright-report/recipe-create-evidence/summary.json'),
            'utf8',
          ),
        );
        expect(summary.state).toBe('fixture_candidate');
      }
      const assertion =
        kind === 'public-lifecycle'
          ? 'public-adapter-capture-initialized'
          : `source-control-${kind}-must-refuse`;
      expect(() => assertScene(kind, mutant)).toThrow(assertion);
      console.info(
        JSON.stringify({
          event: 'recipe_create_source_counterfactual',
          kind,
          assertion,
          intact: 'passed',
          mutant: 'named_assertion_rejected',
        }),
      );
    },
    30_000,
  );
});

describe('compiled probe boundary controls (not production bundle proof)', () => {
  const modelFactory = `(module, exports, runtime) => {
    if (typeof __dirname !== "undefined") throw new Error("entry-directory-exposure");
    module.exports = { observe: (input, operation) => {
      if (!runtime.b.href.endsWith("/server/chunks/")) throw new Error("runtime-url-base-shape");
      return operation();
    }};
  }`;
  function runtimeFixture(
    text = runtimeModel,
    factory = modelFactory,
    registrationCall = 'r.C(t)',
  ) {
    const root = fixture();
    const file = (name, code) => {
      put(root, `.next/${name}`, code);
      const bytes = Buffer.from(code);
      return { path: join(root, '.next', name), relative: name, bytes, hash: digest(bytes) };
    };
    const runtime = file('server/webpack-runtime.js', text);
    const entry = file(
      'server/entry.js',
      `"use strict";var t={};t.id=2;t.ids=[2];t.modules={9:${factory}};` +
        `var r=require("./webpack-runtime.js");${registrationCall};` +
        'var started=r.X(0,[],()=>{throw new Error("entry-startup-must-not-run")});module.exports=started;',
    );
    return {
      root,
      build: { files: [runtime, entry] },
      binding: {
        runtime,
        guard: { file: entry, id: '9' },
        observer: 'observe',
        closure: ['9'],
        wrappers: [registration(entry)],
      },
    };
  }

  function nativeCandidates(root, definitions) {
    return definitions.map((definition, index) => {
      const name = `server/chunks/${91 + index}.js`;
      const text = `"use strict";exports.id=${91 + index};exports.ids=[${91 + index}];exports.modules={7:${definition}};`;
      put(root, `.next/${name}`, text);
      const bytes = Buffer.from(text);
      const file = { path: join(root, '.next', name), relative: name, bytes, hash: digest(bytes) };
      const wrapper = registration(file);
      return { ...wrapper.modules[0], file, ast: wrapper.ast };
    });
  }
  function nativeOwner(
    root,
    {
      setup = '',
      tail = 'var started=r(r.s=999);module.exports=started;',
      cBefore = true,
      startup = '()=>{}',
      name = 'role-owner.js',
    } = {},
  ) {
    const ts = require('typescript');
    const text =
      `(()=>{${setup}var t={};t.id=90;t.ids=[90];` +
      `t.modules={7:(m)=>{m.exports=require("node:fs")},999:${startup},` +
      '2:(m,e,r)=>{const dependency=r(999);function lazy(a,b,r){return{get:()=>r()}}m.exports=dependency;}};' +
      `var r=require("./webpack-runtime.js");${cBefore ? 'r.C(t);' : ''}${tail}})();`;
    put(root, `.next/server/${name}`, text);
    const bytes = Buffer.from(text);
    const file = {
      path: join(root, '.next/server', name),
      relative: `server/${name}`,
      bytes,
      hash: digest(bytes),
    };
    const ast = ts.createSourceFile(
      file.path,
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    expect(ast.parseDiagnostics).toHaveLength(0);
    const entry = visit(ast, (n) => ts.isPropertyAssignment(n) && n.name.getText() === '7')[0];
    return { id: '7', node: entry.initializer, file, ast };
  }
  const nativeRuntime = (root) =>
    scanBuild(root).files.find(({ relative }) => relative === 'server/webpack-runtime.js');
  const diagnostic = (result) =>
    result.stderr
      .split('\n')
      .filter((text) => text.startsWith('{'))
      .map((text) => JSON.parse(text))
      .find((record) => record.event === 'recipe_create_probe_refusal');

  const modelExportHelper =
    'dispatch.d=(target,fields)=>{for(const key of Object.keys(fields))Object.defineProperty(target,key,{get:fields[key]})};';
  function dependencyFixture(extra = '', loader = 'r', runtimeExtra = '') {
    const root = fixture();
    const runtime = runtimeModel.replace(
      'dispatch.m = table;',
      'dispatch.m = table;' + modelExportHelper,
    );
    put(
      root,
      '.next/server/webpack-runtime.js',
      typeof runtimeExtra === 'function'
        ? runtimeExtra(runtime)
        : runtime.replace(
            'module.exports = dispatch;',
            runtimeExtra + 'module.exports = dispatch;',
          ),
    );
    put(
      root,
      '.next/server/chunks/1.js',
      `"use strict";exports.id=1;exports.ids=[1];exports.modules={1:(m,e,${loader})=>{
        const markers=["recipe_create_ci_phase","recipe_create_ci_capture","__heirloomCreateCiV2"];
        const dependency=${loader}(2);
        function lazy(a,b,${loader}){Object.defineProperty(a,b,{get(){return ${loader}()}})}
        ${extra}
        function read(name){return Object.getOwnPropertyDescriptor(process.env,name)?.value;}
        function observe(input,operation){
          const bypass=read("NEXT_PUBLIC_DEV_AUTH_BYPASS");
          const url=read("NEXT_PUBLIC_APP_URL");
          return operation();
        }
        ${loader}.d(e,{observe:()=>observe});
      },2:(m)=>{m.exports=2;},3:(m)=>{m.exports=3;}};`,
    );
    return root;
  }

  it('binds original outer literal dependencies without treating a getter callback as Webpack require', () => {
    const root = dependencyFixture();
    const build = scanBuild(root);
    const binding = resolveBinding(build);
    expect(binding.closure).toEqual(['1', '2']);
    const loaded = instantiate(build, binding, undefined, root);
    expect(loaded.observer({}, () => 'model-only')).toBe('model-only');
    expect(resolveBinding(scanBuild(dependencyFixture('', 'require'))).closure).toEqual(['1', '2']);
  });

  it.each([
    'function captured(){return r(3)}',
    'function captured({load=()=>r(3)}){}',
    'const object={get value(){return r(3)},method(){return r(3)}};',
  ])('retains the original require captured through nested scope: %s', (body) => {
    expect(resolveBinding(scanBuild(dependencyFixture(body))).closure).toEqual(['1', '2', '3']);
  });

  it.each([
    'function shadow(r){return r(987654321)}',
    'const shadow=(r=()=>{})=>r(987654321);',
    'const shadow=(...r)=>r(987654321);',
    'function shadow({load:r}){return r(987654321)}',
    'function shadow(r=r(987654321)){}',
    '{r(987654321);let r;}',
    'try{}catch(r){r(987654321)}',
    'try{}catch({load:r}){r(987654321)}',
    '{const {load:r=()=>{}}={};r(987654321)}',
    'function shadow(){r(987654321);var r;}',
    'r:for(;;){break r}',
    'const object={method(r){return r(987654321)},set value(r){r(987654321)}};',
  ])('does not invent a dependency from a proven lexical or hoisted shadow: %s', (body) => {
    expect(resolveBinding(scanBuild(dependencyFixture(body))).closure).toEqual(['1', '2']);
  });

  it.each([
    ['function captured(id){return r(id)}', 'dependency-id'],
    ['function captured(){return r()}', 'dependency-arity'],
    ['const alias=r;', 'dependency-binding'],
    ['r=()=>({});', 'dependency-binding'],
    ['consume(r);', 'dependency-binding'],
    ['const escaped={r};', 'dependency-binding'],
    ['var r;', 'dependency-binding'],
    ['r.d=()=>{};', 'dependency-binding'],
    ['r.call(null,3);', 'dependency-binding'],
    ['r.C({});', 'dependency-binding'],
    ['r.X(0,[],()=>{});', 'dependency-binding'],
    ['((eval))("r=()=>({})");', 'dependency-binding'],
  ])(
    'refuses dynamic or unprovable real require without executing its payload: %s',
    (body, stage) => {
      let failure;
      try {
        resolveBinding(scanBuild(dependencyFixture(body)));
      } catch (error) {
        failure = error;
      }
      expect(failure?.code).toBe('unsupported');
      expect(refusalRecord(failure)).toMatchObject({ stage, reason: 'shape_refused' });
    },
  );

  it('refuses an unprovable implicit loader argument when a dependency has no explicit loader parameter', () => {
    const root = dependencyFixture();
    const path = join(root, '.next/server/chunks/1.js');
    const original = readFileSync(path, 'utf8');
    const changed = original.replace(
      '2:(m)=>{m.exports=2;}',
      '2:function(m){m.exports=arguments[2](3);}',
    );
    expect(changed).not.toBe(original);
    put(root, '.next/server/chunks/1.js', changed);
    let failure;
    try {
      resolveBinding(scanBuild(root));
    } catch (error) {
      failure = error;
    }
    expect(failure?.code).toBe('unsupported');
    expect(refusalRecord(failure)).toMatchObject({
      stage: 'dependency-binding',
      reason: 'shape_refused',
    });
  });

  const helperRoles = (runtime, poison = false) =>
    runtime
      .replace(
        modelExportHelper,
        `dispatch.d=(target,fields)=>{
      for(var key in fields)dispatch.o(fields,key)&&!dispatch.o(target,key)&&
      Object.defineProperty(target,key,{enumerable:!0,get:fields[key]});};`,
      )
      .replace(
        'dispatch.n = prototype;',
        `dispatch.n=value=>{
      var selected=value&&value.__esModule?()=>value.default:()=>value;
      return dispatch.d(selected,{a:selected}),selected;};`,
      )
      .replace(
        'module.exports = dispatch;',
        `
    dispatch.o=(left,key)=>${poison ? 'dispatch.e(left)' : 'Object.prototype.hasOwnProperty.call(left,key)'};
    dispatch.r=target=>{
      "u">typeof Symbol&&Symbol.toStringTag&&Object.defineProperty(target,Symbol.toStringTag,{value:"Module"}),
      Object.defineProperty(target,"__esModule",{value:!0});
    };
    dispatch.nmd=record=>(record.paths=[],record.children||(record.children=[]),record);
    ${poison ? 'dispatch.e=id=>dispatch.f.require(id,[]);' : ''}
    module.exports = dispatch;`,
      );
  const indirectLoading = 'dispatch.e=id=>dispatch.f.require(id,[]);';

  it('proves original intrinsic, export, interop and module-data bodies rather than trusting their slot names', () => {
    const root = dependencyFixture(
      `
      r.n({__esModule:true,default:3});
      r.o(e,"model");
      r.r(e);
      r.nmd(m);
    `,
      'r',
      helperRoles,
    );
    const build = scanBuild(root);
    const binding = resolveBinding(build);
    expect(binding.closure).toEqual(['1', '2']);
    expect(instantiate(build, binding, undefined, root).observer({}, () => 'closed-model')).toBe(
      'closed-model',
    );
  });

  it.each([
    ['r.e(unknownChunk);', indirectLoading],
    ['r.u(unknownChunk);', indirectLoading + 'dispatch.u=id=>dispatch.e(id);'],
    [
      'r.u(e,{});',
      'dispatch.u=(target,fields)=>{var relay=dispatch.d;return relay(target,fields)};',
    ],
    ['void 0;', (runtime) => helperRoles(runtime, true)],
    ['r.o(e);', helperRoles],
  ])(
    'refuses indirect, aliased, transitive or wrong-arity selected helpers before execution: %s',
    (body, definitions) => {
      let failure;
      try {
        resolveBinding(scanBuild(dependencyFixture(body, 'r', definitions)));
      } catch (error) {
        failure = error;
      }
      expect(failure?.code).toBe('unsupported');
      expect(refusalRecord(failure)).toMatchObject({
        stage: 'dependency-binding',
        reason: 'shape_refused',
      });
    },
  );

  it('kills the old absence heuristic at the named indirect-loading refusal without invoking a helper or factory', () => {
    const root = dependencyFixture('r.e(unknownChunk);', 'r', indirectLoading);
    const source = readFileSync(compiled, 'utf8');
    const begin = source.indexOf('function runtimeHelpers(runtime) {');
    const end = source.indexOf('\nfunction moduleDependencies(', begin);
    expect(begin).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(begin);
    expect(source.split('function runtimeHelpers(runtime) {')).toHaveLength(2);
    const old = `function runtimeHelpers(runtime) {
      const {ast}=runtimeShape(runtime),checker=bindingChecker(ast);
      const exports=visit(ast,n=>assignment(n)&&property(n.left,'exports')&&identifier(n.left.expression,'module')&&ts.isIdentifier(n.right));
      if(exports.length!==1)unsupported();
      const owner=referenceSymbol(checker,exports[0].right),helpers=new Map();
      for(const node of visit(ast,assignment)){
        if(!ts.isPropertyAccessExpression(node.left)||!ts.isIdentifier(node.left.expression)||
          referenceSymbol(checker,node.left.expression)!==owner||
          (!ts.isArrowFunction(node.right)&&!ts.isFunctionExpression(node.right))||
          ['C','X'].includes(node.left.name.text))continue;
        const loading=visit(node.right.body,call=>ts.isCallExpression(call)&&
          (call.expression.kind===ts.SyntaxKind.ThisKeyword||
          (ts.isIdentifier(call.expression)&&referenceSymbol(checker,call.expression)===owner)));
        if(!loading.length)helpers.set(node.left.name.text,{arity:node.right.parameters.length});
      }
      return helpers;
    }\n`;
    const mutant = (source.slice(0, begin) + old + source.slice(end)).replace(
      "'./recipe-create-evidence.mjs'",
      JSON.stringify(pathToFileURL(script).href),
    );
    put(root, 'old-helper-absence.mjs', mutant);
    put(
      root,
      'closed-helper-control.mjs',
      `
      import assert from 'node:assert/strict';
      import {scanBuild} from ${JSON.stringify(pathToFileURL(script).href)};
      const {resolveBinding,refusalRecord}=await import(process.argv[2]);
      assert.throws(()=>resolveBinding(scanBuild(process.argv[3])),
        error=>error.code==='unsupported'&&refusalRecord(error).stage==='dependency-binding',
        'closed-helper-role-refuses-indirect-loading');
      console.log('closed-helper-role-refuses-indirect-loading:passed');
    `,
    );
    const driver = join(root, 'closed-helper-control.mjs');
    const positive = execute(driver, [pathToFileURL(compiled).href, root]);
    expect(positive.status, positive.stderr).toBe(0);
    expect(positive.stdout).toContain('closed-helper-role-refuses-indirect-loading:passed');
    const negative = execute(driver, [
      pathToFileURL(join(root, 'old-helper-absence.mjs')).href,
      root,
    ]);
    expect(negative.status).toBe(1);
    expect(negative.stderr).toContain('closed-helper-role-refuses-indirect-loading');
    expect(negative.stderr).toContain('Missing expected exception');
    console.info(
      JSON.stringify({
        event: 'recipe_create_helper_role_control',
        scope: 'independently_constructed_model',
        assertion: 'closed-helper-role-refuses-indirect-loading',
        intact: 'passed',
        oldAbsenceHeuristic: 'named_assertion_rejected',
        factoriesExecuted: 0,
        productionBundleCredit: false,
      }),
    );
  }, 30_000);

  it('kills the old text-only collector at the named lexical dependency assertion', () => {
    const root = dependencyFixture();
    const source = readFileSync(compiled, 'utf8');
    const anchor = 'const captured = symbol === binding;';
    expect(source.split(anchor)).toHaveLength(2);
    const mutant = source
      .replace(anchor, 'const captured = reference.text === parameter.name.text;')
      .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
    put(root, 'old-text-only-require.mjs', mutant);
    put(
      root,
      'lexical-require-control.mjs',
      `
      import assert from 'node:assert/strict';
      import {scanBuild} from ${JSON.stringify(pathToFileURL(script).href)};
      const {resolveBinding,refusalRecord}=await import(process.argv[2]);
      let binding,failure;
      try{binding=resolveBinding(scanBuild(process.argv[3]));}catch(error){failure=error;}
      if(failure)console.error(JSON.stringify(refusalRecord(failure)));
      assert.doesNotThrow(()=>{if(failure)throw failure;},
        'webpack-require-uses-original-parameter-declaration');
      assert.deepEqual(binding.closure,['1','2']);
      console.log('webpack-require-uses-original-parameter-declaration:passed');
    `,
    );
    const driver = join(root, 'lexical-require-control.mjs');
    const positive = execute(driver, [pathToFileURL(compiled).href, root]);
    expect(positive.status, positive.stderr).toBe(0);
    expect(positive.stdout).toContain('webpack-require-uses-original-parameter-declaration:passed');
    const negative = execute(driver, [
      pathToFileURL(join(root, 'old-text-only-require.mjs')).href,
      root,
    ]);
    expect(negative.status).toBe(1);
    expect(negative.stderr).toContain('webpack-require-uses-original-parameter-declaration');
    expect(negative.stderr).toContain('"stage":"dependency-arity"');
    expect(negative.stderr).toContain('"reason":"shape_refused"');
    console.info(
      JSON.stringify({
        event: 'recipe_create_lexical_dependency_control',
        scope: 'independently_constructed_model',
        assertion: 'webpack-require-uses-original-parameter-declaration',
        intact: 'passed',
        oldTextOnly: 'named_assertion_rejected',
        factoriesExecuted: 0,
        productionBundleCredit: false,
      }),
    );
  }, 30_000);

  it('refuses require bindings, aliases and mutations throughout a native provider envelope', () => {
    const ts = require('typescript');
    const provider = '(m) => { m.exports = require("node:fs"); }';
    const nodeIn = (prefix, suffix = '') => {
      const ast = ts.createSourceFile(
        'independent-native-scope-model.js',
        `${prefix}const candidate = ${provider};${suffix}`,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS,
      );
      expect(ast.parseDiagnostics).toHaveLength(0);
      return visit(ast, (n) => ts.isArrowFunction(n) && n.parameters[0]?.name.text === 'm')[0];
    };
    expect(nativeIdentity(nodeIn('const { require: other } = source;'))).toBe('node:fs');
    for (const [prefix, suffix] of [
      ['const { require } = source;'],
      ['const [require] = source;'],
      ['const { value: require = fallback } = source;'],
      ['const [...require] = source;'],
      ['try {} catch ({ require }) {', '}'],
      ['function outer({ require }) {', '}'],
      ['function require() {}'],
      ['import require from "provider";'],
      ['import { other as require } from "provider";'],
      ['import * as require from "provider";'],
      ['const alias = require;'],
      ['require = replacement;'],
      ['({ value: require } = source);'],
      ['require.cache = source;'],
      ['arguments[2] = replacement;'],
      ['const alias = arguments; alias[2] = replacement;'],
      ['with ({ require: replacement }) {', '}'],
      ['eval("var require = replacement");'],
    ])
      expect(nativeIdentity(nodeIn(prefix, suffix))).toBeUndefined();
  });

  it('refuses an unselected destructured-shadow provider through actual absent-source canary dispatch', () => {
    const root = fixture();
    nativeCandidates(root, ['(m)=>{m.exports=require("node:fs")}']);
    put(
      root,
      '.next/server/shadowed.js',
      '(()=>{const {require}=source;var t={};t.id=90;t.ids=[90];' +
        't.modules={7:(m)=>{m.exports=require("node:fs")}};' +
        'var r=require("./webpack-runtime.js");r.C(t);' +
        'var started=r.X(0,[],()=>{throw new Error("factory-must-not-run")});module.exports=started;})();',
    );
    expect(execute(script, ['prepare', root]).status).toBe(0);
    const assertProvenance = (result) => {
      expect(result.status, 'native-cohort-require-provenance').toBe(1);
      expect(diagnostic(result)).toMatchObject({
        stage: 'native-identity',
        reason: 'shape_refused',
      });
      expect(result.stdout).not.toContain('recipe_create_bootstrap_compatibility');
      expect(result.stderr).not.toContain('factory-must-not-run');
    };
    assertProvenance(execute(compiled, [root]));
    const source = readFileSync(compiled, 'utf8');
    const anchor = '!originalRequire(node)';
    expect(source.split(anchor)).toHaveLength(2);
    const old = source
      .replace(anchor, 'false')
      .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
    const path = join(root, 'old-require-provenance.mjs');
    put(root, 'old-require-provenance.mjs', old);
    const wrong = execute(path, [root]);
    expect(wrong.status, wrong.stderr).toBe(0);
    expect(wrong.stdout).toContain('"factoriesExecuted":0');
    expect(() => assertProvenance(wrong)).toThrow('native-cohort-require-provenance');
  }, 30_000);

  it('does not reclassify an all-invalid native cohort as exact-byte non-native code', () => {
    for (const definition of [
      '(m)=>{const alias=require;m.exports=alias("node:fs")}',
      '(m)=>{const request="node:fs";m.exports=require(request)}',
      '(m)=>{m.exports=require("node:fs").readFile}',
    ]) {
      const root = fixture();
      const candidates = nativeCandidates(root, [definition]);
      let refusal;
      try {
        selectOriginalFactory(candidates, nativeRuntime(root));
      } catch (error) {
        refusal = error;
      }
      expect(refusal?.code).toBe('unsupported');
      expect(refusalRecord(refusal).stage).toBe('native-identity');
    }
  });

  it('refuses transparent direct-eval envelopes without running them and ignores dormant sibling bodies', () => {
    const source = readFileSync(compiled, 'utf8');
    const anchor = "identifier(unparen(n.expression), 'eval')";
    expect(source.split(anchor)).toHaveLength(2);
    for (const callee of ['eval', '(eval)', '((eval))', 'dormant-sibling']) {
      const root = fixture();
      nativeCandidates(root, ['(m)=>{m.exports=require("node:fs")}']);
      const payload = '"var require = () => ({})"';
      const eager = callee === 'dormant-sibling' ? '' : `${callee}(${payload});`;
      const sibling =
        callee === 'dormant-sibling'
          ? `,8:()=>{((eval))(${payload});throw new Error("hostile-eval-must-not-run")}`
          : '';
      put(
        root,
        '.next/server/eval-envelope.js',
        `(()=>{${eager}var t={};t.id=90;t.ids=[90];` +
          `t.modules={7:(m)=>{m.exports=require("node:fs")}${sibling}};` +
          'var r=require("./webpack-runtime.js");r.C(t);' +
          'var started=r.X(0,[],()=>{throw new Error("hostile-eval-must-not-run")});module.exports=started;})();',
      );
      expect(execute(script, ['prepare', root]).status).toBe(0);
      const assertScope = (result) => {
        expect(result.status, 'native-cohort-transparent-direct-eval-must-refuse').toBe(1);
        expect(diagnostic(result)).toMatchObject({
          stage: 'native-identity',
          reason: 'shape_refused',
        });
        expect(result.stdout).not.toContain('recipe_create_bootstrap_compatibility');
        expect(result.stderr).not.toContain('hostile-eval-must-not-run');
      };
      const intact = execute(compiled, [root]);
      if (callee === 'dormant-sibling') {
        expect(intact.status, intact.stderr).toBe(0);
        expect(intact.stdout).toContain('"factoriesExecuted":0');
      } else {
        assertScope(intact);
        if (callee === 'eval') continue;
        const old = source
          .replace(anchor, "identifier(n.expression, 'eval')")
          .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
        const path = join(root, 'old-bare-eval.mjs');
        put(root, 'old-bare-eval.mjs', old);
        const wrong = execute(path, [root]);
        // The closed owner/effect guard now independently refuses this older mutant.
        assertScope(wrong);
      }
    }
  }, 30_000);

  it('recognizes a direct startup owner only as data and never selects or evaluates it', () => {
    const root = fixture();
    const genuine = nativeCandidates(root, ['(m)=>{m.exports=require("node:fs")}'])[0];
    const owner = nativeOwner(root);
    expect(() => registration(owner.file)).toThrow('unsupported');
    expect(selectOriginalFactory([owner, genuine], nativeRuntime(root))).toBe(genuine);
    expect(execute(script, ['prepare', root]).status).toBe(0);
    const result = execute(compiled, [root]);
    expect(result.status, result.stderr).toBe(0);
    const record = result.stdout
      .split('\n')
      .filter((text) => text.startsWith('{'))
      .map((text) => JSON.parse(text))
      .find((value) => value.event === 'recipe_create_bootstrap_compatibility');
    expect(record.factoriesExecuted).toBe(0);
    expect(record.table).not.toBe(owner.file.hash);
    expect(result.stdout).toContain('feature_absent compiled_not_applicable');
    const neutralRoot = fixture();
    const neutralGenuine = nativeCandidates(neutralRoot, [
      '(m)=>{m.exports=require("node:fs")}',
    ])[0];
    const neutralOwner = nativeOwner(neutralRoot, { setup: '(() => { (() => {})(); })();' });
    expect(selectOriginalFactory([neutralOwner, neutralGenuine], nativeRuntime(neutralRoot))).toBe(
      neutralGenuine,
    );
  }, 30_000);

  it('does not inherit a data-only owner role across changed bindings, ordering or extra calls', () => {
    for (const [tail, cBefore] of [
      ['var started=(r)(r.s=999);module.exports=started;', true],
      ['var started=other(other.s=999);module.exports=started;', true],
      ['var r=r(r.s=999);module.exports=r;', true],
      ['var started=r(r.s=999,0);module.exports=started;', true],
      ['var started=r(r.s=999);r.C(t);module.exports=started;', false],
      ['var started=r(r.s=999);extra();module.exports=started;', true],
    ]) {
      const root = fixture();
      const genuine = nativeCandidates(root, ['(m)=>{m.exports=require("node:fs")}'])[0];
      const owner = nativeOwner(root, { tail, cBefore });
      expect(() => selectOriginalFactory([owner, genuine], nativeRuntime(root))).toThrow(
        'unsupported',
      );
      expect(() => registration(owner.file)).toThrow('unsupported');
    }
    for (const setup of [
      'extra();',
      '(() => { new Unknown(); })();',
      '(() => { unknown`payload`; })();',
      '(() => { const carrier = source; })();',
    ]) {
      const root = fixture();
      const genuine = nativeCandidates(root, ['(m)=>{m.exports=require("node:fs")}'])[0];
      const owner = nativeOwner(root, { setup });
      expect(() => selectOriginalFactory([owner, genuine], nativeRuntime(root))).toThrow(
        'unsupported',
      );
    }
  });

  it('inspects eager sibling IIFEs instead of pruning them as dormant table definitions', () => {
    const source = readFileSync(compiled, 'utf8');
    const anchor = 'if (definitions.has(current) || role?.callbacks.has(current)) return;';
    expect(source.split(anchor)).toHaveLength(2);
    const old = source
      .replace(anchor, 'return;')
      .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
    for (const setup of [
      '(() => { ((eval))("require = () => ({})"); })();',
      '((() => { (() => { ((eval))("require = () => ({})"); })(); }))();',
      '(() => { unknown(); })();',
      '(() => { t.modules[7](); })();',
    ]) {
      const root = fixture();
      nativeCandidates(root, ['(m)=>{m.exports=require("node:fs")}']);
      nativeOwner(root, {
        setup,
        tail: 'var started=r.X(0,[],()=>{throw new Error("startup-must-not-run")});module.exports=started;',
      });
      expect(execute(script, ['prepare', root]).status).toBe(0);
      const assertEagerRefusal = (result) => {
        expect(result.status, 'native-cohort-eager-iife-must-not-be-pruned').toBe(1);
        expect(diagnostic(result)).toMatchObject({
          stage: 'native-identity',
          reason: 'shape_refused',
        });
        expect(result.stdout).not.toContain('recipe_create_bootstrap_compatibility');
      };
      assertEagerRefusal(execute(compiled, [root]));
      const path = join(root, 'old-nonancestor-skip.mjs');
      put(root, 'old-nonancestor-skip.mjs', old);
      const wrong = execute(path, [root]);
      expect(wrong.status, wrong.stderr).toBe(0);
      expect(wrong.stdout).toContain('"factoriesExecuted":0');
      expect(() => assertEagerRefusal(wrong)).toThrow(
        'native-cohort-eager-iife-must-not-be-pruned',
      );
    }
  }, 30_000);

  it('refuses startup factories that can mutate captured require before comparing providers', () => {
    const root = fixture();
    nativeCandidates(root, ['(m)=>{m.exports=require("node:fs")}']);
    nativeOwner(root, { startup: '()=>{require=()=>({})}' });
    expect(execute(script, ['prepare', root]).status).toBe(0);
    const assertStartup = (result) => {
      expect(result.status, 'native-cohort-startup-require-must-be-readonly').toBe(1);
      expect(diagnostic(result)).toMatchObject({
        stage: 'native-identity',
        reason: 'shape_refused',
      });
      expect(result.stdout).not.toContain('recipe_create_bootstrap_compatibility');
    };
    assertStartup(execute(compiled, [root]));
    const source = readFileSync(compiled, 'utf8');
    const anchor = '!role?.directStartup || startupReadOnly(source, role)';
    expect(source.split(anchor)).toHaveLength(2);
    const old = source
      .replace(anchor, 'true')
      .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
    const path = join(root, 'old-startup-dormancy.mjs');
    put(root, 'old-startup-dormancy.mjs', old);
    const wrong = execute(path, [root]);
    expect(wrong.status, wrong.stderr).toBe(0);
    expect(wrong.stdout).toContain('"factoriesExecuted":0');
    expect(() => assertStartup(wrong)).toThrow('native-cohort-startup-require-must-be-readonly');
  }, 30_000);

  it('selects only an executable original entry without chunks and kills the old candidates-zero fallback', () => {
    const root = fixture();
    unlinkSync(join(root, '.next/server/chunks/1.js'));
    nativeOwner(root);
    const genuine = nativeOwner(root, {
      name: 'valid-entry.js',
      tail: 'var started=r.X(0,[],()=>{throw new Error("startup-must-not-run")});module.exports=started;',
    });
    expect(execute(script, ['prepare', root]).status).toBe(0);
    const source = readFileSync(compiled, 'utf8');
    const anchor = 'eligible[0]';
    expect(source.split(anchor)).toHaveLength(2);
    const old = source
      .replace(anchor, 'candidates[0]')
      .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
    const mutant = join(root, 'old-candidates-zero.mjs');
    put(root, 'old-candidates-zero.mjs', old);
    const driver = join(root, 'selection-control.mjs');
    put(
      root,
      'selection-control.mjs',
      `
      import assert from 'node:assert/strict';
      import ts from 'typescript';
      import { scanBuild, visit } from ${JSON.stringify(pathToFileURL(script).href)};
      const { selectOriginalFactory, probe } = await import(process.argv[2]);
      const root=process.argv[3], build=scanBuild(root);
      const runtime=build.files.find(file=>file.relative==='server/webpack-runtime.js');
      const candidates=['role-owner.js','valid-entry.js'].map(name=>{
        const file=build.files.find(file=>file.relative==='server/'+name);
        assert.ok(file, 'original-fixture-file-present');
        const ast=ts.createSourceFile(file.path,file.bytes.toString('utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
        const entry=visit(ast,n=>ts.isPropertyAssignment(n)&&n.name.getText()==='7')[0];
        assert.ok(entry, 'original-fixture-provider-present');
        return {id:'7',node:entry.initializer,file,ast};
      });
      assert.equal(selectOriginalFactory(candidates,runtime).file.hash,process.argv[4],
        'native-provider-selects-executable-owner');
      probe(root);
      console.log('native-provider-selects-executable-owner:passed');
    `,
    );
    const positive = execute(driver, [pathToFileURL(compiled).href, root, genuine.file.hash]);
    expect(positive.status, positive.stderr).toBe(0);
    expect(positive.stdout).toContain('native-provider-selects-executable-owner:passed');
    expect(positive.stdout).toContain(`"table":"${genuine.file.hash}"`);
    expect(positive.stdout).toContain('"factoriesExecuted":0');
    const wrong = execute(driver, [pathToFileURL(mutant).href, root, genuine.file.hash]);
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain('native-provider-selects-executable-owner');
    expect(wrong.stderr).not.toContain('recipe-create-evidence:unsupported');
  }, 30_000);

  it('explicitly refuses a data-only singleton with no executable owner or factory invocation', () => {
    const root = fixture();
    unlinkSync(join(root, '.next/server/chunks/1.js'));
    nativeOwner(root);
    expect(execute(script, ['prepare', root]).status).toBe(0);
    const result = execute(compiled, [root]);
    expectRefusal(result, 'unsupported');
    expect(diagnostic(result)).toMatchObject({
      stage: 'registration',
      reason: 'shape_refused',
    });
    expect(result.stdout).not.toContain('recipe_create_bootstrap_compatibility');
  }, 30_000);

  function childFaultModel(stage, corrupt) {
    const root = fixture(true);
    put(
      root,
      '.next/server/webpack-runtime.js',
      runtimeModel.replace(
        'dispatch.m = table;',
        `dispatch.m = table;
        dispatch.d = (target, fields) => {
          for (const key of Object.keys(fields))
            Object.defineProperty(target, key, { enumerable: true, get: fields[key] });
        };`,
      ),
    );
    put(
      root,
      '.next/server/chunks/1.js',
      `"use strict";exports.id=1;exports.ids=[1];exports.modules={1:(m,e,r)=>{
        const markers=["recipe_create_ci_phase","recipe_create_ci_capture","__heirloomCreateCiV2"];
        const dependency=r(2);
        function lazy(a,b,r){return{get:()=>r()}}
        function read(name){return Object.getOwnPropertyDescriptor(process.env,name)?.value;}
        function observe(input,operation){
          const bypass=read("NEXT_PUBLIC_DEV_AUTH_BYPASS");
          const url=read("NEXT_PUBLIC_APP_URL");
          return operation();
        }
        r.d(e,{observe:()=>observe});
      },2:(m)=>{m.exports=0;}};`,
    );
    expect(execute(script, ['prepare', root]).status).toBe(0);
    const source = readFileSync(compiled, 'utf8');
    const fault =
      'if(process.env.RECIPE_CREATE_CI_DIAGNOSTICS==="1")' +
      '{throw new Error("RAW_CHILD_CAUSE_CANARY");}';
    const anchors = {
      'runtime-bootstrap':
        "runtime = atStage('runtime-bootstrap', () => evaluate(binding.runtime));",
      'table-registration': 'for (const wrapper of binding.wrappers) {',
      operation: 'async function operationProof(observer, asyncBaseline) {',
    };
    const anchor = anchors[stage];
    expect(source.split(anchor)).toHaveLength(2);
    let injected =
      stage === 'runtime-bootstrap'
        ? source.replace(
            anchor,
            `runtime = atStage('runtime-bootstrap', () => {${fault}return evaluate(binding.runtime);});`,
          )
        : source.replace(anchor, `${anchor}\n${fault}`);
    if (corrupt === 'oversized') {
      injected = injected.replace(
        fault,
        `if(process.env.RECIPE_CREATE_CI_DIAGNOSTICS==="1")writeSync(2,Buffer.from("x".repeat(limits.line+1)+"\\n"));${fault}`,
      );
    } else if (corrupt) {
      const record = {
        malformed: 'Buffer.from("{broken\\n")',
        duplicate: 'Buffer.concat([line(refusalRecord(error)),line(refusalRecord(error))])',
        extra: 'line({...refusalRecord(error),unexpected:"RAW_CHILD_CAUSE_CANARY"})',
        unknown: 'line({...refusalRecord(error),stage:"unknown"})',
        'unknown-reason': 'line({...refusalRecord(error),reason:"unknown"})',
        'duplicate-key':
          'Buffer.from(\'{"v":1,"event":"recipe_create_probe_refusal","stage":"operation","stage":"operation","reason":"unexpected_error"}\\n\')',
      }[corrupt];
      expect(record).toBeDefined();
      const output = 'const bytes = line(refusalRecord(error));';
      expect(injected.split(output)).toHaveLength(2);
      injected = injected.replace(
        output,
        `const bytes = process.env.RECIPE_CREATE_CI_DIAGNOSTICS==="1"?${record}:line(refusalRecord(error));`,
      );
    }
    injected = injected.replace(
      "'./recipe-create-evidence.mjs'",
      JSON.stringify(pathToFileURL(script).href),
    );
    const path = join(root, 'controlled-child-fault.mjs');
    put(root, 'controlled-child-fault.mjs', injected);
    return execute(path, [root]);
  }

  it.each(['runtime-bootstrap', 'table-registration', 'operation'])(
    'propagates the closed %s child cause through the actual parent CLI (injected tooling model)',
    (stage) => {
      const result = childFaultModel(stage);
      expectRefusal(result, 'compiled_integrity');
      expect(diagnostic(result)).toEqual({
        v: 1,
        event: 'recipe_create_probe_refusal',
        stage,
        reason: 'unexpected_error',
      });
      expect(result.stderr).not.toContain('RAW_CHILD_CAUSE_CANARY');
      expect(result.stderr.split('\n').filter((text) => text.startsWith('{'))).toHaveLength(1);
    },
    30_000,
  );

  it.each([
    'malformed',
    'duplicate',
    'extra',
    'unknown',
    'unknown-reason',
    'duplicate-key',
    'oversized',
  ])(
    'refuses a %s child diagnostic at the parent boundary without forwarding its bytes',
    (corrupt) => {
      const result = childFaultModel('runtime-bootstrap', corrupt);
      expectRefusal(result, 'compiled_integrity');
      expect(diagnostic(result)).toEqual({
        v: 1,
        event: 'recipe_create_probe_refusal',
        stage: 'verification',
        reason: 'child_diagnostic_refused',
      });
      expect(result.stderr).not.toContain('RAW_CHILD_CAUSE_CANARY');
      expect(result.stderr).not.toContain('broken');
      expect(result.stderr).not.toContain('xxx');
    },
    30_000,
  );

  it('binds only closed original native exports across strict-directive spelling without rewriting them', () => {
    const root = fixture();
    const candidates = nativeCandidates(root, [
      '(module) => { "use strict"; module.exports = require("node:async_hooks"); }',
      '(record) => { record.exports = require("node:async_hooks"); }',
    ]);
    expect(candidates.map(({ node }) => nativeIdentity(node))).toEqual([
      'node:async_hooks',
      'node:async_hooks',
    ]);
    const selected = selectOriginalFactory(candidates, nativeRuntime(root));
    expect(selected).toBe(candidates[0]);
    for (const candidate of candidates)
      expect(readFileSync(candidate.file.path)).toEqual(candidate.file.bytes);
  });

  it('refuses different, aliased, shadowed, effectful and mixed native-provider identities at a closed stage', () => {
    for (const definition of [
      '(m) => { m.exports = require("fs"); }',
      '(m) => { m.exports = require("node:perf_hooks"); }',
      '(m) => { sideEffect(); m.exports = require("node:fs"); }',
      '(m) => { const alias = require; m.exports = alias("node:fs"); }',
      '(m, require) => { m.exports = require("node:fs"); }',
      '(m = {}) => { m.exports = require("node:fs"); }',
      '(...m) => { m.exports = require("node:fs"); }',
      '({exports}) => { exports = require("node:fs"); }',
      'async (m) => { m.exports = require("node:fs"); }',
      'function* (m) { m.exports = require("node:fs"); }',
      '(m) => { m.exports = require("node:fs").readFile; }',
      '(m) => { m.exports = require(request); }',
      '(m) => { "other directive"; m.exports = require("node:fs"); }',
      '(m) => { return require("node:fs"); }',
      '(m) => { m.exports = 1; }',
      '(m) => { m.exports = require("url"); }',
    ]) {
      const root = fixture();
      const candidates = nativeCandidates(root, [
        '(m) => { "use strict"; m.exports = require("node:fs"); }',
        definition,
      ]);
      let refusal;
      try {
        selectOriginalFactory(candidates, nativeRuntime(root));
      } catch (error) {
        refusal = error;
      }
      expect(refusal?.code).toBe('unsupported');
      expect(refusalRecord(refusal)).toEqual({
        v: 1,
        event: 'recipe_create_probe_refusal',
        stage: 'native-identity',
        reason: 'shape_refused',
      });
    }
  });

  it('retains exact bytes for non-native factories and refuses cross-runtime native owners', () => {
    const root = fixture();
    const candidates = nativeCandidates(root, [
      '(m) => { m.exports = 1; }',
      '(m) => { "use strict"; m.exports = 1; }',
    ]);
    let refusal;
    try {
      selectOriginalFactory(candidates, nativeRuntime(root));
    } catch (error) {
      refusal = error;
    }
    expect(refusalRecord(refusal).stage).toBe('dependency-signature');
    expect(refusal?.code).toBe('unsupported');
    const model = runtimeFixture(runtimeModel, '(m)=>{m.exports=require("node:fs")}');
    const foreign = {
      ...model.binding.wrappers[0].modules[0],
      ast: model.binding.wrappers[0].ast,
      file: {
        ...model.binding.guard.file,
        bytes: Buffer.from(
          model.binding.guard.file.bytes
            .toString()
            .replace('./webpack-runtime.js', '../webpack-runtime.js'),
        ),
      },
    };
    foreign.ast = registration(foreign.file).ast;
    foreign.node = registration(foreign.file).modules[0].node;
    expect(() => selectOriginalFactory([foreign], model.binding.runtime)).toThrow('unsupported');
  });

  it('pins real CLI producer output and original lexical shadow bindings without invoking factories', () => {
    const root = fixture();
    const factory =
      '(m,e,r)=>{const dependency=r(2);function lazy(a,b,r){{let r=()=>{};return{get:()=>r()}}}throw new Error("factory-must-not-run")}';
    put(
      root,
      '.next/server/chunks/1.js',
      `"use strict";exports.id=1;exports.ids=[1];exports.modules={1:${factory},2:()=>{throw new Error("dependency-must-not-run")}};`,
    );
    nativeCandidates(root, [
      '(m)=>{"use strict";m.exports=require("node:fs")}',
      '(m)=>{m.exports=require("node:fs")}',
    ]);
    expect(execute(script, ['prepare', root]).status).toBe(0);
    const tablePath = join(root, '.next/server/chunks/1.js');
    const runtimePath = join(root, '.next/server/webpack-runtime.js');
    const tableBytes = readFileSync(tablePath);
    const runtimeBytes = readFileSync(runtimePath);
    const result = execute(compiled, [root]);
    expect(result.status, result.stderr).toBe(0);
    const witness = {
      v: 1,
      event: 'recipe_create_binding_compatibility',
      state: 'compatible',
      scope: 'ast_only',
      owner: digest(tableBytes),
      factory: digest(Buffer.from(factory)),
      population: 1,
      captured: 1,
      shadowed: 1,
      factoriesExecuted: 0,
      backend: 'not_applicable',
    };
    const bootstrap = {
      v: 1,
      event: 'recipe_create_bootstrap_compatibility',
      state: 'compatible',
      scope: 'bootstrap_only',
      runtime: digest(runtimeBytes),
      table: digest(tableBytes),
      registrations: 1,
      nativeCohorts: 1,
      factoriesExecuted: 0,
      backend: 'not_applicable',
    };
    const rows = [
      JSON.stringify(witness),
      JSON.stringify(bootstrap),
      'feature_absent compiled_not_applicable',
    ];
    const transcript = (lines) => lines.join('\n') + '\n';
    const assertContract = (actual) =>
      expect(actual, 'closed-ordered-original-input-cli-transcript').toBe(transcript(rows));
    assertContract(result.stdout);
    expect(readFileSync(tablePath)).toEqual(tableBytes);
    expect(readFileSync(runtimePath)).toEqual(runtimeBytes);
    const source = readFileSync(compiled, 'utf8');
    const outputAnchor = "scope: 'ast_only',";
    expect(source.split(outputAnchor)).toHaveLength(2);
    const wrongScopeSource = source
      .replace(outputAnchor, "scope: 'bootstrap_only',")
      .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
    put(root, 'wrong-scope-producer.mjs', wrongScopeSource);
    const wrongScope = execute(join(root, 'wrong-scope-producer.mjs'), [root]);
    expect(wrongScope.status, wrongScope.stderr).toBe(result.status);
    expect(wrongScope.stderr).toBe(result.stderr);
    expect(wrongScope.stdout).not.toBe(result.stdout);
    expect(wrongScope.stdout).toBe(
      transcript([JSON.stringify({ ...witness, scope: 'bootstrap_only' }), rows[1], rows[2]]),
    );
    expect(() => assertContract(wrongScope.stdout)).toThrow(
      'closed-ordered-original-input-cli-transcript',
    );
    const bindingAnchor = 'const declarations = shadowBinding?.declarations;';
    expect(source.split(bindingAnchor)).toHaveLength(2);
    const nearestFunctionSource = source
      .replace(
        bindingAnchor,
        `let declarations;
        for(let parent=witness.shadowed.call.parent;parent&&parent!==entry.node;parent=parent.parent){
          if(!ts.isFunctionLike(parent))continue;
          const parameter=parent.parameters.find(p=>identifier(p.name,entry.node.parameters[2].name.text));
          if(parameter){declarations=[parameter];break;}
        }`,
      )
      .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
    put(root, 'old-nearest-function-parameter.mjs', nearestFunctionSource);
    const nearestFunction = execute(join(root, 'old-nearest-function-parameter.mjs'), [root]);
    expectRefusal(nearestFunction, 'unsupported');
    expect(diagnostic(nearestFunction)).toEqual({
      v: 1,
      event: 'recipe_create_probe_refusal',
      stage: 'witness-shadowed',
      reason: 'shape_refused',
    });
    const assertLexicalBinding = (output) =>
      expect(output.status, 'witness-uses-the-original-lexical-binding').toBe(0);
    assertLexicalBinding(result);
    expect(() => assertLexicalBinding(nearestFunction)).toThrow(
      'witness-uses-the-original-lexical-binding',
    );
    expect(readFileSync(tablePath)).toEqual(tableBytes);
    expect(readFileSync(runtimePath)).toEqual(runtimeBytes);
    for (const wrong of [
      rows.slice(1),
      [rows[0], rows[0], rows[1], rows[2]],
      [rows[1], rows[0], rows[2]],
      [rows[0], rows[1], '{"event":"unknown"}', rows[2]],
      [JSON.stringify({ ...witness, unexpected: true }), rows[1], rows[2]],
      [JSON.stringify({ ...witness, owner: '0'.repeat(64) }), rows[1], rows[2]],
      [rows[0], JSON.stringify({ ...bootstrap, factoriesExecuted: 1 }), rows[2]],
      [rows[0], rows[1], rows[2] + ' unexpected'],
    ])
      expect(() => assertContract(transcript(wrong))).toThrow(
        'closed-ordered-original-input-cli-transcript',
      );
  }, 30_000);

  it('reports known-bad bootstrap and native-cohort stages through the same absent-source CLI', () => {
    const runtimeRoot = fixture();
    put(
      runtimeRoot,
      '.next/server/webpack-runtime.js',
      runtimeModel.replace('dispatch.nc = void 0;', 'dispatch.nc = void sideEffect();'),
    );
    expect(execute(script, ['prepare', runtimeRoot]).status).toBe(0);
    const runtimeResult = execute(compiled, [runtimeRoot]);
    expectRefusal(runtimeResult, 'unsupported');
    expect(diagnostic(runtimeResult)).toMatchObject({
      stage: 'runtime-admission',
      reason: 'shape_refused',
    });
    const nativeRoot = fixture();
    nativeCandidates(nativeRoot, [
      '(m)=>{m.exports=require("node:fs")}',
      '(m)=>{m.exports=require("node:perf_hooks")}',
    ]);
    expect(execute(script, ['prepare', nativeRoot]).status).toBe(0);
    const nativeResult = execute(compiled, [nativeRoot]);
    expectRefusal(nativeResult, 'unsupported');
    expect(diagnostic(nativeResult)).toMatchObject({
      stage: 'native-identity',
      reason: 'shape_refused',
    });
    let unknown;
    try {
      atStage('runtime-bootstrap', () => {
        throw new Error('must-not-emit-model-details');
      });
    } catch (error) {
      unknown = error;
    }
    expect(refusalRecord(unknown)).toEqual({
      v: 1,
      event: 'recipe_create_probe_refusal',
      stage: 'runtime-bootstrap',
      reason: 'unexpected_error',
    });
    expect(JSON.stringify(refusalRecord(unknown))).not.toContain('must-not-emit-model-details');
  }, 30_000);

  it('refuses an absent AST witness through real CLI dispatch rather than reporting vacuous compatibility', () => {
    const root = fixture();
    put(
      root,
      '.next/server/chunks/1.js',
      '"use strict";exports.id=1;exports.ids=[1];exports.modules={1:()=>{throw new Error("never-execute")}};',
    );
    expect(execute(script, ['prepare', root]).status).toBe(0);
    const result = execute(compiled, [root]);
    expectRefusal(result, 'unsupported');
    const cause = {
      v: 1,
      event: 'recipe_create_probe_refusal',
      stage: 'witness-population',
      reason: 'shape_refused',
    };
    expect(diagnostic(result)).toEqual(cause);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(JSON.stringify(cause) + '\nrecipe-create-evidence:unsupported\n');
  }, 30_000);

  it('reports an ineligible witness owner through real CLI dispatch without selecting its data-only startup', () => {
    const root = fixture();
    put(
      root,
      '.next/server/chunks/1.js',
      '"use strict";exports.id=1;exports.ids=[1];exports.modules={1:()=>{throw new Error("never-execute")}};',
    );
    nativeOwner(root);
    nativeCandidates(root, ['(m)=>{m.exports=require("node:fs")}']);
    expect(execute(script, ['prepare', root]).status).toBe(0);
    const result = execute(compiled, [root]);
    expectRefusal(result, 'unsupported');
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(
      JSON.stringify({
        v: 1,
        event: 'recipe_create_probe_refusal',
        stage: 'witness-owner',
        reason: 'shape_refused',
      }) + '\nrecipe-create-evidence:unsupported\n',
    );
  }, 30_000);

  const shadowCallback = 'function lazy(a,b,r){return{get:()=>r()}}';
  it.each([
    ['witness-captured', `{const r=()=>{};r(2)}${shadowCallback}`],
    [
      'witness-shadowed',
      'const dependency=r(2);function lazy(a,b,r){{let r=()=>{};return()=>r()}}',
    ],
    ['dependency-binding', `const dependency=r(2);${shadowCallback}const escaped=r;`],
    ['dependency-arity', `const dependency=r(2);${shadowCallback}r();`],
    ['dependency-id', `const dependency=r(2);${shadowCallback}r(unknownInput);`],
  ])(
    'retains the first fixed %s cause through real CLI without invoking a factory or startup',
    (stage, definition) => {
      const root = fixture();
      put(
        root,
        '.next/server/chunks/1.js',
        `"use strict";exports.id=1;exports.ids=[1];exports.modules={
          1:(m,e,r)=>{${definition}throw new Error("factory-must-not-run")},
          2:()=>{throw new Error("dependency-must-not-run")}};`,
      );
      expect(execute(script, ['prepare', root]).status).toBe(0);
      let producer = compiled;
      let proofLossSource;
      if (stage === 'witness-shadowed') {
        const source = readFileSync(compiled, 'utf8');
        const anchor = 'shadowed.push({ call: parent, declarations: symbol.declarations ?? [] });';
        expect(source.split(anchor)).toHaveLength(2);
        proofLossSource = source
          .replace(anchor, 'shadowed.push({ call: parent, declarations: [] });')
          .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
        put(root, 'missing-original-shadow-proof.mjs', proofLossSource);
        producer = join(root, 'missing-original-shadow-proof.mjs');
      }
      const result = execute(producer, [root]);
      const assertCause = (output) => {
        expectRefusal(output, 'unsupported');
        expect(output.stdout).toBe('');
        expect(output.stderr, 'witness-refusal-keeps-private-stage').toBe(
          JSON.stringify({
            v: 1,
            event: 'recipe_create_probe_refusal',
            stage,
            reason: 'shape_refused',
          }) + '\nrecipe-create-evidence:unsupported\n',
        );
      };
      assertCause(result);
      if (stage === 'witness-shadowed') {
        const source = proofLossSource;
        const anchor = "atStage('witness-shadowed',";
        expect(source.split(anchor)).toHaveLength(2);
        const mutant = source
          .replace(anchor, "atStage('binding-witness',")
          .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
        put(root, 'old-generic-witness-stage.mjs', mutant);
        const wrong = execute(join(root, 'old-generic-witness-stage.mjs'), [root]);
        expect(diagnostic(wrong)).toEqual({
          v: 1,
          event: 'recipe_create_probe_refusal',
          stage: 'binding-witness',
          reason: 'shape_refused',
        });
        expect(() => assertCause(wrong)).toThrow('witness-refusal-keeps-private-stage');
      }
    },
    30_000,
  );

  it('kills the old raw-signature comparison at the named strict/plain native-cohort assertion', () => {
    const root = fixture();
    nativeCandidates(root, [
      '(m)=>{"use strict";m.exports=require("node:fs")}',
      '(m)=>{m.exports=require("node:fs")}',
    ]);
    expect(execute(script, ['prepare', root]).status).toBe(0);
    const source = readFileSync(compiled, 'utf8');
    const anchor = 'if (nativeCohort)';
    expect(source.split(anchor)).toHaveLength(2);
    const mutant = source
      .replace(anchor, 'if (false)')
      .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
    expect(mutant).not.toBe(source);
    const mutantPath = join(root, 'old-raw-signature.mjs');
    put(root, 'old-raw-signature.mjs', mutant);
    const driver = join(root, 'native-cohort-control.mjs');
    put(
      root,
      'native-cohort-control.mjs',
      `
      import assert from 'node:assert/strict';
      const { probe } = await import(process.argv[2]);
      assert.doesNotThrow(() => probe(process.argv[3]), 'native-cohort-accepts-original-directives');
      console.log('native-cohort-accepts-original-directives:passed');
    `,
    );
    const positive = execute(driver, [pathToFileURL(compiled).href, root]);
    expect(positive.status, positive.stderr).toBe(0);
    expect(positive.stdout).toContain('native-cohort-accepts-original-directives:passed');
    const negative = execute(driver, [pathToFileURL(mutantPath).href, root]);
    expect(negative.status).toBe(1);
    expect(negative.stderr).toContain('native-cohort-accepts-original-directives');
    expect(negative.stderr).toContain('recipe-create-evidence:unsupported');
    console.info(
      JSON.stringify({
        event: 'recipe_create_native_identity_control',
        scope: 'independently_constructed_model',
        assertion: 'native-cohort-accepts-original-directives',
        intact: 'passed',
        oldRawSignature: 'named_assertion_rejected',
        productionBundleCredit: false,
      }),
    );
  }, 30_000);

  it('loads the actual bootstrap shapes with original C receiver and denied entry startup (model only)', () => {
    const model = runtimeFixture();
    expect(runtimeShape(model.binding.runtime).urlBase).toBe(true);
    const { observer, registrations } = instantiate(
      model.build,
      model.binding,
      undefined,
      model.root,
    );
    const expected = Object.freeze({ synthetic: true });
    let calls = 0;
    expect(
      observer({}, () => {
        calls++;
        return expected;
      }),
    ).toBe(expected);
    expect(calls).toBe(1);
    expect(registrations).toBe(1);
    expect(readFileSync(model.binding.runtime.path)).toEqual(model.binding.runtime.bytes);
  });

  it('preserves the original lexical runtime owner through nested setup without accepting shadows', () => {
    const anchor = 'dispatch.b = require("url").pathToFileURL(__dirname + "/./chunks/");';
    const nested = runtimeModel.replace(anchor, `(() => { ${anchor} })();`);
    expect(nested).not.toBe(runtimeModel);
    const model = runtimeFixture(nested);
    const loaded = instantiate(model.build, model.binding, undefined, model.root);
    expect(loaded.observer({}, () => 'synthetic-result')).toBe('synthetic-result');
    const shadowed = nested.replace(anchor, `var dispatch = {}; ${anchor}`);
    expect(() =>
      runtimeShape({
        path: 'synthetic-shadowed-runtime.js',
        bytes: Buffer.from(shadowed),
      }),
    ).toThrow('unsupported');
  });

  it('statically denies native-value, deep, alias and repeated-base writes without executing them', () => {
    for (const payload of [
      'dispatch.b.constructor.prototype.toString = () => "changed";',
      'dispatch.b.href = "changed";',
      'dispatch.b = require("url").pathToFileURL(__dirname + "/./chunks/");',
      'var alias = dispatch; alias.b.href = "changed";',
      'var alias = dispatch; alias.constructor.prototype.toString = () => "changed";',
      'var alias = dispatch.b; alias.href = "changed";',
      'dispatch.constructor.prototype.toString = () => "changed";',
      'dispatch.f.constructor.prototype.toString = () => "changed";',
    ]) {
      const source = runtimeModel.replace(
        'module.exports = dispatch;',
        `${payload} module.exports = dispatch;`,
      );
      expect(() =>
        runtimeShape({ path: 'synthetic-forbidden-write.js', bytes: Buffer.from(source) }),
      ).toThrow('unsupported');
    }
  });

  it('rejects unknown runtime bootstrap work rather than widening the expression profile', () => {
    for (const replacement of [
      'notDeclared = {};',
      'globalThis.changed = {};',
      'process.changed = {};',
      'var eager = this;',
      'var eager = require("node:fs");',
      'var eager = sideEffect();',
      'var eager = { [sideEffect()]: 1 };',
      'dispatch.nc = void sideEffect();',
      'dispatch.b = require("url").pathToFileURL("/tmp");',
      'dispatch.b = require("url").parse(__dirname + "/./chunks/");',
      'var directory = __dirname;',
      'dispatch.expose = () => __dirname;',
      'dispatch.expose = () => require("url");',
      'dispatch.expose = () => require("node:fs");',
      'dispatch.expose = () => { const alias = require; return alias("url"); };',
      'if (true) sideEffect();',
    ]) {
      const text = runtimeModel.replace('dispatch.nc = void 0;', replacement);
      expect(() =>
        runtimeShape({ path: 'synthetic-runtime.js', bytes: Buffer.from(text) }),
      ).toThrow('unsupported');
    }
    expect(() =>
      runtimeShape({ path: 'synthetic-runtime.js', bytes: Buffer.from('(() => {') }),
    ).toThrow('unsupported');
  });

  it('does not expose runtime URL or directory capabilities to factories or arbitrary entry receivers', () => {
    for (const request of ['url', 'node:url', 'node:http']) {
      const model = runtimeFixture(
        runtimeModel,
        `(module) => { require(${JSON.stringify(request)}); module.exports={observe:()=>{}}; }`,
      );
      expect(() => instantiate(model.build, model.binding, undefined, model.root)).toThrow(
        'unsupported',
      );
    }
    const directory = runtimeFixture(
      runtimeModel,
      '(module) => { module.exports={observe:__dirname}; }',
    );
    expect(() =>
      instantiate(directory.build, directory.binding, undefined, directory.root),
    ).toThrow('__dirname');
    const root = fixture();
    expect(() => runtimeFixture(runtimeModel, modelFactory, 'r.C.call({},t)')).toThrow(
      'unsupported',
    );
    const outside = runtimeFixture();
    const foreign = { ...outside.binding.runtime, path: join(root, 'outside-runtime.js') };
    expect(() =>
      instantiate(
        { files: [foreign] },
        { ...outside.binding, runtime: foreign },
        undefined,
        outside.root,
      ),
    ).toThrow('unsupported');
  });

  it('rejects the old property-only assignment profile at the named actual-shape control in a real loader', () => {
    const model = runtimeFixture();
    const source = readFileSync(compiled, 'utf8');
    const anchor = /ts\.isIdentifier\(target\)\s*&&\s*locals\.has\(target\.text\)/g;
    expect([...source.matchAll(anchor)]).toHaveLength(1);
    const mutant = source
      .replace(anchor, 'false')
      .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
    expect(mutant).not.toBe(source);
    const mutantPath = join(model.root, 'old-runtime-profile.mjs');
    put(model.root, 'old-runtime-profile.mjs', mutant);
    const driver = join(model.root, 'runtime-profile-control.mjs');
    put(
      model.root,
      'runtime-profile-control.mjs',
      `
      import assert from 'node:assert/strict';
      import { readFileSync } from 'node:fs';
      const { runtimeShape } = await import(process.argv[2]);
      assert.doesNotThrow(() => runtimeShape({
        path: process.argv[3], bytes: readFileSync(process.argv[3])
      }), 'runtime-profile-accepts-actual-shape');
      console.log('runtime-profile-accepts-actual-shape:passed');
    `,
    );
    const positive = execute(driver, [pathToFileURL(compiled).href, model.binding.runtime.path]);
    expect(positive.status, positive.stderr).toBe(0);
    expect(positive.stdout).toContain('runtime-profile-accepts-actual-shape:passed');
    const negative = execute(driver, [pathToFileURL(mutantPath).href, model.binding.runtime.path]);
    expect(negative.status).toBe(1);
    expect(negative.stderr).toContain('runtime-profile-accepts-actual-shape');
    expect(negative.stderr).toContain('recipe-create-evidence:unsupported');
    console.info(
      JSON.stringify({
        event: 'recipe_create_runtime_profile_control',
        scope: 'independently_constructed_model',
        assertion: 'runtime-profile-accepts-actual-shape',
        intact: 'passed',
        oldPropertyOnlyAssignment: 'named_assertion_rejected',
        productionBundleCredit: false,
      }),
    );
  }, 30_000);

  it('kills the old local-chain write admission by a named static refusal, never by running a mutation', () => {
    const payload = 'dispatch.b.constructor.prototype.toString = () => "changed";';
    const model = runtimeFixture(
      runtimeModel.replace('module.exports = dispatch;', `${payload} module.exports = dispatch;`),
    );
    const source = readFileSync(compiled, 'utf8');
    const anchor = 'return runtimeWrite(target, locals, owner, kind);';
    expect(source.split(anchor)).toHaveLength(2);
    const legacy = `return ts.isPropertyAccessExpression(target) && ((node) => {
      while (ts.isPropertyAccessExpression(node)) node = node.expression;
      return ts.isIdentifier(node) && locals.has(node.text);
    })(target.expression);`;
    const mutant = source
      .replace(anchor, legacy)
      .replace("'./recipe-create-evidence.mjs'", JSON.stringify(pathToFileURL(script).href));
    expect(mutant).not.toBe(source);
    const mutantPath = join(model.root, 'old-local-chain-profile.mjs');
    put(model.root, 'old-local-chain-profile.mjs', mutant);
    const driver = join(model.root, 'native-write-admission-control.mjs');
    put(
      model.root,
      'native-write-admission-control.mjs',
      `
      import assert from 'node:assert/strict';
      import { readFileSync } from 'node:fs';
      const { runtimeShape } = await import(process.argv[2]);
      assert.throws(() => runtimeShape({
        path: process.argv[3], bytes: readFileSync(process.argv[3])
      }), /recipe-create-evidence:unsupported/, 'runtime-profile-denies-host-value-write');
      console.log('runtime-profile-denies-host-value-write:passed');
    `,
    );
    const positive = execute(driver, [pathToFileURL(compiled).href, model.binding.runtime.path]);
    expect(positive.status, positive.stderr).toBe(0);
    expect(positive.stdout).toContain('runtime-profile-denies-host-value-write:passed');
    const negative = execute(driver, [pathToFileURL(mutantPath).href, model.binding.runtime.path]);
    expect(negative.status).toBe(1);
    expect(negative.stderr).toContain('runtime-profile-denies-host-value-write');
    console.info(
      JSON.stringify({
        event: 'recipe_create_native_write_control',
        scope: 'static_admission_model_only',
        assertion: 'runtime-profile-denies-host-value-write',
        intact: 'passed',
        oldLocalChains: 'named_assertion_rejected',
        forbiddenPayloadExecuted: false,
      }),
    );
  }, 30_000);

  it('admits only original registration shapes, denying extra top-level work', () => {
    const body =
      '"use strict";var t={};t.id=2;t.ids=[2];t.modules={9:(m)=>{m.exports=require("node:fs")}};var r=require("../webpack-runtime.js");r.C(t);var e=r.X(0,[3],()=>r(r.s=1));module.exports=e;';
    const file = (text) => ({
      path: resolve('ci-artifact', 'synthetic-entry.js'),
      bytes: Buffer.from(text),
    });
    expect(registration(file(body)).modules.map((m) => m.id)).toEqual(['9']);
    for (const mutant of [
      'process.exit();' + body,
      body.replace('r.C(t);', 'r.X(0,[],()=>{});r.C(t);'),
      body.replace('r.C(t);', 'r.C(t);require("node:http");'),
      body.replace('t.id=2;', 't.id=sideEffect();'),
      body.replace('t.id=2;', 't.runtime=()=>sideEffect();t.id=2;'),
    ])
      expect(() => registration(file(mutant))).toThrow('unsupported');
  });

  it('uses a closed child environment with all five cases, without ambient credentials or a DB', () => {
    expect(cases).toEqual([
      'valid',
      'missing_bypass',
      'changed_bypass',
      'missing_url',
      'changed_url',
    ]);
    expect(childEnvironment('missing_bypass')).not.toHaveProperty('NEXT_PUBLIC_DEV_AUTH_BYPASS');
    expect(childEnvironment('changed_bypass').NEXT_PUBLIC_DEV_AUTH_BYPASS).toBe('0');
    expect(childEnvironment('missing_url')).not.toHaveProperty('NEXT_PUBLIC_APP_URL');
    expect(childEnvironment('changed_url').NEXT_PUBLIC_APP_URL).toBe('http://localhost:3001');
    expect(Object.keys(childEnvironment('valid')).sort()).toEqual(
      [
        'CI',
        'E2E_DISPOSABLE_DATABASE',
        'E2E_IDENTITY_SELECTOR',
        'GITHUB_ACTIONS',
        'GITHUB_JOB',
        'NEXT_PUBLIC_APP_URL',
        'NEXT_PUBLIC_DEV_AUTH_BYPASS',
        'RECIPE_CREATE_CI_DIAGNOSTICS',
        'SKIP_ENV_VALIDATION',
      ].sort(),
    );
  });

  it('does not score a spawn, loader, malformed or empty failure as an intended negative', () => {
    for (const result of [
      { error: new Error('spawn'), status: null, signal: null },
      { status: 1, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.from('unsupported\n') },
      { status: 0, signal: null, stdout: Buffer.from('{}\n'), stderr: Buffer.alloc(0) },
    ])
      expect(() => verifyChild('missing_url', result)).toThrow('compiled_integrity');
  });

  it('requires positive binding/operation controls before scoring the named fold counterfactual', () => {
    const success = [
      enabled,
      phase(),
      phase(T, 3, { phase: 'action_settled', outcome: 'ok' }),
      { ...phase(T, 4), invocation: 2, attribution: 'unlinked' },
      {
        ...phase(T, 5),
        invocation: 2,
        attribution: 'unlinked',
        phase: 'action_settled',
        outcome: 'threw',
      },
    ];
    for (const r of success.filter((r) => r.attribution === 'unlinked')) {
      delete r.fixture;
      delete r.fixture_nonce;
    }
    const rejected = {
      v: 2,
      coverage: 'prefix_only',
      event: 'recipe_create_ci_capture',
      state: 'activation_rejected',
      reason: 'venue_mismatch',
    };
    const response = (name, original, mutant = success) => ({
      status: 0,
      signal: null,
      stdout: line({
        v: 1,
        case: name,
        bound: true,
        operation: true,
        asyncBaseline: false,
        registrations: 2,
        mutantRegistrations: 2,
      }),
      stderr: Buffer.concat([...original, ...mutant].map(line)),
    });
    expect(verifyChild('valid', response('valid', success)).foldedCounterfactualRejected).toBe(
      false,
    );
    expect(
      verifyChild('missing_url', response('missing_url', [rejected])).foldedCounterfactualRejected,
    ).toBe(true);
    expect(() => verifyChild('missing_url', response('missing_url', success))).toThrow(
      'compiled-runtime-declaration-refused',
    );
    expect(() =>
      verifyChild('missing_url', response('missing_url', [rejected], [rejected])),
    ).toThrow('compiled_integrity');
  });

  it('retains exact source hashes rather than claiming source absence from an empty population', () => {
    const root = fixture();
    expect(sourceState(root).hashes).toHaveLength(3);
    expect(sourceState(root).hashes[0]).toBe(
      digest(readFileSync(join(root, 'src/server/recipes/actions.ts'))),
    );
    const path = relative(root, join(root, 'src/server/recipes/actions.ts'));
    unlinkSync(join(root, path));
    expect(() => sourceState(root)).toThrow();
  });
});
