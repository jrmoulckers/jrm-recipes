/**
 * #1312: public Actions-reader metadata, not private telemetry or an HTTP witness.
 * The transient directory is never uploaded. Physical quotas include terminators.
 * A callback checkpoint is not a producer frontier; every candidate is prefix_only.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

export const limits = Object.freeze({
  streams: 8,
  records: 8192,
  events: 4 * 1024 * 1024,
  line: 512,
  candidate: 1024,
  inbound: 24 * 1024 * 1024,
  metadata: 64 * 1024,
  receipts: 3,
  serverFiles: 1024,
  serverBytes: 32 * 1024 * 1024,
  member: 2 * 1024 * 1024,
  expanded: 128 * 1024 * 1024,
});
export const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const selected = Object.freeze({
  file: 'bug-1180.spec.ts',
  title: 'bug #1180: detail and Cook reject unsupported targets and honor valid fractional targets',
  project: 'chromium',
  attachment: 'recipe-create-ci-fixture-key',
});
export const phases = Object.freeze([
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
]);
const reasons = [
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
];
const faults = [
  'source_mismatch',
  'artifact_mismatch',
  'unsupported',
  'schema',
  'capture_failed',
  'truncated',
  'framing',
  'partial',
  'late',
  'missing',
  'receipt_integrity',
  'candidate_integrity',
  'conformance',
  'compiled_integrity',
];
export class EvidenceFault extends Error {
  constructor(code) {
    super(`recipe-create-evidence:${faults.includes(code) ? code : 'capture_failed'}`);
    this.code = faults.includes(code) ? code : 'capture_failed';
  }
}
export const fail = (code) => {
  throw new EvidenceFault(code);
};
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const line = (value) => Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
const int = (v, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(v) && v >= min && v <= max;
const number = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
const nonce = (v) => int(v, 1000000000000, 9999999999999);

function dataObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const result = {};
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !descriptor || !('value' in descriptor)) return;
    Object.defineProperty(result, key, { value: descriptor.value, enumerable: true });
  }
  return result;
}

function keys(value, expected) {
  return (
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key))
  );
}
const sameRecord = (a, b) =>
  !!a && !!b && keys(a, Object.keys(b)) && Object.keys(a).every((key) => Object.is(a[key], b[key]));
const faultList = (value) =>
  Array.isArray(value) &&
  value.length <= faults.length &&
  value.every((code) => faults.includes(code)) &&
  new Set(value).size === value.length;

function diagnosticEnvelope(text) {
  if (Buffer.byteLength(text, 'utf8') > limits.candidate) fail('truncated');
  let offset = 0;
  let candidate = false;
  let duplicate = false;
  const seenKeys = new Set();
  const whitespace = () => {
    while (offset < text.length && /[ \t\r\n]/.test(text[offset])) offset++;
  };
  const quoted = () => {
    const start = offset;
    if (text[offset++] !== '"') fail('schema');
    while (offset < text.length) {
      const character = text[offset++];
      if (character === '\\') {
        if (offset === text.length) fail('schema');
        offset++;
      } else if (character === '"') return text.slice(start, offset);
      else if (character.charCodeAt(0) < 32) fail('schema');
    }
    fail('schema');
  };
  const valueToken = () => {
    const start = offset;
    const stack = [];
    while (offset < text.length) {
      const character = text[offset];
      if (character === '"') {
        quoted();
        continue;
      }
      if (character === '{' || character === '[') stack.push(character);
      else if (character === '}' || character === ']') {
        if (!stack.length) {
          if (character !== '}') fail('schema');
          break;
        }
        const opening = stack.pop();
        if (character !== (opening === '{' ? '}' : ']')) fail('schema');
      } else if (character === ',' && !stack.length) break;
      offset++;
    }
    if (stack.length || start === offset) fail('schema');
    return text.slice(start, offset);
  };
  whitespace();
  if (text[offset++] !== '{') fail('schema');
  whitespace();
  if (text[offset] !== '}') {
    for (;;) {
      const key = JSON.parse(quoted());
      if (seenKeys.has(key)) duplicate = true;
      seenKeys.add(key);
      whitespace();
      if (text[offset++] !== ':') fail('schema');
      whitespace();
      const token = valueToken();
      // Observe every top-level occurrence BEFORE JSON.parse collapses duplicates.
      // Nested objects and strings containing marker text are not discriminators.
      if (key === 'event' || key === 'coverage') {
        const value = JSON.parse(token);
        if (
          (key === 'event' && typeof value === 'string' && value.startsWith('recipe_create_ci_')) ||
          (key === 'coverage' && value === 'prefix_only')
        )
          candidate = true;
      }
      whitespace();
      if (text[offset] === '}') break;
      if (text[offset++] !== ',') fail('schema');
      whitespace();
    }
  }
  if (text[offset++] !== '}') fail('schema');
  whitespace();
  if (offset !== text.length) fail('schema');
  return { candidate, duplicate, value: JSON.parse(text) };
}

export function selectedProject(config) {
  const projects = config?.projects?.filter((p) => p.name === selected.project);
  if (!projects || projects.length !== 1 || projects[0].repeatEach !== 1) fail('receipt_integrity');
  return projects[0];
}

/** Transport contract only; the source-present finalizer also checks the real validator. */
export function decode(value) {
  const r = dataObject(value);
  if (!r || r.v !== 2 || r.coverage !== 'prefix_only') return;
  const envelope = ['v', 'coverage', 'event'];
  const position = ['pid', 'origin_ms', 'seq', 'mono_us'];
  const positioned = position.some((key) => Object.hasOwn(r, key));
  if (
    positioned &&
    !(int(r.pid, 1, 2147483647) && number(r.origin_ms) && int(r.seq, 1, 4096) && int(r.mono_us))
  )
    return;
  if (r.event === 'recipe_create_ci_phase') {
    const linked = r.attribution === 'fixture_candidate' || r.attribution === 'ambiguous';
    const expected = [...envelope, ...position, 'invocation', 'phase', 'outcome', 'attribution'];
    if (linked) expected.push('fixture', 'fixture_nonce');
    if (
      !positioned ||
      !keys(r, expected) ||
      !int(r.invocation, 1, 256) ||
      !phases.includes(r.phase) ||
      !['reached', 'ok', 'refused', 'threw'].includes(r.outcome) ||
      (r.phase === 'action_settled' ? r.outcome === 'reached' : r.outcome !== 'reached') ||
      (linked ? r.fixture !== 1180 || !nonce(r.fixture_nonce) : r.attribution !== 'unlinked')
    )
      return;
    return r;
  }
  if (r.event === 'recipe_create_ci_attribution') {
    if (
      !positioned ||
      !keys(r, [...envelope, ...position, 'fixture', 'fixture_nonce', 'attribution', 'reason']) ||
      r.fixture !== 1180 ||
      !nonce(r.fixture_nonce) ||
      r.attribution !== 'ambiguous' ||
      r.reason !== 'duplicate_nonce'
    )
      return;
    return r;
  }
  if (r.event !== 'recipe_create_ci_capture' || !reasons.includes(r.reason)) return;
  if (!keys(r, [...envelope, ...(positioned ? position : []), 'state', 'reason'])) return;
  const allowed = {
    enabled: ['none'],
    activation_rejected: ['venue_mismatch'],
    unsupported: ['runtime_unavailable', 'clock'],
    capped: ['invocations', 'events', 'bytes'],
    capture_error: ['runtime_unavailable', 'schema', 'clock', 'short_write', 'sink'],
  };
  if (!Object.hasOwn(allowed, r.state) || !allowed[r.state].includes(r.reason)) return;
  if (!positioned && !['activation_rejected', 'unsupported', 'capture_error'].includes(r.state))
    return;
  return r;
}

