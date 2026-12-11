/**
 * Executes only original registration wrappers and the resolved dependency closure.
 * This is a bounded semantic capability context, NOT a hardened node:vm sandbox.
 * Unknown shapes/capabilities refuse; a source model never substitutes for a bundle.
 */
import { spawnSync } from 'node:child_process';
import { writeSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, Script } from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';
import {
  applicability,
  decode,
  digest,
  EvidenceFault,
  fail,
  limits,
  line,
  metadataRead,
  metadataWrite,
  readBounded,
  repository,
  runDirectory,
  sameApplicability,
  scanBuild,
  visit,
  writeOwned,
} from './recipe-create-evidence.mjs';

export const cases = Object.freeze([
  'valid',
  'missing_bypass',
  'changed_bypass',
  'missing_url',
  'changed_url',
]);
const nativeRequire = createRequire(import.meta.url);
const natives = new Set([
  'async_hooks',
  'fs',
  'perf_hooks',
  'node:async_hooks',
  'node:fs',
  'node:perf_hooks',
]);
const publicNames = ['NEXT_PUBLIC_DEV_AUTH_BYPASS', 'NEXT_PUBLIC_APP_URL'];
const strings = (node) => visit(node, ts.isStringLiteralLike).map((n) => n.text);
const property = (n, name) => ts.isPropertyAccessExpression(n) && n.name.text === name;
const identifier = (n, name) => ts.isIdentifier(n) && n.text === name;
const unsupported = () => fail('unsupported');

function parse(file) {
  const ast = ts.createSourceFile(
    file.path,
    file.bytes.toString('utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  if (ast.parseDiagnostics.length) unsupported();
  return ast;
}

function unparen(node) {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}
function comma(node) {
  node = unparen(node);
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.CommaToken
    ? [...comma(node.left), ...comma(node.right)]
    : [node];
}

/** Unwrap only one zero-argument registration IIFE, never an arbitrary invocation. */
function statements(ast) {
  let list = [...ast.statements];
  if (list.length === 1 && ts.isExpressionStatement(list[0])) {
    const call = unparen(list[0].expression);
    if (ts.isCallExpression(call)) {
      const fn = unparen(call.expression);
      if (
        call.arguments.length ||
        (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) ||
        fn.parameters.length ||
        !ts.isBlock(fn.body) ||
        fn.modifiers?.length ||
        fn.asteriskToken
      )
        unsupported();
      list = [...fn.body.statements];
    }
  }
  return list.flatMap((statement) => {
    if (ts.isExpressionStatement(statement)) {
      if (ts.isStringLiteral(statement.expression) && statement.expression.text === 'use strict')
        return [];
      return comma(statement.expression).map((expression) => ({ expression }));
    }
    if (ts.isVariableStatement(statement)) {
      return [...statement.declarationList.declarations].map((declaration) => {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) unsupported();
        return { name: declaration.name.text, expression: unparen(declaration.initializer) };
      });
    }
    if (ts.isFunctionDeclaration(statement) && statement.name) return [{ declaration: statement }];
    unsupported();
  });
}

function assignment(n) {
  return ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken;
}
function numeric(n) {
  return ts.isNumericLiteral(n) && /^\d+$/.test(n.text);
}
function moduleProperties(table) {
  if (!ts.isObjectLiteralExpression(table) || !table.properties.length) unsupported();
  return [...table.properties].map((entry) => {
    if (
      !ts.isPropertyAssignment(entry) ||
      !numeric(entry.name) ||
      (!ts.isArrowFunction(entry.initializer) && !ts.isFunctionExpression(entry.initializer)) ||
      !ts.isBlock(entry.initializer.body)
    )
      unsupported();
    return { id: entry.name.text, node: entry.initializer };
  });
}

/** Closed registration shape: table -> original C(table) -> denied X -> export. */
export function registration(file) {
  const ast = parse(file);
  const operations = statements(ast);
  const tableNames = new Set(['exports']);
  let modules;
  let runtime;
  let runtimeName;
  let c = 0;
  let x = 0;
  let startupResult;
  const seen = new Set();
  for (const operation of operations) {
    if (operation.declaration) unsupported();
    const e = operation.expression;
    if (
      operation.name &&
      ts.isObjectLiteralExpression(e) &&
      e.properties.length === 0 &&
      !modules &&
      !runtime
    ) {
      tableNames.add(operation.name);
      continue;
    }
    if (
      assignment(e) &&
      ts.isPropertyAccessExpression(e.left) &&
      ts.isIdentifier(e.left.expression) &&
      tableNames.has(e.left.expression.text) &&
      !runtime
    ) {
      const name = e.left.name.text;
      if (seen.has(name)) unsupported();
      seen.add(name);
      if (name === 'id' && numeric(e.right)) continue;
      if (
        name === 'ids' &&
        ts.isArrayLiteralExpression(e.right) &&
        e.right.elements.length &&
        e.right.elements.every(numeric)
      )
        continue;
      if (name === 'modules') {
        modules = moduleProperties(e.right);
        continue;
      }
      unsupported();
    }
    if (
      operation.name &&
      modules &&
      !runtime &&
      ts.isCallExpression(e) &&
      identifier(e.expression, 'require') &&
      e.arguments.length === 1 &&
      ts.isStringLiteral(e.arguments[0]) &&
      /^(?:\.\.\/|\.\/)*webpack-runtime\.js$/.test(e.arguments[0].text)
    ) {
      runtime = e.arguments[0].text;
      runtimeName = operation.name;
      continue;
    }
    if (
      runtime &&
      !operation.name &&
      ts.isCallExpression(e) &&
      property(e.expression, 'C') &&
      identifier(e.expression.expression, runtimeName) &&
      e.arguments.length === 1 &&
      ts.isIdentifier(e.arguments[0]) &&
      tableNames.has(e.arguments[0].text) &&
      c === 0 &&
      x === 0
    ) {
      c++;
      continue;
    }
    if (
      runtime &&
      c === 1 &&
      x === 0 &&
      operation.name &&
      ts.isCallExpression(e) &&
      property(e.expression, 'X') &&
      identifier(e.expression.expression, runtimeName) &&
      e.arguments.length === 3 &&
      numeric(e.arguments[0]) &&
      ts.isArrayLiteralExpression(e.arguments[1]) &&
      e.arguments[1].elements.every(numeric) &&
      ts.isArrowFunction(e.arguments[2]) &&
      e.arguments[2].parameters.length === 0 &&
      !e.arguments[2].modifiers?.length
    ) {
      x++;
      startupResult = operation.name;
      continue;
    }
    if (
      x === 1 &&
      !operation.name &&
      assignment(e) &&
      property(e.left, 'exports') &&
      identifier(e.left.expression, 'module') &&
      identifier(e.right, startupResult)
    )
      continue;
    unsupported();
  }
  if (!modules || !seen.has('id') || !seen.has('ids') || !seen.has('modules')) unsupported();
  if (runtime ? c !== 1 || x !== 1 : c !== 0 || x !== 0) unsupported();
  return { file, ast, modules, runtime };
}

/** Runtime setup may define functions, but may not perform top-level I/O/startup. */
export function runtimeShape(file) {
  const ast = parse(file);
  const urlCalls = new Set();
  const directoryReferences = new Set();
  const exports = new Map();
  const reserved = new Set([
    'Object',
    'module',
    'exports',
    'require',
    '__dirname',
    'process',
    'Buffer',
  ]);
  const intrinsic = (e, locals) =>
    !locals.has('Object') && property(e, 'getPrototypeOf') && identifier(e.expression, 'Object');
  const prototypeAlias = (e, locals) => {
    if (!ts.isConditionalExpression(e) || !intrinsic(e.condition, locals)) return false;
    const yes = e.whenTrue;
    const no = e.whenFalse;
    if (
      !ts.isArrowFunction(yes) ||
      !ts.isArrowFunction(no) ||
      yes.parameters.length !== 1 ||
      no.parameters.length !== 1 ||
      !ts.isIdentifier(yes.parameters[0].name) ||
      !ts.isIdentifier(no.parameters[0].name) ||
      reserved.has(yes.parameters[0].name.text) ||
      reserved.has(no.parameters[0].name.text)
    )
      return false;
    return (
      ts.isCallExpression(yes.body) &&
      intrinsic(yes.body.expression, locals) &&
      yes.body.arguments.length === 1 &&
      identifier(yes.body.arguments[0], yes.parameters[0].name.text) &&
      property(no.body, '__proto__') &&
      identifier(no.body.expression, no.parameters[0].name.text)
    );
  };
  const ownerReference = (node, scope, owner) =>
    !!owner && ts.isIdentifier(node) && scope.get(node.text) === owner;
  const urlBase = (e, target, scope, owner) => {
    if (
      !property(target, 'b') ||
      !ownerReference(target.expression, scope, owner) ||
      !ts.isCallExpression(e) ||
      !property(e.expression, 'pathToFileURL') ||
      !ts.isCallExpression(e.expression.expression) ||
      !identifier(e.expression.expression.expression, 'require') ||
      e.expression.expression.arguments.length !== 1 ||
      !ts.isStringLiteral(e.expression.expression.arguments[0]) ||
      e.expression.expression.arguments[0].text !== 'url' ||
      e.arguments.length !== 1
    )
      return false;
    const argument = e.arguments[0];
    if (
      !ts.isBinaryExpression(argument) ||
      argument.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
      !identifier(argument.left, '__dirname') ||
      !ts.isStringLiteral(argument.right) ||
      argument.right.text !== '/./chunks/'
    )
      return false;
    urlCalls.add(e.expression.expression);
    directoryReferences.add(argument.left);
    return true;
  };
  const valueKind = (expression, scope) => {
    const e = unparen(expression);
    if (ts.isFunctionExpression(e) || ts.isArrowFunction(e) || prototypeAlias(e, scope))
      return 'function';
    if (ts.isObjectLiteralExpression(e)) return 'owned-object';
    if (ts.isArrayLiteralExpression(e)) return 'owned-array';
    if (ts.isIdentifier(e)) return scope.get(e.text)?.kind ?? 'primitive';
    return 'primitive';
  };
  const runtimeWrite = (target, scope, owner, kind) => {
    // Bootstrap slots are write-once VM-owned values; the native URL is not a write root.
    if (!ts.isPropertyAccessExpression(target) || !owner) return false;
    let slot;
    if (ownerReference(target.expression, scope, owner)) {
      slot = target.name.text;
      const expected = new Map([
        ...['m', 'amdO', 'f'].map((name) => [name, 'owned-object']),
        ...['n', 't', 'd', 'e', 'u', 'o', 'r', 'nmd', 'X', 'C'].map((name) => [name, 'function']),
        ['p', 'primitive'],
        ['nc', 'primitive'],
      ]);
      if (expected.get(slot) !== kind) return false;
    } else if (
      target.name.text === 'require' &&
      property(target.expression, 'f') &&
      ownerReference(target.expression.expression, scope, owner) &&
      owner.slots.get('f') === 'owned-object' &&
      kind === 'function'
    ) {
      slot = 'f.require';
    } else return false;
    if (owner.slots.has(slot)) return false;
    owner.slots.set(slot, kind);
    return true;
  };
  const safe = (expression, locals, owner) => {
    const e = unparen(expression);
    if (
      (ts.isIdentifier(e) && (locals.has(e.text) || e.text === 'undefined')) ||
      ts.isLiteralExpression(e) ||
      e.kind === ts.SyntaxKind.TrueKeyword ||
      e.kind === ts.SyntaxKind.FalseKeyword ||
      e.kind === ts.SyntaxKind.NullKeyword ||
      ts.isFunctionExpression(e) ||
      ts.isArrowFunction(e)
    )
      return true;
    if (ts.isObjectLiteralExpression(e))
      return e.properties.every(
        (p) =>
          ts.isPropertyAssignment(p) &&
          (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || numeric(p.name)) &&
          safe(p.initializer, locals, owner),
      );
    if (ts.isArrayLiteralExpression(e))
      return e.elements.every((item) => safe(item, locals, owner));
    if (assignment(e)) {
      const target = e.left;
      const local =
        ts.isIdentifier(target) && locals.has(target.text) && locals.get(target.text) !== owner;
      const exported = property(target, 'exports') && identifier(target.expression, 'module');
      if (property(target, 'b') && ownerReference(target.expression, locals, owner)) {
        if (owner.slots.has('b') || !urlBase(e.right, target, locals, owner)) return false;
        owner.slots.set('b', 'native-url');
        return true;
      }
      if (!safe(e.right, locals, owner)) return false;
      const kind = valueKind(e.right, locals);
      if (local) {
        locals.get(target.text).kind = kind;
        return true;
      }
      if (exported) return ownerReference(e.right, locals, owner);
      return runtimeWrite(target, locals, owner, kind);
    }
    if (intrinsic(e, locals) || prototypeAlias(e, locals)) return true;
    if (ts.isVoidExpression(e)) return numeric(e.expression) && e.expression.text === '0';
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken)
      return safe(e.operand, locals, owner);
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.CommaToken)
      return safe(e.left, locals, owner) && safe(e.right, locals, owner);
    if (ts.isCallExpression(e) && e.arguments.length === 0) {
      const fn = unparen(e.expression);
      return (
        (ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) &&
        fn.parameters.length === 0 &&
        ts.isBlock(fn.body) &&
        body(fn.body.statements, locals, owner)
      );
    }
    return false;
  };
  const body = (list, parent = new Map(), inheritedOwner) => {
    const locals = new Map(parent);
    const declared = new Set();
    for (const n of list) {
      const names = ts.isFunctionDeclaration(n)
        ? [n.name]
        : ts.isVariableStatement(n)
          ? [...n.declarationList.declarations].map((d) => d.name)
          : [];
      for (const name of names) {
        if (!name || !ts.isIdentifier(name) || reserved.has(name.text) || declared.has(name.text))
          return false;
        declared.add(name.text);
        locals.set(name.text, {
          name: name.text,
          declaration: name,
          kind: ts.isFunctionDeclaration(n) ? 'function' : 'uninitialized',
          slots: new Map(),
        });
      }
    }
    const exported = [...list]
      .filter(ts.isExpressionStatement)
      .flatMap((n) => comma(n.expression))
      .filter(
        (e) =>
          assignment(e) && property(e.left, 'exports') && identifier(e.left.expression, 'module'),
      );
    if (exported.length > 1 || exported.some((e) => !ts.isIdentifier(e.right))) return false;
    const owner = exported.length ? locals.get(exported[0].right.text) : inheritedOwner;
    if (exported.length && (!owner || (inheritedOwner && owner !== inheritedOwner))) return false;
    for (const node of exported) exports.set(node, owner);
    return [...list].every((n) => {
      if (ts.isFunctionDeclaration(n)) return true;
      if (ts.isVariableStatement(n))
        return [...n.declarationList.declarations].every(
          (d) => {
            if (!ts.isIdentifier(d.name)) return false;
            if (!d.initializer) return true;
            if (!safe(d.initializer, locals, owner)) return false;
            locals.get(d.name.text).kind = valueKind(d.initializer, locals);
            return true;
          },
        );
      if (ts.isExpressionStatement(n)) return safe(n.expression, locals, owner);
      return false;
    });
  };
  if (!body(ast.statements) || exports.size !== 1 || urlCalls.size > 1) unsupported();
  const runtime = [...exports.values()][0];
  for (const n of visit(ast, ts.isIdentifier)) {
    if (
      n.text === runtime.name &&
      n !== runtime.declaration &&
      (ts.isVariableDeclaration(n.parent) || ts.isParameter(n.parent) ||
        ts.isFunctionDeclaration(n.parent) || ts.isFunctionExpression(n.parent)) &&
      n.parent.name === n
    )
      unsupported();
    if (identifier(n, '__dirname') && !directoryReferences.has(n)) unsupported();
    if (!identifier(n, 'require')) continue;
    if (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) continue;
    const call = n.parent;
    if (!ts.isCallExpression(call) || call.expression !== n) unsupported();
    if (urlCalls.has(call)) continue;
    const argument = call.arguments[0];
    if (
      call.arguments.length !== 1 ||
      !ts.isBinaryExpression(argument) ||
      argument.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
      !ts.isStringLiteral(argument.left) ||
      argument.left.text !== './chunks/' ||
      !ts.isCallExpression(argument.right) ||
      !property(argument.right.expression, 'u') ||
      !identifier(argument.right.expression.expression, runtime.name) ||
      argument.right.arguments.length !== 1 ||
      (!ts.isIdentifier(argument.right.arguments[0]) && !numeric(argument.right.arguments[0]))
    )
      unsupported();
  }
  return { ast, urlBase: urlCalls.size === 1 };
}