export function receipt(bytes, worker, retry) {
  if (!Buffer.isBuffer(bytes) || bytes.length > limits.line) fail('receipt_integrity');
  let r;
  try {
    r = dataObject(JSON.parse(bytes.toString('utf8')));
  } catch {
    fail('receipt_integrity');
  }
  if (
    !r ||
    !Buffer.from(JSON.stringify(r), 'utf8').equals(bytes) ||
    !keys(r, ['schema', 'fixture', 'fixture_nonce', 'worker', 'retry', 'save']) ||
    !Object.values(r).every(Number.isSafeInteger) ||
    r.schema !== 1 ||
    r.fixture !== 1180 ||
    r.save !== 1 ||
    !nonce(r.fixture_nonce) ||
    !int(r.worker, 0, 65535) ||
    !int(r.retry, 0, 2) ||
    r.worker !== worker ||
    r.retry !== retry
  )
    fail('receipt_integrity');
  return r;
}

export function ownedPath(root, path) {
  root = resolve(root);
  path = resolve(path);
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) fail('capture_failed');
  for (let cursor = path; ; cursor = dirname(cursor)) {
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) fail('capture_failed');
    if (cursor === root) break;
    if (dirname(cursor) === cursor) fail('capture_failed');
  }
  return path;
}

export function readBounded(root, path, max) {
  path = ownedPath(root, path);
  if (!existsSync(path)) fail('missing');
  const before = lstatSync(path);
  if (!before.isFile() || before.nlink !== 1 || before.size > max) fail('truncated');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev || stat.size > max)
      fail('capture_failed');
    const bytes = readFileSync(fd);
    const after = fstatSync(fd);
    if (bytes.length > max || after.size !== bytes.length || after.nlink !== 1) fail('truncated');
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function createOwned(root, path) {
  path = ownedPath(root, path);
  mkdirSync(dirname(path), { recursive: true });
  ownedPath(root, path);
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  const stat = fstatSync(fd);
  if (!stat.isFile() || stat.nlink !== 1) {
    closeSync(fd);
    fail('capture_failed');
  }
  return fd;
}

export function writeOwned(root, path, bytes, max) {
  if (bytes.length > max) fail('truncated');
  const fd = createOwned(root, path);
  try {
    if (writeSync(fd, bytes) !== bytes.length) fail('capture_failed');
  } finally {
    closeSync(fd);
  }
}

export function parseSource(root, path) {
  const bytes = readBounded(root, join(root, path), limits.member);
  const ast = ts.createSourceFile(path, bytes.toString('utf8'), ts.ScriptTarget.Latest, true);
  if (ast.parseDiagnostics.length) fail('source_mismatch');
  return { bytes, ast, hash: digest(bytes) };
}
export function visit(node, predicate) {
  const found = [];
  function walk(current) {
    if (predicate(current)) found.push(current);
    ts.forEachChild(current, walk);
  }
  walk(node);
  return found;
}
const texts = (ast) => visit(ast, ts.isStringLiteralLike).map((node) => node.text);
const helperPath = 'src/server/recipes/create-ci-diagnostics.ts';
const consumerPaths = [
  'src/server/recipes/actions.ts',
  'src/server/recipes/mutations.ts',
  'tests/e2e/bug-1180.spec.ts',
];
const diagnostic =
  /recipe_create_ci_|recipe-create-ci-fixture-key|create-ci-diagnostics|__heirloomCreateCi|\bobserveCreateRecipe\b|\brecordCreatePhase\b|\bretainCreateFixtureKey\b/;