function functions(factory) {
  const found = new Map();
  for (const n of factory.body.statements) {
    if (ts.isFunctionDeclaration(n) && n.name) found.set(n.name.text, n);
    if (ts.isVariableStatement(n)) {
      for (const d of n.declarationList.declarations) {
        if (
          ts.isIdentifier(d.name) &&
          d.initializer &&
          (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))
        )
          found.set(d.name.text, d.initializer);
      }
    }
  }
  return found;
}

export function resolveBinding(build) {
  const runtimeFiles = build.files.filter((f) => /(?:^|\/)webpack-runtime\.js$/.test(f.relative));
  if (runtimeFiles.length !== 1) unsupported();
  runtimeShape(runtimeFiles[0]);
  const tables = [];
  for (const file of build.files) {
    if (file === runtimeFiles[0]) continue;
    // Not every page need be evaluated. Only a needed table must be admissible.
    const ast = parse(file);
    const objects = visit(
      ast,
      (n) => assignment(n) && property(n.left, 'modules') && ts.isObjectLiteralExpression(n.right),
    );
    for (const object of objects) {
      for (const entry of moduleProperties(object.right)) tables.push({ ...entry, file });
    }
  }
  const guards = tables.filter(
    ({ node }) =>
      ['recipe_create_ci_phase', 'recipe_create_ci_capture'].every((s) =>
        strings(node).includes(s),
      ) &&
      (strings(node).includes('__heirloomCreateCiV2') ||
        visit(node, (n) => property(n, '__heirloomCreateCiV2')).length > 0),
  );
  if (guards.length !== 1) unsupported();
  const guard = guards[0];
  if (
    guard.node.parameters.length !== 3 ||
    !guard.node.parameters.every((p) => ts.isIdentifier(p.name))
  )
    unsupported();
  const fns = functions(guard.node);
  const mappings = visit(
    guard.node,
    (n) =>
      ts.isCallExpression(n) &&
      property(n.expression, 'd') &&
      identifier(n.expression.expression, guard.node.parameters[2].name.text),
  );
  if (
    mappings.length !== 1 ||
    mappings[0].arguments.length !== 2 ||
    !ts.isObjectLiteralExpression(mappings[0].arguments[1])
  )
    unsupported();
  const exports = mappings[0].arguments[1].properties.map((p) => {
    if (
      !ts.isPropertyAssignment(p) ||
      !ts.isIdentifier(p.name) ||
      !ts.isArrowFunction(p.initializer) ||
      p.initializer.parameters.length ||
      !ts.isIdentifier(p.initializer.body)
    )
      unsupported();
    return {
      exported: p.name.text,
      local: p.initializer.body.text,
      fn: fns.get(p.initializer.body.text),
    };
  });
  const observers = exports.filter(
    ({ fn }) =>
      fn?.parameters.length === 2 &&
      ts.isIdentifier(fn.parameters[1].name) &&
      visit(
        fn.body,
        (n) => ts.isCallExpression(n) && identifier(n.expression, fn.parameters[1].name.text),
      ).length > 0,
  );
  if (observers.length !== 1) unsupported();
  const observer = observers[0];
  const reached = new Set();
  function follow(fn) {
    if (reached.has(fn)) return;
    reached.add(fn);
    for (const call of visit(fn.body, ts.isCallExpression)) {
      if (ts.isIdentifier(call.expression) && fns.has(call.expression.text))
        follow(fns.get(call.expression.text));
    }
  }
  follow(observer.fn);
  const lookups = [...reached].filter(
    (fn) =>
      visit(
        fn.body,
        (n) =>
          ts.isCallExpression(n) &&
          property(n.expression, 'getOwnPropertyDescriptor') &&
          identifier(n.expression.expression, 'Object') &&
          n.arguments.length === 2 &&
          property(n.arguments[0], 'env') &&
          identifier(n.arguments[0].expression, 'process'),
      ).length === 1,
  );
  if (lookups.length !== 1) unsupported();
  const lookupName = [...fns].find(([, fn]) => fn === lookups[0])?.[0];
  const spans = [];
  for (const name of publicNames) {
    const matches = [...reached].flatMap((fn) =>
      visit(
        fn.body,
        (n) =>
          ts.isCallExpression(n) &&
          identifier(n.expression, lookupName) &&
          n.arguments.length === 1 &&
          ts.isStringLiteral(n.arguments[0]) &&
          n.arguments[0].text === name,
      ),
    );
    if (matches.length !== 1) unsupported();
    spans.push({ start: matches[0].getStart(), end: matches[0].end, name });
  }
  const chosen = new Map();
  const closure = new Map();
  function include(id) {
    if (closure.has(id)) return;
    const candidates = tables.filter((t) => t.id === id);
    if (!candidates.length) unsupported();
    const signature = (candidate) =>
      candidate.file.bytes.subarray(
        Buffer.byteLength(
          candidate.file.bytes.toString('utf8').slice(0, candidate.node.getStart()),
          'utf8',
        ),
        Buffer.byteLength(
          candidate.file.bytes.toString('utf8').slice(0, candidate.node.end),
          'utf8',
        ),
      );
    if (candidates.some((t) => !signature(t).equals(signature(candidates[0])))) unsupported();
    const entry = candidates.find((t) => !t.file.relative.startsWith('app/')) ?? candidates[0];
    const wrapper = registration(entry.file);
    chosen.set(entry.file.path, wrapper);
    closure.set(id, entry);
    const parameters = entry.node.parameters;
    const requireName = parameters[2]?.name;
    for (const call of visit(entry.node.body, ts.isCallExpression)) {
      if (
        requireName &&
        ts.isIdentifier(requireName) &&
        identifier(call.expression, requireName.text)
      ) {
        if (call.arguments.length !== 1 || !numeric(call.arguments[0])) unsupported();
        include(call.arguments[0].text);
      }
      if (identifier(call.expression, 'require')) {
        if (
          call.arguments.length !== 1 ||
          !ts.isStringLiteral(call.arguments[0]) ||
          !natives.has(call.arguments[0].text)
        )
          unsupported();
        const statements = [...entry.node.body.statements].filter(
          (n) => !ts.isExpressionStatement(n) || !ts.isStringLiteral(n.expression),
        );
        if (
          statements.length !== 1 ||
          !ts.isExpressionStatement(statements[0]) ||
          !assignment(statements[0].expression) ||
          statements[0].expression.right !== call ||
          !property(statements[0].expression.left, 'exports') ||
          !parameters[0] ||
          !ts.isIdentifier(parameters[0].name) ||
          !identifier(statements[0].expression.left.expression, parameters[0].name.text)
        )
          unsupported();
      }
    }
  }
  include(guard.id);
  if (!chosen.size || !closure.size) unsupported();
  return {
    runtime: runtimeFiles[0],
    guard,
    observer: observer.exported,
    async: !!observer.fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword),
    spans,
    wrappers: [...chosen.values()],
    closure: [...closure.keys()],
  };
}

export function foldedBytes(binding) {
  const text = binding.guard.file.bytes.toString('utf8');
  let mutant = text;
  for (const span of [...binding.spans].sort((a, b) => b.start - a.start)) {
    const literal = span.name === publicNames[0] ? '"1"' : '"http://localhost:3000"';
    if (span.start >= span.end || text.slice(span.start, span.end) === literal) unsupported();
    mutant = mutant.slice(0, span.start) + literal + mutant.slice(span.end);
  }
  const result = Buffer.from(mutant, 'utf8');
  if (result.equals(binding.guard.file.bytes)) unsupported();
  return result;
}

export function instantiate(build, binding, mutant, root = repository) {
  const files = new Map(build.files.map((file) => [file.path, file]));
  const runtimePath = resolve(binding.runtime.path);
  const inside = relative(join(root, '.next'), runtimePath);
  if (
    !inside ||
    isAbsolute(inside) ||
    inside === '..' ||
    inside.startsWith(`..${sep}`) ||
    files.get(runtimePath) !== binding.runtime ||
    !readBounded(root, runtimePath, limits.member).equals(binding.runtime.bytes)
  )
    unsupported();
  const profile = runtimeShape(binding.runtime);
  const url = Object.freeze({ pathToFileURL: nativeRequire('node:url').pathToFileURL });
  const cache = new Map();
  let runtime;
  let registrations = 0;
  let boundaries = 0;
  const denied = Object.freeze(new Error('recipe-create-probe:startup-denied'));
  const context = createContext(
    {
      process: Object.freeze({ pid: process.pid, env: process.env }),
      Buffer,
    },
    { codeGeneration: { strings: false, wasm: false } },
  );
  function evaluate(file, entry = false) {
    if (cache.has(file.path)) return cache.get(file.path).exports;
    const loadedModule = { exports: {} };
    cache.set(file.path, loadedModule);
    const originalRuntime = file.path === runtimePath;
    const require = (request) => {
      if (request === 'url' || request === 'node:url') {
        if (!originalRuntime || !profile.urlBase || request !== 'url') unsupported();
        return url;
      }
      if (originalRuntime && natives.has(request)) unsupported();
      if (natives.has(request)) return nativeRequire(request);
      const path = resolve(dirname(file.path), request);
      if (entry && path === binding.runtime.path) {
        const capability = {
          C(table) {
            if (this !== capability) unsupported();
            registrations++;
            return Reflect.apply(runtime.C, runtime, [table]);
          },
          X() {
            if (this !== capability) unsupported();
            boundaries++;
            throw denied;
          },
        };
        return Object.freeze(capability);
      }
      const dependency = files.get(path);
      if (!dependency || entry) unsupported();
      registration(dependency);
      return evaluate(dependency);
    };
    const source = mutant && file.path === binding.guard.file.path ? mutant : file.bytes;
    const parameters = originalRuntime
      ? 'module,exports,require,__dirname'
      : 'module,exports,require';
    const script = new Script(`(function(${parameters}){\n${source.toString('utf8')}\n})`, {
      filename: file.path,
    });
    const fn = script.runInContext(context, { timeout: 5000 });
    // The function is original whole-bundle text, not an extracted factory/guard.
    if (originalRuntime) fn(loadedModule, loadedModule.exports, require, dirname(runtimePath));
    else fn(loadedModule, loadedModule.exports, require);
    return loadedModule.exports;
  }
  runtime = evaluate(binding.runtime);
  if (
    typeof runtime !== 'function' ||
    typeof runtime.C !== 'function' ||
    typeof runtime.X !== 'function'
  )
    unsupported();
  for (const wrapper of binding.wrappers) {
    if (wrapper.runtime) {
      const before = registrations;
      const prior = boundaries;
      try {
        evaluate(wrapper.file, true);
        unsupported();
      } catch (error) {
        if (error !== denied || registrations !== before + 1 || boundaries !== prior + 1)
          unsupported();
      }
    } else {
      const table = evaluate(wrapper.file);
      if (
        !table.modules ||
        !wrapper.modules.every(({ id }) => typeof table.modules[id] === 'function')
      )
        unsupported();
      runtime.C(table);
      registrations++;
    }
  }
  if (
    registrations !== binding.wrappers.length ||
    !binding.closure.every((id) => typeof runtime.m?.[id] === 'function')
  )
    unsupported();
  const observer = runtime(Number(binding.guard.id))[binding.observer];
  if (typeof observer !== 'function') unsupported();
  return { observer, registrations };
}