const formatRoster = Object.freeze([
  'scripts/recipe-create-compiled-probe.mjs',
  'scripts/recipe-create-evidence.mjs',
  'scripts/recipe-create-evidence.test.mjs',
  'scripts/workflow-policy.test.mjs',
]);
class FormatReportFault extends Error {
  constructor(reason) {
    super(`source-format-report:${reason}`);
  }
}
async function reportCanonicalFormat(root) {
  if (root !== repository) throw new FormatReportFault('scope');
  const require = createRequire(import.meta.url);
  let prettier;
  let tailwindVersion;
  try {
    prettier = await import('prettier');
    let directory = dirname(require.resolve('prettier-plugin-tailwindcss'));
    for (;;) {
      ownedPath(root, directory);
      const manifest = join(directory, 'package.json');
      if (existsSync(manifest)) {
        // Installed dependency manifests may legitimately be pnpm hardlinks.
        const fd = openSync(manifest, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        let bytes;
        try {
          const stat = fstatSync(fd);
          if (!stat.isFile() || stat.size > limits.member) throw new FormatReportFault('version');
          bytes = readFileSync(fd);
          if (bytes.length > limits.member) throw new FormatReportFault('version');
        } finally {
          closeSync(fd);
        }
        const data = JSON.parse(bytes.toString('utf8'));
        if (data.name === 'prettier-plugin-tailwindcss') {
          tailwindVersion = data.version;
          break;
        }
      }
      if (directory === root) throw new FormatReportFault('version');
      directory = dirname(directory);
    }
  } catch {
    throw new FormatReportFault('version');
  }
  if (prettier.version !== '3.9.6' || tailwindVersion !== '0.8.1') {
    throw new FormatReportFault('version');
  }
  let commit;
  try {
    commit = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new FormatReportFault('source');
  } catch {
    throw new FormatReportFault('source');
  }
  const frames = [];
  const frame = (value) => {
    const bytes = Buffer.from(`RECIPE_CREATE_FORMAT_V1 ${JSON.stringify(value)}\n`, 'utf8');
    if (bytes.length > 6 * 1024) throw new FormatReportFault('oversize');
    frames.push(bytes);
  };
  frame({
    kind: 'begin',
    v: 1,
    commit,
    files: formatRoster.length,
    node: process.versions.node,
    prettier: prettier.version,
    tailwind: tailwindVersion,
  });
  for (const file of formatRoster) {
    let original;
    try {
      original = readBounded(root, join(root, file), limits.member);
      if (!Buffer.from(original.toString('utf8'), 'utf8').equals(original)) {
        throw new FormatReportFault('source');
      }
    } catch {
      throw new FormatReportFault('source');
    }
    let config;
    let formatted;
    try {
      const path = join(root, file);
      const configFile = await prettier.resolveConfigFile(path);
      if (!configFile || resolve(configFile) !== join(root, 'prettier.config.js')) {
        throw new FormatReportFault('config');
      }
      config = await prettier.resolveConfig(path, { editorconfig: true });
      if (
        !config ||
        !(
          await prettier.getFileInfo(path, {
            ignorePath: join(root, '.prettierignore'),
            resolveConfig: true,
          })
        ).inferredParser
      )
        throw new FormatReportFault('config');
      formatted = Buffer.from(
        await prettier.format(original.toString('utf8'), {
          ...config,
          filepath: path,
        }),
        'utf8',
      );
    } catch {
      throw new FormatReportFault('config');
    }
    if (formatted.length > limits.member) throw new FormatReportFault('oversize');
    const encoded = formatted.toString('base64');
    const chunks = Math.ceil(encoded.length / 4096);
    frame({
      kind: 'file',
      file,
      originalBytes: original.length,
      originalSha256: digest(original),
      formattedBytes: formatted.length,
      formattedSha256: digest(formatted),
      configSha256: digest(Buffer.from(JSON.stringify(config), 'utf8')),
      chunks,
    });
    for (let index = 0; index < chunks; index++) {
      frame({
        kind: 'chunk',
        file,
        index,
        chunks,
        data: encoded.slice(index * 4096, (index + 1) * 4096),
      });
    }
  }
  const prefix = Buffer.concat(frames);
  frame({
    kind: 'end',
    files: formatRoster.length,
    records: frames.length + 1,
    bytesBeforeEnd: prefix.length,
    sha256: digest(prefix),
  });
  const report = Buffer.concat(frames);
  if (report.length > 1024 * 1024) throw new FormatReportFault('oversize');
  try {
    for (const bytes of frames) {
      await new Promise((done, reject) => {
        process.stdout.write(bytes, (error) => (error ? reject(error) : done()));
      });
    }
  } catch {
    throw new FormatReportFault('output');
  }
}

export function sourceState(root = repository) {
  const consumers = consumerPaths.map((path) => parseSource(root, path));
  const present = existsSync(ownedPath(root, join(root, helperPath)));
  if (!present) {
    if (consumers.some(({ bytes }) => diagnostic.test(bytes.toString('utf8'))))
      fail('source_mismatch');
    const actions = visit(
      consumers[0].ast,
      (n) => ts.isFunctionDeclaration(n) && n.name?.text === 'createRecipeAction',
    );
    const statement = actions[0]?.body?.statements[0];
    if (
      actions.length !== 1 ||
      !actions[0].body ||
      actions[0].body.statements.length !== 1 ||
      !ts.isReturnStatement(statement) ||
      !statement.expression ||
      !ts.isCallExpression(statement.expression) ||
      !ts.isIdentifier(statement.expression.expression) ||
      statement.expression.expression.text !== 'runCreateRecipe'
    )
      fail('source_mismatch');
    return { present: false, hashes: consumers.map(({ hash }) => hash) };
  }
  const helper = parseSource(root, helperPath);
  const exported = visit(
    helper.ast,
    (n) =>
      ts.isFunctionDeclaration(n) &&
      n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
  ).map((n) => n.name?.text);
  for (const name of [
    'readCreateCiRecord',
    'assessCreateCiEvidence',
    'observeCreateRecipe',
    'recordCreatePhase',
  ]) {
    if (exported.filter((item) => item === name).length !== 1) fail('source_mismatch');
  }
  for (const [index, names] of [
    [0, ['observeCreateRecipe', 'recordCreatePhase']],
    [1, ['recordCreatePhase']],
  ]) {
    const ast = consumers[index].ast;
    const imports = visit(
      ast,
      (n) =>
        ts.isImportDeclaration(n) &&
        ts.isStringLiteral(n.moduleSpecifier) &&
        n.moduleSpecifier.text === './create-ci-diagnostics',
    );
    if (imports.length !== 1) fail('source_mismatch');
    const bindings = imports[0].importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings) || bindings.elements.length !== names.length)
      fail('source_mismatch');
    for (const name of names) {
      if (!bindings.elements.some((e) => !e.propertyName && e.name.text === name))
        fail('source_mismatch');
      if (
        !visit(
          ast,
          (n) =>
            ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name,
        ).length
      )
        fail('source_mismatch');
    }
  }
  const spec = consumers[2].ast;
  const declarations = visit(
    spec,
    (n) =>
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === 'test' &&
      ts.isStringLiteral(n.arguments[0]) &&
      n.arguments[0].text === selected.title,
  );
  if (
    declarations.length !== 1 ||
    texts(spec).filter((text) => text === selected.title).length !== 1 ||
    texts(spec).filter((text) => text === selected.attachment).length !== 1 ||
    visit(spec, (n) => ts.isFunctionDeclaration(n) && n.name?.text === 'retainCreateFixtureKey')
      .length !== 1 ||
    !diagnostic.test(helper.bytes.toString('utf8'))
  )
    fail('source_mismatch');
  const position = spec.getLineAndCharacterOfPosition(declarations[0].getStart());
  return {
    present: true,
    hashes: [helper.hash, ...consumers.map(({ hash }) => hash)],
    selection: { line: position.line + 1, column: position.character + 1 },
  };
}