async function operationProof(observer, asyncBaseline) {
  const value = Object.freeze({ ok: true });
  const promise = Promise.resolve(value);
  let calls = 0;
  const result = observer({ title: 'E2E target bounds 1234567890123' }, () => {
    calls++;
    return promise;
  });
  // An existing async wrapper adopts rather than returns an operation Promise.
  if ((result === promise) !== !asyncBaseline || (await result) !== value || calls !== 1)
    fail('compiled_integrity');
  const original = Object.freeze(new Error('synthetic-operation-error'));
  let thrown;
  let throwCalls = 0;
  try {
    await observer(undefined, () => {
      throwCalls++;
      throw original;
    });
  } catch (error) {
    thrown = error;
  }
  if (thrown !== original || throwCalls !== 1) fail('compiled_integrity');
  await Promise.resolve();
  return true;
}

async function child(name, root) {
  if (!cases.includes(name)) fail('schema');
  const build = scanBuild(root);
  if (!sameApplicability(metadataRead(root, 'applicability.json'), applicability(root, build)))
    fail('artifact_mismatch');
  const binding = resolveBinding(build);
  const mutant = readBounded(root, join(runDirectory(root), 'fold-mutant.js'), limits.member);
  if (!mutant.equals(foldedBytes(binding))) fail('compiled_integrity');
  const intact = instantiate(build, binding, undefined, root);
  await operationProof(intact.observer, binding.async);
  const folded = instantiate(build, binding, mutant, root);
  await operationProof(folded.observer, binding.async);
  const result = line({
    v: 1,
    case: name,
    bound: true,
    operation: true,
    asyncBaseline: binding.async,
    registrations: intact.registrations,
    mutantRegistrations: folded.registrations,
  });
  if (result.length > limits.line || writeSync(1, result) !== result.length)
    fail('compiled_integrity');
}

export function childEnvironment(name) {
  const env = {
    CI: 'true',
    GITHUB_ACTIONS: 'true',
    GITHUB_JOB: 'e2e',
    E2E_DISPOSABLE_DATABASE: '1',
    E2E_IDENTITY_SELECTOR: '1',
    NEXT_PUBLIC_DEV_AUTH_BYPASS: '1',
    NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
    SKIP_ENV_VALIDATION: '1',
    RECIPE_CREATE_CI_DIAGNOSTICS: '1',
  };
  if (name === 'missing_bypass') delete env.NEXT_PUBLIC_DEV_AUTH_BYPASS;
  if (name === 'changed_bypass') env.NEXT_PUBLIC_DEV_AUTH_BYPASS = '0';
  if (name === 'missing_url') delete env.NEXT_PUBLIC_APP_URL;
  if (name === 'changed_url') env.NEXT_PUBLIC_APP_URL = 'http://localhost:3001';
  return env;
}

function records(bytes) {
  if (!bytes.length || bytes.at(-1) !== 10 || bytes.length > 64 * 1024) fail('compiled_integrity');
  return bytes
    .toString('utf8')
    .slice(0, -1)
    .split('\n')
    .map((text) => {
      if (Buffer.byteLength(`${text}\n`, 'utf8') > limits.line) fail('compiled_integrity');
      let value;
      try {
        value = JSON.parse(text);
      } catch {
        fail('compiled_integrity');
      }
      const record = decode(value);
      if (!record) fail('compiled_integrity');
      return record;
    });
}
function active(records) {
  return (
    records.length === 5 &&
    records[0].event === 'recipe_create_ci_capture' &&
    records[0].state === 'enabled' &&
    records[1].phase === 'action_entered' &&
    records[1].fixture_nonce === 1234567890123 &&
    records[2].phase === 'action_settled' &&
    records[2].outcome === 'ok' &&
    records[3].phase === 'action_entered' &&
    records[3].attribution === 'unlinked' &&
    records[4].phase === 'action_settled' &&
    records[4].outcome === 'threw'
  );
}
function declarationAssertion(name, observed) {
  if (
    name === 'valid'
      ? !active(observed)
      : observed.length !== 1 ||
        observed[0].event !== 'recipe_create_ci_capture' ||
        observed[0].state !== 'activation_rejected' ||
        observed[0].reason !== 'venue_mismatch'
  ) {
    throw new Error('compiled-runtime-declaration-refused');
  }
}
export function verifyChild(name, result) {
  if (
    result.error ||
    result.signal !== null ||
    result.status !== 0 ||
    !Buffer.isBuffer(result.stdout) ||
    !Buffer.isBuffer(result.stderr) ||
    result.stdout.length > limits.line ||
    result.stderr.length > 64 * 1024 ||
    result.stdout.at(-1) !== 10
  )
    fail('compiled_integrity');
  let control;
  try {
    control = JSON.parse(result.stdout.toString('utf8'));
  } catch {
    fail('compiled_integrity');
  }
  if (
    Object.keys(control).sort().join(',') !==
      'asyncBaseline,bound,case,mutantRegistrations,operation,registrations,v' ||
    control.case !== name ||
    control.v !== 1 ||
    control.bound !== true ||
    control.operation !== true ||
    typeof control.asyncBaseline !== 'boolean' ||
    !Number.isSafeInteger(control.registrations) ||
    control.registrations < 1 ||
    control.registrations !== control.mutantRegistrations
  )
    fail('compiled_integrity');
  const all = records(result.stderr);
  const originalCount = name === 'valid' ? 5 : 1;
  const original = all.slice(0, originalCount);
  const mutant = all.slice(originalCount);
  declarationAssertion(name, original);
  if (!active(mutant)) fail('compiled_integrity');
  let counterfactual = false;
  try {
    declarationAssertion(name, mutant);
  } catch (error) {
    if (error.message !== 'compiled-runtime-declaration-refused') throw error;
    counterfactual = true;
  }
  if (counterfactual !== (name !== 'valid')) fail('compiled_integrity');
  // Loader, dependency, operation and valid-runtime controls precede this red.
  return {
    case: name,
    assertion: name === 'valid' ? 'positive' : 'compiled-runtime-declaration-refused',
    originalAccepted: true,
    foldedCounterfactualRejected: counterfactual,
    registrations: control.registrations,
    asyncBaseline: control.asyncBaseline,
  };
}