export function scanBuild(root = repository) {
  const files = [];
  const resources = [];
  let resourceBytes = 2;
  let expanded = 0;
  let bytes = 0;
  function walk(directory) {
    for (const entry of readdirSync(ownedPath(root, directory), { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name, 'en'),
    )) {
      const path = ownedPath(root, join(directory, entry.name));
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) fail('artifact_mismatch');
      if (stat.isDirectory()) walk(path);
      else if (stat.isFile()) {
        expanded += stat.size;
        if (expanded > limits.expanded) fail('truncated');
        const rel = relative(join(root, '.next'), path).split(sep).join('/');
        if ((rel.startsWith('server/') || rel === 'webpack-runtime.js') && /\.(?:js|mjs|cjs)$/i.test(path)) {
          const data = readBounded(root, path, limits.member);
          bytes += data.length;
          if (bytes > limits.serverBytes || files.length === limits.serverFiles) fail('truncated');
          files.push({ path, relative: rel, bytes: data, hash: digest(data) });
        } else {
          const row = [rel, stat.size];
          resourceBytes += line(row).length;
          if (resourceBytes > limits.metadata) fail('truncated');
          resources.push(row);
        }
      } else fail('artifact_mismatch');
    }
  }
  walk(join(root, '.next'));
  if (!files.length) fail('artifact_mismatch');
  return { files, bytes, expanded, resources };
}

export function applicability(root = repository, build = scanBuild(root)) {
  const source = sourceState(root);
  const markers = build.files.filter(({ bytes }) => diagnostic.test(bytes.toString('utf8')));
  if (source.present !== markers.length > 0) fail('artifact_mismatch');
  return {
    present: source.present,
    source: source.hashes,
    ...(source.selection ? { selection: source.selection } : {}),
    serverFiles: build.files.length,
    serverBytes: build.bytes,
    buildId: digest(readBounded(root, join(root, '.next', 'BUILD_ID'), limits.line)),
    expandedBytes: build.expanded,
    resources: build.resources,
    artifact: digest(line(build.files.map(({ relative, hash }) => [relative, hash]))),
  };
}

function resourceMap(rows) {
  if (!Array.isArray(rows) || line(rows).length > limits.metadata) return;
  const map = new Map();
  for (const row of rows) {
    if (
      !Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' ||
      Buffer.byteLength(row[0], 'utf8') > limits.line || isAbsolute(row[0]) ||
      row[0].includes('\\') || row[0].split('/').some((part) => part === '..' || part === '.') ||
      !int(row[1], 0, limits.expanded) || map.has(row[0])
    ) return;
    map.set(row[0], row[1]);
  }
  return map;
}

function runtimeResourceKind(path) {
  if (/\.(?:js|mjs|cjs|wasm|node|exe|dll|so|dylib|sh|ps1|bat|cmd)$/i.test(path)) return;
  if (path === 'trace') return 'next-trace';
  if (path.startsWith('cache/images/')) return 'image-cache';
  if (path.startsWith('cache/fetch-cache/')) return 'fetch-cache';
  if (path.startsWith('cache/')) return 'next-cache';
  for (const name of ['sitemap.xml', 'robots.txt', 'manifest.webmanifest', 'favicon.ico']) {
    if (path === `server/app/${name}.body`) return `${name}-body`;
    if (path === `server/app/${name}.meta`) return `${name}-meta`;
  }
  if (path.startsWith('server/app/') && /\.(?:body|meta|rsc|html)$/.test(path)) return 'route-cache';
}

function resourceChanges(before, after) {
  const first = resourceMap(before?.resources);
  const second = resourceMap(after?.resources);
  if (!first || !second) return;
  const changes = [];
  for (const path of [...new Set([...first.keys(), ...second.keys()])].sort()) {
    if (first.has(path) === second.has(path) && first.get(path) === second.get(path)) continue;
    changes.push({
      kind: runtimeResourceKind(path) ?? 'unclassified',
      before: first.has(path) ? first.get(path) : null,
      after: second.has(path) ? second.get(path) : null,
    });
  }
  return changes;
}

export function sameApplicability(before, after) {
  if (
    !before ||
    !after ||
    !int(before.expandedBytes, 1, limits.expanded) ||
    !int(after.expandedBytes, 1, limits.expanded)
  )
    return false;
  const changes = resourceChanges(before, after);
  if (!changes || changes.some((change) => change.kind !== 'next-trace')) return false;
  const delta = changes.reduce((sum, change) => sum + (change.after ?? 0) - (change.before ?? 0), 0);
  if (after.expandedBytes - before.expandedBytes !== delta) return false;
  const first = { ...before };
  const second = { ...after };
  // Next's runtime trace stays budgeted independently of immutable implementation identity.
  delete first.expandedBytes;
  delete second.expandedBytes;
  delete first.resources;
  delete second.resources;
  return line(first).equals(line(second));
}

export const runDirectory = (root) => join(root, 'ci-artifact', 'recipe-create-evidence', 'run');
const metadataNames = ['applicability.json', 'compiled.json', 'control.ndjson', 'ledger.ndjson'];
export function metadataBytes(root) {
  return metadataNames.reduce((sum, name) => {
    const path = ownedPath(root, join(runDirectory(root), name));
    return sum + (existsSync(path) ? lstatSync(path).size : 0);
  }, 0);
}
export function metadataWrite(root, name, value) {
  if (!metadataNames.includes(name)) fail('schema');
  const bytes = line(value);
  if (metadataBytes(root) + bytes.length > limits.metadata) fail('truncated');
  writeOwned(root, join(runDirectory(root), name), bytes, limits.metadata);
}
export function metadataRead(root, name) {
  if (metadataBytes(root) > limits.metadata) fail('truncated');
  return JSON.parse(
    readBounded(root, join(runDirectory(root), name), limits.metadata).toString('utf8'),
  );
}

export class Capture {
  constructor(root = repository) {
    this.root = root;
    this.faults = new Set();
    this.records = 0;
    this.bytes = 0;
    this.inbound = 0;
    this.pending = '';
    this.pendingPhysical = 0;
    this.eventBytes = 0;
    this.streams = new Set();
    this.receipts = 0;
    this.ended = false;
    this.discarding = false;
    this.fds = {};
    for (const name of ['control.ndjson', 'ledger.ndjson', 'events.ndjson']) {
      this.fds[name] = createOwned(root, join(runDirectory(root), name));
    }
    this.control({ kind: 'begin' });
  }
  append(name, bytes) {
    if (name !== 'events.ndjson' && metadataBytes(this.root) + bytes.length > limits.metadata)
      fail('truncated');
    const fd = this.fds[name];
    if (!int(fd) || fstatSync(fd).nlink !== 1 || writeSync(fd, bytes) !== bytes.length)
      fail('capture_failed');
  }
  control(value) {
    const bytes = line({ ...value, faults: this.faultCodes() });
    if (bytes.length > limits.line) fail('truncated');
    this.append('control.ndjson', bytes);
  }
  faultCodes() {
    const codes = [...this.faults].sort();
    if (!faultList(codes)) fail('schema');
    return codes;
  }
  fault(code) {
    code = faults.includes(code) ? code : 'capture_failed';
    if (this.faults.has(code)) return;
    this.faults.add(code);
    try {
      this.control({ kind: 'fault', code });
    } catch {
      // The next available checkpoint repeats the complete known fault set.
      console.error('::warning::recipe-create-evidence:capture_failed');
    }
  }
  stderr(chunk, test, result) {
    if (test !== undefined || result !== undefined) return;
    if (this.ended) this.fault('late');
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    this.inbound += bytes.length;
    if (this.inbound > limits.inbound) {
      this.fault('truncated');
      return;
    }
    const text = bytes.toString('utf8');
    // Playwright 1.62.1 prefixOutputLines adds this prefix to EVERY fragment/line.
    // Only its exact plain/dim encodings are admitted, never arbitrary ANSI.
    let offset = 0;
    while (offset < text.length) {
      const newline = text.indexOf('\n', offset);
      const end = newline === -1 ? text.length : newline + 1;
      const fragment = text.slice(offset, end);
      offset = end;
      const prefix = ['[WebServer] ', '\u001b[2m[WebServer] \u001b[22m'].find((value) =>
        fragment.startsWith(value),
      );
      if (prefix === undefined) {
        this.fault('framing');
        continue;
      }
      const payload = fragment.slice(prefix.length);
      if (this.discarding) {
        if (payload.endsWith('\n')) this.discarding = false;
        continue;
      }
      const incoming = Buffer.byteLength(fragment, 'utf8');
      if (this.pendingPhysical + incoming > limits.candidate) {
        const start = this.pending || payload.slice(0, limits.candidate);
        if (diagnostic.test(start) || start.trimStart().startsWith('{')) this.fault('truncated');
        this.pending = '';
        this.pendingPhysical = 0;
        this.discarding = !payload.endsWith('\n');
        continue;
      }
      this.pending += payload;
      this.pendingPhysical += incoming;
      if (!payload.endsWith('\n')) continue;
      const candidate = this.pending;
      const physical = this.pendingPhysical;
      this.pending = '';
      this.pendingPhysical = 0;
      if (!candidate.trimStart().startsWith('{')) continue;
      let envelope;
      try {
        envelope = diagnosticEnvelope(candidate);
      } catch {
        this.fault('schema');
        continue;
      }
      if (!envelope.candidate) continue;
      const record = decode(envelope.value);
      if (
        envelope.duplicate ||
        !record ||
        !line(record).equals(Buffer.from(candidate, 'utf8')) ||
        Buffer.byteLength(candidate, 'utf8') > limits.line
      ) {
        this.fault('schema');
        continue;
      }
      const encoded = line(record);
      if (
        this.records === limits.records ||
        this.bytes + physical > limits.events ||
        this.eventBytes + encoded.length > limits.events
      ) {
        this.fault('truncated');
        continue;
      }
      if ('pid' in record) {
        const key = `${record.pid}:${record.origin_ms}`;
        if (!this.streams.has(key) && this.streams.size === limits.streams) {
          this.fault('truncated');
          continue;
        }
        this.streams.add(key);
      }
      this.append('events.ndjson', encoded);
      this.records++;
      this.bytes += physical;
      this.eventBytes += encoded.length;
    }
  }
  testEnd(test, result) {
    if (!isSelected(test, this.root)) return;
    if (this.ended) this.fault('late');
    if (this.receipts === limits.receipts) fail('receipt_integrity');
    if (
      test.repeatEachIndex !== 0 ||
      !int(result.workerIndex, 0, 65535) ||
      !int(result.retry, 0, 2)
    )
      fail('receipt_integrity');
    const bytes = attachmentBytes(this.root, result.attachments);
    const value = receipt(bytes, result.workerIndex, result.retry);
    if (
      typeof test.id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(test.id) ||
      !int(test.location.line, 1) ||
      !int(test.location.column, 1)
    )
      fail('receipt_integrity');
    const checkpoint = line({
      receipt: value,
      sha256: digest(bytes),
      id: test.id,
      line: test.location.line,
      column: test.location.column,
      faults: this.faultCodes(),
    });
    if (checkpoint.length > limits.line) fail('truncated');
    this.append('ledger.ndjson', checkpoint);
    this.receipts++;
  }
  end() {
    if (this.ended) this.fault('late');
    this.ended = true;
    if (this.pending || this.discarding) this.fault('partial');
    this.control({
      kind: 'end',
      records: this.records,
      bytes: this.bytes,
      eventBytes: this.eventBytes,
      inbound: this.inbound,
      streams: this.streams.size,
      receipts: this.receipts,
    });
  }
}