export function probe(root = repository) {
  const state = metadataRead(root, 'applicability.json');
  const build = scanBuild(root);
  const actual = applicability(root, build);
  if (!sameApplicability(state, actual)) fail('artifact_mismatch');
  if (!state.present) {
    console.log('feature_absent compiled_not_applicable');
    return;
  }
  if (
    process.env.NEXT_PUBLIC_DEV_AUTH_BYPASS !== '1' ||
    process.env.NEXT_PUBLIC_APP_URL !== 'http://localhost:3000' ||
    process.env.RECIPE_CREATE_CI_DIAGNOSTICS !== undefined
  )
    fail('compiled_integrity');
  const binding = resolveBinding(build);
  const mutant = foldedBytes(binding);
  writeOwned(root, join(runDirectory(root), 'fold-mutant.js'), mutant, limits.member);
  const controls = [];
  for (const name of cases) {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url), '--child', name, root],
      {
        cwd: root,
        env: childEnvironment(name),
        timeout: 30_000,
        maxBuffer: 64 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    controls.push(verifyChild(name, result));
  }
  if (controls.length !== 5 || controls.filter((r) => r.foldedCounterfactualRejected).length !== 4)
    fail('compiled_integrity');
  metadataWrite(root, 'compiled.json', {
    state: 'proved',
    artifact: actual.artifact,
    cases: controls.map((r) => r.case),
    controls,
    runtime: binding.runtime.hash,
    factory: binding.guard.file.hash,
    mutant: digest(mutant),
    modules: binding.closure.length,
    tooling: {
      node: process.versions.node,
      typescript: nativeRequire('typescript/package.json').version,
      tsx: nativeRequire('tsx/package.json').version,
      next: nativeRequire('next/package.json').version,
      playwright: createRequire(nativeRequire.resolve('@playwright/test/package.json'))(
        'playwright/package.json',
      ).version,
    },
  });
  console.log('compiled-original:5 compiled-fold-counterfactual:4-refused positive-controls:5');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, name, root] = process.argv.slice(2);
  if (mode === '--child') {
    child(name, resolve(root)).catch((error) => {
      const bytes = Buffer.from(
        error instanceof EvidenceFault ? `${error.message}\n` : 'recipe-create-probe:unsupported\n',
        'utf8',
      );
      writeSync(2, bytes);
      process.exitCode = 1;
    });
  } else {
    try {
      if (name || root) fail('schema');
      probe(mode ? resolve(mode) : repository);
    } catch (error) {
      console.error(
        error instanceof EvidenceFault
          ? error.message
          : error.message === 'compiled-runtime-declaration-refused'
            ? error.message
            : 'recipe-create-probe:unsupported',
      );
      process.exitCode = 1;
    }
  }
}