export function isSelected(test, root = repository) {
  return (
    test.title === selected.title &&
    typeof test.location?.file === 'string' &&
    resolve(test.location.file) === join(root, 'tests', 'e2e', selected.file) &&
    test.parent?.project()?.name === selected.project
  );
}

export function attachmentBytes(root, attachments) {
  if (!Array.isArray(attachments)) fail('receipt_integrity');
  const matches = attachments.filter((item) => item.name === selected.attachment);
  if (matches.length !== 1 || matches[0].contentType !== 'application/json')
    fail('receipt_integrity');
  const item = matches[0];
  if (Buffer.isBuffer(item.body) && item.path === undefined) return item.body;
  if (typeof item.body === 'string' && item.path === undefined) {
    if (
      item.body.length > Math.ceil(limits.line / 3) * 4 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(item.body)
    )
      fail('receipt_integrity');
    const bytes = Buffer.from(item.body, 'base64');
    if (bytes.toString('base64') !== item.body) fail('receipt_integrity');
    return bytes;
  }
  if (typeof item.path === 'string' && item.body === undefined) {
    const path = resolve(root, item.path);
    return readBounded(join(root, 'test-results'), path, limits.line);
  }
  fail('receipt_integrity');
}

function ndjson(root, name, max) {
  const bytes = readBounded(root, join(runDirectory(root), name), max);
  if (bytes.length && bytes.at(-1) !== 10) fail('partial');
  const maximum =
    name === 'events.ndjson'
      ? limits.records
      : name === 'ledger.ndjson'
        ? limits.receipts
        : faults.length + 2;
  const records = [];
  try {
    let offset = 0;
    while (offset < bytes.length) {
      if (records.length === maximum) fail('truncated');
      const end = bytes.indexOf(10, offset);
      if (end === -1 || end + 1 - offset > limits.line) fail('schema');
      const raw = bytes.subarray(offset, end + 1);
      const record = JSON.parse(raw.toString('utf8'));
      if (!line(record).equals(raw)) fail('schema');
      records.push(record);
      offset = end + 1;
    }
    return { bytes, records };
  } catch (error) {
    if (error instanceof EvidenceFault) throw error;
    fail('schema');
  }
}

export function rawSelected(report, root = repository) {
  selectedProject(report.config);
  if (typeof report.config.rootDir !== 'string') fail('receipt_integrity');
  const found = [];
  function walk(suites) {
    if (!Array.isArray(suites)) fail('receipt_integrity');
    for (const suite of suites) {
      for (const spec of suite.specs ?? []) {
        if (
          spec.title !== selected.title ||
          typeof spec.file !== 'string' ||
          resolve(report.config.rootDir, spec.file) !== join(root, 'tests', 'e2e', selected.file)
        )
          continue;
        for (const test of spec.tests ?? []) {
          if (test.projectName === selected.project)
            found.push({ ...test, id: spec.id, line: spec.line, column: spec.column });
        }
      }
      walk(suite.suites ?? []);
    }
  }
  walk(report.suites);
  if (found.length !== 1) fail('receipt_integrity');
  return found[0];
}

export function compareReceipts(root, report, ledger) {
  const actual = rawSelected(report, root);
  const results = actual.results;
  if (
    !Array.isArray(results) ||
    !results.length ||
    results.length > limits.receipts ||
    results.length !== ledger.length
  )
    fail('receipt_integrity');
  const seen = new Set();
  return results.map((result, index) => {
    const bytes = attachmentBytes(root, result.attachments);
    const value = receipt(bytes, result.workerIndex, result.retry);
    const entry = ledger[index];
    if (
      !entry ||
      !keys(entry, ['receipt', 'sha256', 'id', 'line', 'column', 'faults']) ||
      !faultList(entry.faults) ||
      entry.faults.length !== 0 ||
      actual.id !== entry.id ||
      actual.line !== entry.line ||
      actual.column !== entry.column ||
      digest(bytes) !== entry.sha256 ||
      !line(value).equals(line(entry.receipt)) ||
      result.retry !== index ||
      seen.has(value.fixture_nonce)
    )
      fail('receipt_integrity');
    seen.add(value.fixture_nonce);
    return value;
  });
}

export function conformanceSamples() {
  const p = { v: 2, coverage: 'prefix_only', pid: 1, origin_ms: 0.5, seq: 1, mono_us: 0 };
  const samples = [];
  for (const phase of phases) {
    for (const outcome of ['reached', 'ok', 'refused', 'threw']) {
      for (const attribution of ['unlinked', 'fixture_candidate', 'ambiguous']) {
        samples.push({
          ...p,
          event: 'recipe_create_ci_phase',
          invocation: 1,
          phase,
          outcome,
          attribution,
          ...(attribution === 'unlinked' ? {} : { fixture: 1180, fixture_nonce: 1234567890123 }),
        });
      }
    }
  }
  for (const state of [
    'enabled',
    'activation_rejected',
    'unsupported',
    'capped',
    'capture_error',
  ]) {
    for (const reason of reasons) {
      samples.push({ ...p, event: 'recipe_create_ci_capture', state, reason });
      samples.push({
        v: 2,
        coverage: 'prefix_only',
        event: 'recipe_create_ci_capture',
        state,
        reason,
      });
    }
  }
  samples.push({
    ...p,
    event: 'recipe_create_ci_attribution',
    fixture: 1180,
    fixture_nonce: 1234567890123,
    attribution: 'ambiguous',
    reason: 'duplicate_nonce',
  });
  const valid = samples.filter((r) => decode(r));
  for (const r of valid) {
    samples.push({ ...r, unknown: 'PRIVATE_CANARY' });
    for (const key of Object.keys(r)) {
      const missing = { ...r };
      delete missing[key];
      samples.push(missing);
      samples.push({ ...r, [key]: null });
      samples.push({ ...r, [key]: 'PRIVATE_CANARY' });
      if (typeof r[key] === 'number') {
        for (const bad of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, '1']) {
          samples.push({ ...r, [key]: bad });
        }
      }
    }
  }
  return samples;
}

export async function backendContract(root) {
  if (process.env.RECIPE_CREATE_CI_DIAGNOSTICS !== undefined) fail('conformance');
  const backend = await import(pathToFileURL(join(root, helperPath)).href);
  if (
    typeof backend.readCreateCiRecord !== 'function' ||
    typeof backend.assessCreateCiEvidence !== 'function'
  )
    fail('conformance');
  let accepted = 0;
  let rejected = 0;
  for (const sample of conformanceSamples()) {
    const ours = decode(sample);
    const theirs = backend.readCreateCiRecord(sample);
    if (Boolean(ours) !== Boolean(theirs) || (ours && !sameRecord(ours, theirs)))
      fail('conformance');
    if (ours) accepted++;
    else rejected++;
  }
  if (!accepted || !rejected) fail('conformance');
  return { backend, accepted, rejected };
}

export function selectCandidates(backend, records, receipts) {
  const retained = [];
  for (const key of receipts) {
    const assessment = backend.assessCreateCiEvidence(records, key.fixture_nonce);
    if (
      assessment.state !== 'fixture_candidate' ||
      assessment.coverage !== 'prefix_only' ||
      !Array.isArray(assessment.records) ||
      !assessment.records.length ||
      !assessment.records.every(
        (r) =>
          r.event === 'recipe_create_ci_phase' &&
          r.fixture_nonce === key.fixture_nonce &&
          r.fixture === 1180 &&
          r.attribution === 'fixture_candidate' &&
          records.some((original) => sameRecord(original, r)),
      )
    )
      fail('candidate_integrity');
    const candidate = assessment.records[0];
    if (
      !records.some(
        (r) =>
          r.event === 'recipe_create_ci_capture' &&
          r.state === 'enabled' &&
          r.pid === candidate.pid &&
          r.origin_ms === candidate.origin_ms,
      )
    )
      fail('candidate_integrity');
    retained.push(...assessment.records);
  }
  return retained;
}

export async function retain(root = repository) {
  const state = metadataRead(root, 'applicability.json');
  const actual = applicability(root);
  if (!line(state).equals(line(actual))) {
    const fields = [
      'present',
      'source',
      'serverFiles',
      'serverBytes',
      'buildId',
      'expandedBytes',
      'resources',
      'artifact',
      'selection',
    ];
    const changed = fields.filter(
      (name) => !line(state?.[name] ?? null).equals(line(actual[name] ?? null)),
    );
    const observation = line({
      event: 'recipe_create_artifact_binding',
      changed: changed.length ? changed : ['descriptor_shape'],
      expandedBefore: int(state?.expandedBytes, 1, limits.expanded) ? state.expandedBytes : null,
      expandedAfter: actual.expandedBytes,
    });
    if (
      observation.length > limits.line ||
      metadataBytes(root) + observation.length > limits.metadata
    )
      fail('truncated');
    if (writeSync(1, observation) !== observation.length) fail('capture_failed');
    let controlBytes = observation.length;
    const changes = resourceChanges(state, actual);
    if (changes) {
      for (const [ordinal, change] of changes.entries()) {
        const bytes = line({ event: 'recipe_create_runtime_resource', ordinal, ...change });
        controlBytes += bytes.length;
        if (bytes.length > limits.line || metadataBytes(root) + controlBytes > limits.metadata) fail('truncated');
        if (writeSync(1, bytes) !== bytes.length) fail('capture_failed');
      }
    }
  }
  if (!sameApplicability(state, actual)) fail('artifact_mismatch');
  const output = join(root, 'playwright-report', 'recipe-create-evidence');
  if (!actual.present) {
    writeOwned(
      root,
      join(output, 'summary.json'),
      line({
        state: 'feature_absent',
        compiled: 'compiled_not_applicable',
        receipt: 'receipt_not_applicable',
      }),
      limits.metadata,
    );
    writeOwned(root, join(output, 'events.ndjson'), Buffer.alloc(0), limits.events);
    console.log('feature_absent compiled_not_applicable receipt_not_applicable');
    return;
  }
  const proof = metadataRead(root, 'compiled.json');
  if (
    proof.state !== 'proved' ||
    proof.artifact !== actual.artifact ||
    !line(proof.cases).equals(
      line(['valid', 'missing_bypass', 'changed_bypass', 'missing_url', 'changed_url']),
    )
  )
    fail('compiled_integrity');
  const control = ndjson(root, 'control.ndjson', limits.metadata);
  const ledger = ndjson(root, 'ledger.ndjson', limits.metadata);
  const events = ndjson(root, 'events.ndjson', limits.events);
  const first = control.records[0];
  const last = control.records.at(-1);
  if (
    !first ||
    !keys(first, ['kind', 'faults']) ||
    first.kind !== 'begin' ||
    !faultList(first.faults) ||
    first.faults.length !== 0 ||
    control.records.length !== 2 ||
    last?.kind !== 'end' ||
    !keys(last, [
      'kind',
      'records',
      'bytes',
      'eventBytes',
      'inbound',
      'streams',
      'receipts',
      'faults',
    ]) ||
    !faultList(last.faults) ||
    last.faults.length !== 0 ||
    !['records', 'bytes', 'eventBytes', 'inbound', 'streams', 'receipts'].every((key) =>
      int(last[key]),
    ) ||
    last.inbound > limits.inbound ||
    last.streams > limits.streams ||
    last.records !== events.records.length ||
    last.eventBytes !== events.bytes.length ||
    last.bytes < last.eventBytes ||
    last.bytes > limits.events ||
    last.receipts !== ledger.records.length ||
    last.records > limits.records
  )
    fail('capture_failed');
  if (metadataBytes(root) > limits.metadata) fail('truncated');
  const report = JSON.parse(
    readBounded(root, join(root, 'playwright-report', 'results.json'), limits.expanded).toString(
      'utf8',
    ),
  );
  const discovery = JSON.parse(
    readBounded(
      root,
      join(root, 'ci-artifact', 'playwright-discovery.json'),
      limits.expanded,
    ).toString('utf8'),
  );
  const discovered = rawSelected(discovery, root);
  const raw = rawSelected(report, root);
  if (
    !Array.isArray(discovered.results) ||
    discovered.results.length !== 0 ||
    discovered.id !== raw.id ||
    discovered.line !== actual.selection.line ||
    discovered.column !== actual.selection.column
  )
    fail('receipt_integrity');
  const receipts = compareReceipts(root, report, ledger.records);
  const { backend, accepted, rejected } = await backendContract(root);
  const records = events.records.map((r) => {
    const value = decode(r);
    if (!value || line(value).length > limits.line) fail('schema');
    return value;
  });
  const retained = selectCandidates(backend, records, receipts);
  const bytes = Buffer.concat(retained.map(line));
  writeOwned(root, join(output, 'events.ndjson'), bytes, limits.events);
  writeOwned(
    root,
    join(output, 'summary.json'),
    line({
      state: 'fixture_candidate',
      coverage: 'prefix_only',
      receipts,
      records: retained.length,
      bytes: bytes.length,
      observed: {
        records: last.records,
        bytes: last.bytes,
        inbound: last.inbound,
        streams: last.streams,
      },
      conformance: { accepted, rejected },
    }),
    limits.metadata,
  );
}

export async function main(args = process.argv.slice(2)) {
  const [mode, rootArg, ...extra] = args;
  const root = rootArg ? resolve(rootArg) : repository;
  if (extra.length) fail('schema');
  if (mode === 'format') await reportCanonicalFormat(root);
  else if (mode === 'prepare') {
    const state = applicability(root);
    metadataWrite(root, 'applicability.json', state);
    if (process.env.GITHUB_OUTPUT) {
      const fd = openSync(process.env.GITHUB_OUTPUT, 'a');
      try {
        const bytes = Buffer.from(`enabled=${state.present ? 'true' : 'false'}\n`, 'utf8');
        if (writeSync(fd, bytes) !== bytes.length) fail('capture_failed');
      } finally {
        closeSync(fd);
      }
    }
    console.log(
      state.present
        ? 'feature_present compiled_required receipt_required'
        : 'feature_absent compiled_not_applicable receipt_not_applicable',
    );
  } else if (mode === 'retain') {
    try {
      await retain(root);
    } catch (error) {
      const code = error instanceof EvidenceFault ? error.code : 'capture_failed';
      const output = join(root, 'playwright-report', 'recipe-create-evidence');
      try {
        writeOwned(
          root,
          join(output, 'summary.json'),
          line({
            state: 'unknown',
            coverage: 'prefix_only',
            reason: code,
          }),
          limits.metadata,
        );
      } catch {
        console.error('recipe-create-evidence:capture_failed');
      }
      throw error;
    }
  } else fail('schema');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(
      error instanceof EvidenceFault || error instanceof FormatReportFault
        ? error.message
        : 'recipe-create-evidence:capture_failed',
    );
    process.exitCode = 1;
  });
}
