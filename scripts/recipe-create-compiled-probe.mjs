/**
 * Executes only original registration wrappers and the resolved dependency closure.
 * This is a bounded semantic capability context, NOT a hardened node:vm sandbox.
 * Unknown shapes/capabilities refuse; a source model never substitutes for a bundle.
 */
import { spawnSync } from 'node:child_process';
import { writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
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
  metadataBytes,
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
const stages = new Set([
  'input',
  'artifact-binding',
  'runtime-admission',
  'table-discovery',
  'table-owner',
  'native-identity',
  'guard-binding',
  'lookup-binding',
  'dependency-signature',
  'dependency-closure',
  'dependency-binding',
  'dependency-lookup',
  'dependency-arity',
  'dependency-id',
  'dependency-native',
  'binding-witness',
  'witness-population',
  'witness-owner',
  'witness-captured',
  'witness-shadowed',
  'registration',
  'runtime-bootstrap',
  'table-registration',
  'observer-export',
  'fold',
  'operation',
  'child-execution',
  'verification',
  'metadata',
]);
const faultStages = new WeakMap();
const childReasons = new Set(['shape_refused', 'evidence_refused', 'unexpected_error']);
const requireProvenance = new WeakMap();
const ownerRoles = new WeakMap();
const executableProfiles = new WeakMap();
const startupProvenance = new WeakMap();
const bindingCheckers = new WeakMap();
const helperProfiles = new WeakMap();

export function atStage(stage, operation) {
  if (!stages.has(stage)) fail('schema');
  try {
    return operation();
  } catch (error) {
    if (error && typeof error === 'object' && !faultStages.has(error)) {
      faultStages.set(error, {
        stage,
        reason:
          error instanceof EvidenceFault
            ? error.code === 'unsupported'
              ? 'shape_refused'
              : 'evidence_refused'
            : 'unexpected_error',
      });
    }
    throw error;
  }
}

function valueIdentifier(node) {
  const parent = node.parent;
  return (
    !inertPropertyName(node) &&
    !(
      (ts.isLabeledStatement(parent) ||
        ts.isBreakStatement(parent) ||
        ts.isContinueStatement(parent)) &&
      parent.label === node
    )
  );
}

export function refusalRecord(error) {
  const detail = error && typeof error === 'object' ? faultStages.get(error) : undefined;
  return {
    v: 1,
    event: 'recipe_create_probe_refusal',
    stage: detail?.stage ?? 'input',
    reason:
      detail?.reason ?? (error instanceof EvidenceFault ? 'evidence_refused' : 'unexpected_error'),
  };
}

function reportFailure(error) {
  const bytes = line(refusalRecord(error));
  let written;
  try {
    written = bytes.length <= limits.line && writeSync(2, bytes) === bytes.length;
  } catch {
    written = false;
  }
  if (!written) console.error('recipe-create-probe:diagnostic-write-failed');
  console.error(
    error instanceof EvidenceFault
      ? error.message
      : error instanceof Error && error.message === 'compiled-runtime-declaration-refused'
        ? 'compiled-runtime-declaration-refused'
        : 'recipe-create-probe:unsupported',
  );
}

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
function statements(ast, dataOnly = false) {
  let list = [...ast.statements];
  if (dataOnly) {
    while (
      list.length &&
      ts.isExpressionStatement(list[0]) &&
      ts.isStringLiteral(list[0].expression) &&
      list[0].expression.text === 'use strict'
    )
      list.shift();
  }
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
        return {
          name: declaration.name.text,
          expression: unparen(declaration.initializer),
          binding: declaration,
        };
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
  const seen = new Set();
  return [...table.properties].map((entry) => {
    if (
      !ts.isPropertyAssignment(entry) ||
      !numeric(entry.name) ||
      (!ts.isArrowFunction(entry.initializer) && !ts.isFunctionExpression(entry.initializer)) ||
      !ts.isBlock(entry.initializer.body)
    )
      unsupported();
    if (seen.has(entry.name.text)) unsupported();
    seen.add(entry.name.text);
    return { id: entry.name.text, node: entry.initializer };
  });
}

function registrationShape(file, ast, operations, dataOnly = false) {
  const tableNames = new Set(['exports']);
  const calls = new Set();
  const callbacks = new Set();
  const declarations = new Set();
  const bindings = new Set();
  const expressions = new Set();
  let modules;
  let metadataOwner;
  let tableName;
  let runtime;
  let runtimeName;
  let c = 0;
  let x = 0;
  let exported = 0;
  let startupResult;
  let directStartup;
  const seen = new Set();
  for (const operation of operations) {
    if (operation.declaration) unsupported();
    if (dataOnly && operation.name) {
      if (declarations.has(operation.name)) unsupported();
      declarations.add(operation.name);
    }
    const e = operation.expression;
    expressions.add(e);
    if (operation.binding) bindings.add(operation.binding);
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
      if (dataOnly) {
        if (metadataOwner && metadataOwner !== e.left.expression.text) unsupported();
        metadataOwner = e.left.expression.text;
      }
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
        tableName = e.left.expression.text;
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
      /^(?:\.\.\/|\.\/)*webpack-runtime\.js$/.test(e.arguments[0].text) &&
      (!dataOnly || /^(?:\.\.\/|\.\/)+webpack-runtime\.js$/.test(e.arguments[0].text))
    ) {
      runtime = e.arguments[0].text;
      runtimeName = operation.name;
      calls.add(e);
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
      (!dataOnly || identifier(e.arguments[0], tableName)) &&
      c === 0 &&
      x === 0
    ) {
      c++;
      calls.add(e);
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
      calls.add(e);
      callbacks.add(e.arguments[2]);
      continue;
    }
    if (
      dataOnly &&
      runtime &&
      c === 1 &&
      x === 0 &&
      operation === operations.at(-2) &&
      operation.name &&
      ts.isCallExpression(e) &&
      !e.questionDotToken &&
      identifier(e.expression, runtimeName) &&
      e.arguments.length === 1 &&
      assignment(e.arguments[0]) &&
      property(e.arguments[0].left, 's') &&
      !e.arguments[0].left.questionDotToken &&
      identifier(e.arguments[0].left.expression, runtimeName) &&
      numeric(e.arguments[0].right)
    ) {
      x++;
      startupResult = operation.name;
      calls.add(e);
      directStartup = e.arguments[0].right.text;
      continue;
    }
    if (
      x === 1 &&
      !operation.name &&
      assignment(e) &&
      property(e.left, 'exports') &&
      identifier(e.left.expression, 'module') &&
      identifier(e.right, startupResult)
    ) {
      if (dataOnly && (exported || operation !== operations.at(-1))) unsupported();
      exported++;
      continue;
    }
    unsupported();
  }
  if (!modules || !seen.has('id') || !seen.has('ids') || !seen.has('modules')) unsupported();
  if (runtime ? c !== 1 || x !== 1 : c !== 0 || x !== 0) unsupported();
  if (dataOnly && runtime && exported !== 1) unsupported();
  if (
    dataOnly &&
    [...calls].some((call) => call.questionDotToken || call.expression.questionDotToken)
  )
    unsupported();
  return { file, ast, modules, runtime, calls, callbacks, bindings, expressions, directStartup };
}

/** Executable registration capability never admits the data-only startup role. */
export function registration(file) {
  const ast = parse(file);
  const { modules, runtime } = registrationShape(file, ast, statements(ast));
  return { file, ast, modules, runtime };
}

function literalIife(call) {
  if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length) return false;
  const fn = unparen(call.expression);
  return (
    (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
    !fn.modifiers?.length &&
    !fn.asteriskToken &&
    !fn.parameters.length &&
    ts.isBlock(fn.body)
  );
}

function ownerRole(ast) {
  if (ownerRoles.has(ast)) return ownerRoles.get(ast);
  const operations = statements(ast, true);
  const retained = [];
  let beforeTable = true;
  for (const operation of operations) {
    // Setup remains in the original AST for the separate closed effect check.
    if (
      beforeTable &&
      !operation.name &&
      !operation.declaration &&
      ts.isCallExpression(operation.expression)
    )
      continue;
    if (
      operation.expression &&
      assignment(operation.expression) &&
      property(operation.expression.left, 'modules')
    )
      beforeTable = false;
    retained.push(operation);
  }
  const role = registrationShape(undefined, ast, retained, true);
  ownerRoles.set(ast, role);
  return role;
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
        return [...n.declarationList.declarations].every((d) => {
          if (!ts.isIdentifier(d.name)) return false;
          if (!d.initializer) return true;
          if (!safe(d.initializer, locals, owner)) return false;
          locals.get(d.name.text).kind = valueKind(d.initializer, locals);
          return true;
        });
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
      (ts.isVariableDeclaration(n.parent) ||
        ts.isParameter(n.parent) ||
        ts.isFunctionDeclaration(n.parent) ||
        ts.isFunctionExpression(n.parent)) &&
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

function inertPropertyName(reference) {
  const parent = reference.parent;
  return (
    ((ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent)) &&
      parent.name === reference) ||
    ((ts.isBindingElement(parent) || ts.isImportSpecifier(parent)) &&
      parent.propertyName === reference)
  );
}

function requireReference(reference) {
  const parent = reference.parent;
  return (
    (ts.isCallExpression(parent) &&
      parent.expression === reference &&
      !parent.questionDotToken &&
      parent.arguments.length === 1 &&
      ts.isStringLiteral(parent.arguments[0])) ||
    inertPropertyName(reference)
  );
}

function argumentAlias(reference) {
  if (inertPropertyName(reference)) return false;
  for (let parent = reference.parent; parent; parent = parent.parent) {
    if (ts.isFunctionLike(parent) && !ts.isArrowFunction(parent)) return false;
  }
  return true;
}

function dynamicScope(n) {
  return (
    ts.isWithStatement(n) || (ts.isCallExpression(n) && identifier(unparen(n.expression), 'eval'))
  );
}

function startupReadOnly(source, role) {
  if (startupProvenance.has(source)) return startupProvenance.get(source);
  // Startup may reach any sibling: captured-require checks never prune its bodies.
  const nodes = visit(source, () => true);
  const references = nodes.filter((node) => identifier(node, 'require'));
  const reflection = new Set(['caller', 'callee', 'arguments']);
  const safe =
    role.modules.some(({ id }) => id === role.directStartup) &&
    references.length > 0 &&
    references.every(requireReference) &&
    !nodes.some(dynamicScope) &&
    !nodes.some((node) => identifier(node, 'arguments') && argumentAlias(node)) &&
    !nodes.some(
      (node) =>
        (ts.isPropertyAccessExpression(node) && reflection.has(node.name.text)) ||
        (ts.isElementAccessExpression(node) &&
          ts.isStringLiteralLike(node.argumentExpression) &&
          reflection.has(node.argumentExpression.text)),
    );
  startupProvenance.set(source, safe);
  return safe;
}

function dormantFactory(node) {
  const entry = node.parent;
  const table = entry?.parent;
  const owner = table?.parent;
  return (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isPropertyAssignment(entry) &&
    entry.initializer === node &&
    numeric(entry.name) &&
    ts.isObjectLiteralExpression(table) &&
    assignment(owner) &&
    owner.right === table &&
    property(owner.left, 'modules') &&
    ts.isIdentifier(owner.left.expression)
  );
}

function originalRequire(node) {
  const source = node.getSourceFile();
  if (!source || !ts.isSourceFile(source)) return false;
  if (requireProvenance.has(node)) return requireProvenance.get(node);
  const ancestors = new Set();
  for (let parent = node; parent; parent = parent.parent) ancestors.add(parent);
  const role = dormantFactory(node) ? ownerRole(source) : undefined;
  const definitions = new Set(role?.modules.map((entry) => entry.node));
  const scope = [];
  function collect(current) {
    if (ts.isFunctionLike(current) && !ancestors.has(current)) {
      if (definitions.has(current) || role?.callbacks.has(current)) return;
    }
    scope.push(current);
    ts.forEachChild(current, collect);
  }
  collect(source);
  // Only original table definitions and denied-startup callbacks have a dormant role.
  const dynamicScopes = scope.filter(dynamicScope);
  const argumentAliases = scope.filter((n) => identifier(n, 'arguments')).some(argumentAlias);
  const startupSafe = !role?.directStartup || startupReadOnly(source, role);
  const nativeCall = node.body.statements.at(-1)?.expression?.right;
  const nativeAssignment = node.body.statements.at(-1)?.expression;
  const unprovenCalls = scope.some(
    (current) =>
      ts.isNewExpression(current) ||
      ts.isTaggedTemplateExpression(current) ||
      (ts.isCallExpression(current) &&
        current !== nativeCall &&
        !role?.calls.has(current) &&
        !literalIife(current)),
  );
  const unprovenEffects =
    role &&
    scope.some((current) => {
      if (ts.isVariableDeclaration(current)) return !role.bindings.has(current);
      if (ts.isExpressionStatement(current)) {
        if (ts.isStringLiteral(current.expression) && current.expression.text === 'use strict')
          return false;
        return comma(current.expression).some(
          (expression) =>
            !role.expressions.has(expression) &&
            expression !== nativeAssignment &&
            !literalIife(expression),
        );
      }
      return (
        ts.isStatement(current) &&
        !ts.isBlock(current) &&
        !ts.isVariableStatement(current) &&
        !ts.isEmptyStatement(current)
      );
    });
  const safe =
    dynamicScopes.length === 0 &&
    !argumentAliases &&
    !unprovenCalls &&
    !unprovenEffects &&
    startupSafe &&
    scope.filter((n) => identifier(n, 'require')).every(requireReference);
  requireProvenance.set(node, safe);
  return safe;
}

function nativeProviderCandidate(node) {
  return (
    strings(node).some((value) => natives.has(value)) &&
    visit(node.body, (n) => identifier(n, 'require') && !inertPropertyName(n)).length > 0
  );
}

export function nativeIdentity(node) {
  if (
    (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) ||
    node.modifiers?.length ||
    node.asteriskToken ||
    node.name ||
    node.parameters.length < 1 ||
    node.parameters.length > 3 ||
    !ts.isBlock(node.body)
  )
    return;
  const names = new Set();
  for (const parameter of node.parameters) {
    if (
      !ts.isIdentifier(parameter.name) ||
      parameter.initializer ||
      parameter.dotDotDotToken ||
      parameter.questionToken ||
      parameter.modifiers?.length ||
      parameter.name.text === 'require' ||
      names.has(parameter.name.text)
    )
      return;
    names.add(parameter.name.text);
  }
  const statements = [...node.body.statements];
  while (
    statements.length &&
    ts.isExpressionStatement(statements[0]) &&
    ts.isStringLiteral(statements[0].expression) &&
    statements[0].expression.text === 'use strict'
  )
    statements.shift();
  if (statements.length !== 1 || !ts.isExpressionStatement(statements[0])) return;
  const expression = statements[0].expression;
  if (
    !assignment(expression) ||
    !property(expression.left, 'exports') ||
    expression.left.questionDotToken ||
    !identifier(expression.left.expression, node.parameters[0].name.text) ||
    !ts.isCallExpression(expression.right) ||
    expression.right.questionDotToken ||
    !identifier(expression.right.expression, 'require') ||
    expression.right.arguments.length !== 1 ||
    !ts.isStringLiteral(expression.right.arguments[0]) ||
    !natives.has(expression.right.arguments[0].text) ||
    !originalRequire(node)
  )
    return;
  return expression.right.arguments[0].text;
}

function originalRuntime(build) {
  const runtimeFiles = build.files.filter((f) => /(?:^|\/)webpack-runtime\.js$/.test(f.relative));
  if (runtimeFiles.length !== 1) unsupported();
  runtimeShape(runtimeFiles[0]);
  return runtimeFiles[0];
}

function moduleTables(build, runtime) {
  const tables = [];
  for (const file of build.files) {
    if (file === runtime) continue;
    // Not every page need be evaluated. Only a needed table must be admissible.
    const ast = parse(file);
    const objects = visit(
      ast,
      (n) => assignment(n) && property(n.left, 'modules') && ts.isObjectLiteralExpression(n.right),
    );
    if (objects.length > 1) unsupported();
    for (const object of objects) {
      for (const entry of moduleProperties(object.right)) tables.push({ ...entry, file, ast });
    }
  }
  return tables;
}

function factoryOwner(candidate, runtime) {
  const references = visit(
    candidate.ast,
    (n) =>
      ts.isCallExpression(n) &&
      identifier(n.expression, 'require') &&
      n.arguments.length === 1 &&
      ts.isStringLiteral(n.arguments[0]) &&
      /(?:^|\/)webpack-runtime\.js$/.test(n.arguments[0].text),
  );
  if (references.length === 1) {
    if (resolve(dirname(candidate.file.path), references[0].arguments[0].text) !== runtime.path)
      unsupported();
    return;
  }
  if (
    references.length !== 0 ||
    dirname(candidate.file.path) !== join(dirname(runtime.path), 'chunks') ||
    !/^\d+\.js$/.test(basename(candidate.file.path)) ||
    registration(candidate.file).runtime
  )
    unsupported();
}

function executableOriginal(candidates, runtime) {
  const eligible = [];
  for (const candidate of candidates) {
    let profile = executableProfiles.get(candidate.file);
    if (!profile) {
      try {
        profile = { state: 'executable', wrapper: registration(candidate.file) };
      } catch (error) {
        if (!(error instanceof EvidenceFault) || error.code !== 'unsupported') throw error;
        profile = { state: 'not_executable' };
      }
      executableProfiles.set(candidate.file, profile);
    }
    if (profile.state === 'executable') eligible.push(candidate);
  }
  if (!eligible.length) unsupported();
  return (
    eligible.find(
      (candidate) => dirname(candidate.file.path) === join(dirname(runtime.path), 'chunks'),
    ) ?? eligible[0]
  );
}

function bindingChecker(ast) {
  if (bindingCheckers.has(ast)) return bindingCheckers.get(ast);
  const name = ast.fileName;
  const sameFile = (file) => resolve(file) === resolve(name);
  const program = ts.createProgram(
    [name],
    {
      allowJs: true,
      noLib: true,
      noResolve: true,
      types: [],
      target: ts.ScriptTarget.Latest,
      module: ts.ModuleKind.CommonJS,
    },
    {
      getSourceFile: (file) => (sameFile(file) ? ast : undefined),
      getDefaultLibFileName: () => '',
      writeFile: unsupported,
      getCurrentDirectory: () => dirname(name),
      getDirectories: () => [],
      fileExists: sameFile,
      readFile: (file) => (sameFile(file) ? ast.text : undefined),
      getCanonicalFileName: (file) => file,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => '\n',
    },
  );
  if (program.getSourceFiles().length !== 1 || program.getSourceFile(name) !== ast) unsupported();
  const checker = program.getTypeChecker();
  bindingCheckers.set(ast, checker);
  return checker;
}

function referenceSymbol(checker, reference) {
  return ts.isShorthandPropertyAssignment(reference.parent) && reference.parent.name === reference
    ? checker.getShorthandAssignmentValueSymbol(reference.parent)
    : checker.getSymbolAtLocation(reference);
}

function runtimeHelpers(runtime) {
  if (helperProfiles.has(runtime)) return helperProfiles.get(runtime);
  const { ast } = runtimeShape(runtime);
  const checker = bindingChecker(ast);
  const exports = visit(
    ast,
    (node) =>
      assignment(node) &&
      property(node.left, 'exports') &&
      identifier(node.left.expression, 'module') &&
      ts.isIdentifier(node.right),
  );
  if (exports.length !== 1) unsupported();
  const owner = referenceSymbol(checker, exports[0].right);
  if (!owner) unsupported();
  // Only these closed roles are proved; this is not an arbitrary-helper purity test.
  const helpers = new Map();
  const definitions = visit(
    ast,
    (node) =>
      assignment(node) &&
      ts.isPropertyAccessExpression(node.left) &&
      ts.isIdentifier(node.left.expression) &&
      referenceSymbol(checker, node.left.expression) === owner &&
      !['C', 'X'].includes(node.left.name.text) &&
      (ts.isArrowFunction(node.right) || ts.isFunctionExpression(node.right)),
  );
  const ref = (node, symbol) =>
    ts.isIdentifier(unparen(node)) && referenceSymbol(checker, unparen(node)) === symbol;
  const member = (node, symbol, name) =>
    ts.isPropertyAccessExpression(unparen(node)) &&
    !unparen(node).questionDotToken &&
    unparen(node).name.text === name &&
    ref(unparen(node).expression, symbol);
  const truth = (node) =>
    node.kind === ts.SyntaxKind.TrueKeyword ||
    (ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.ExclamationToken &&
      numeric(node.operand) &&
      node.operand.text === '0');
  const intrinsic = (node, path) => {
    node = unparen(node);
    for (let index = path.length - 1; index > 0; index--) {
      if (
        !ts.isPropertyAccessExpression(node) ||
        node.questionDotToken ||
        node.name.text !== path[index]
      )
        return false;
      node = unparen(node.expression);
    }
    return identifier(node, path[0]) && !referenceSymbol(checker, node)?.declarations?.length;
  };
  const call = (node, callee, args) =>
    ts.isCallExpression(unparen(node)) &&
    !unparen(node).questionDotToken &&
    callee(unparen(node).expression) &&
    unparen(node).arguments.length === args.length &&
    args.every((test, index) => test(unparen(node).arguments[index]));
  const builtin = (node, path, args) => call(node, (n) => intrinsic(n, path), args);
  const delegated = (node, role, args) =>
    call(
      node,
      (callee) =>
        ts.isPropertyAccessExpression(callee) &&
        !callee.questionDotToken &&
        ref(callee.expression, owner) &&
        helpers.get(callee.name.text)?.role === role,
      args,
    );
  const record = (node, fields) =>
    ts.isObjectLiteralExpression(node) &&
    node.properties.length === Object.keys(fields).length &&
    node.properties.every(
      (p) =>
        ts.isPropertyAssignment(p) &&
        (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
        Object.hasOwn(fields, p.name.text) &&
        fields[p.name.text](p.initializer),
    ) &&
    new Set(node.properties.map((p) => p.name.text)).size === node.properties.length;
  const element = (node, object, key) =>
    ts.isElementAccessExpression(node) &&
    !node.questionDotToken &&
    ref(node.expression, object) &&
    ref(node.argumentExpression, key);
  const split = (node, operator) =>
    ts.isBinaryExpression(unparen(node)) && unparen(node).operatorToken.kind === operator
      ? [...split(unparen(node).left, operator), ...split(unparen(node).right, operator)]
      : [unparen(node)];
  const returned = (body) =>
    !ts.isBlock(body)
      ? unparen(body)
      : body.statements.length === 1 &&
          ts.isReturnStatement(body.statements[0]) &&
          body.statements[0].expression
        ? unparen(body.statements[0].expression)
        : undefined;
  function roleFor(fn) {
    if (
      fn.modifiers?.length ||
      fn.asteriskToken ||
      fn.name ||
      !fn.parameters.every(
        (p) =>
          ts.isIdentifier(p.name) &&
          !p.initializer &&
          !p.dotDotDotToken &&
          !p.questionToken &&
          !p.modifiers?.length,
      )
    )
      return;
    const parameters = fn.parameters.map((p) => checker.getSymbolAtLocation(p.name));
    if (
      parameters.some(
        (p, index) =>
          !p || p.declarations?.length !== 1 || p.declarations[0] !== fn.parameters[index],
      )
    )
      return;
    const [target, fields] = parameters;
    const value = returned(fn.body);
    if (
      parameters.length === 2 &&
      value &&
      builtin(
        value,
        ['Object', 'prototype', 'hasOwnProperty', 'call'],
        [(n) => ref(n, target), (n) => ref(n, fields)],
      )
    )
      return 'own-property';
    if (parameters.length === 2 && ts.isBlock(fn.body) && fn.body.statements.length === 1) {
      const loop = fn.body.statements[0];
      if (
        (ts.isForInStatement(loop) || ts.isForOfStatement(loop)) &&
        !loop.awaitModifier &&
        ts.isVariableDeclarationList(loop.initializer) &&
        loop.initializer.declarations.length === 1
      ) {
        const declaration = loop.initializer.declarations[0];
        const key =
          ts.isIdentifier(declaration.name) &&
          !declaration.initializer &&
          checker.getSymbolAtLocation(declaration.name);
        const statement =
          ts.isBlock(loop.statement) && loop.statement.statements.length === 1
            ? loop.statement.statements[0]
            : loop.statement;
        const define = (node) =>
          builtin(
            node,
            ['Object', 'defineProperty'],
            [
              (n) => ref(n, target),
              (n) => ref(n, key),
              (n) =>
                record(n, { enumerable: truth, get: (v) => element(v, fields, key) }) ||
                record(n, { get: (v) => element(v, fields, key) }),
            ],
          );
        if (
          key &&
          !parameters.includes(key) &&
          key.declarations?.length === 1 &&
          key.declarations[0] === declaration &&
          ts.isExpressionStatement(statement)
        ) {
          if (
            ts.isForOfStatement(loop) &&
            builtin(loop.expression, ['Object', 'keys'], [(n) => ref(n, fields)]) &&
            define(statement.expression)
          )
            return 'export-getters';
          const terms = split(statement.expression, ts.SyntaxKind.AmpersandAmpersandToken);
          if (
            ts.isForInStatement(loop) &&
            ref(loop.expression, fields) &&
            terms.length === 3 &&
            delegated(terms[0], 'own-property', [(n) => ref(n, fields), (n) => ref(n, key)]) &&
            ts.isPrefixUnaryExpression(terms[1]) &&
            terms[1].operator === ts.SyntaxKind.ExclamationToken &&
            delegated(terms[1].operand, 'own-property', [
              (n) => ref(n, target),
              (n) => ref(n, key),
            ]) &&
            define(terms[2])
          )
            return 'export-getters';
        }
      }
    }
    if (
      parameters.length === 1 &&
      ts.isBlock(fn.body) &&
      fn.body.statements.length === 2 &&
      ts.isVariableStatement(fn.body.statements[0]) &&
      fn.body.statements[0].declarationList.declarations.length === 1 &&
      ts.isReturnStatement(fn.body.statements[1]) &&
      fn.body.statements[1].expression
    ) {
      const declaration = fn.body.statements[0].declarationList.declarations[0];
      const local =
        ts.isIdentifier(declaration.name) && checker.getSymbolAtLocation(declaration.name);
      const choice = declaration.initializer;
      const leaf = (node, name) =>
        ts.isArrowFunction(node) &&
        !node.modifiers?.length &&
        node.parameters.length === 0 &&
        (name ? member(node.body, target, name) : ref(node.body, target));
      const terms = split(fn.body.statements[1].expression, ts.SyntaxKind.CommaToken);
      if (
        local &&
        local !== target &&
        local.declarations?.length === 1 &&
        local.declarations[0] === declaration &&
        choice &&
        ts.isConditionalExpression(choice) &&
        ts.isBinaryExpression(choice.condition) &&
        choice.condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        ref(choice.condition.left, target) &&
        member(choice.condition.right, target, '__esModule') &&
        leaf(choice.whenTrue, 'default') &&
        leaf(choice.whenFalse) &&
        terms.length === 2 &&
        delegated(terms[0], 'export-getters', [
          (n) => ref(n, local),
          (n) => record(n, { a: (v) => ref(v, local) }),
        ]) &&
        ref(terms[1], local)
      )
        return 'default-interop';
    }
    if (parameters.length === 1 && value) {
      const terms = split(value, ts.SyntaxKind.CommaToken);
      const empty = (node) => ts.isArrayLiteralExpression(node) && node.elements.length === 0;
      const set = (node, name) =>
        assignment(node) && member(node.left, target, name) && empty(node.right);
      if (
        terms.length === 3 &&
        set(terms[0], 'paths') &&
        ts.isBinaryExpression(terms[1]) &&
        terms[1].operatorToken.kind === ts.SyntaxKind.BarBarToken &&
        member(terms[1].left, target, 'children') &&
        set(unparen(terms[1].right), 'children') &&
        ref(terms[2], target)
      )
        return 'module-metadata';
    }
    if (
      parameters.length === 1 &&
      ts.isBlock(fn.body) &&
      fn.body.statements.every(ts.isExpressionStatement)
    ) {
      const terms = fn.body.statements.flatMap((s) =>
        split(s.expression, ts.SyntaxKind.CommaToken),
      );
      const marker = (node, key, test) =>
        builtin(
          node,
          ['Object', 'defineProperty'],
          [(n) => ref(n, target), key, (n) => record(n, { value: test })],
        );
      const guard = terms.length === 2 && split(terms[0], ts.SyntaxKind.AmpersandAmpersandToken);
      if (
        guard?.length === 3 &&
        ts.isBinaryExpression(guard[0]) &&
        guard[0].operatorToken.kind === ts.SyntaxKind.GreaterThanToken &&
        ts.isStringLiteral(guard[0].left) &&
        guard[0].left.text === 'u' &&
        ts.isTypeOfExpression(guard[0].right) &&
        intrinsic(guard[0].right.expression, ['Symbol']) &&
        intrinsic(guard[1], ['Symbol', 'toStringTag']) &&
        marker(
          guard[2],
          (n) => intrinsic(n, ['Symbol', 'toStringTag']),
          (n) => ts.isStringLiteral(n) && n.text === 'Module',
        ) &&
        marker(terms[1], (n) => ts.isStringLiteral(n) && n.text === '__esModule', truth)
      )
        return 'module-marker';
    }
  }
  let changed;
  do {
    changed = false;
    for (const { left, right } of definitions) {
      if (helpers.has(left.name.text)) continue;
      const role = roleFor(right);
      if (role) {
        helpers.set(left.name.text, { role, arity: right.parameters.length });
        changed = true;
      }
    }
  } while (changed);
  helperProfiles.set(runtime, helpers);
  return helpers;
}

function moduleDependencies(entry, runtime) {
  return atStage('dependency-binding', () => {
    const parameter = entry.node.parameters[2];
    for (const node of visit(
      entry.node.body,
      (n) => dynamicScope(n) || (identifier(n, 'arguments') && !inertPropertyName(n)),
    )) {
      if (!ts.isIdentifier(node)) unsupported();
      let owner = node.parent;
      while (owner !== entry.node && (!ts.isFunctionLike(owner) || ts.isArrowFunction(owner)))
        owner = owner.parent;
      if (owner === entry.node && !ts.isArrowFunction(owner)) unsupported();
    }
    if (!parameter) return { ids: [], captured: [], shadowed: [] };
    if (
      !ts.isIdentifier(parameter.name) ||
      parameter.initializer ||
      parameter.dotDotDotToken ||
      parameter.questionToken ||
      parameter.modifiers?.length
    )
      unsupported();
    const checker = bindingChecker(entry.ast);
    const binding = checker.getSymbolAtLocation(parameter.name);
    if (!binding || binding.declarations?.length !== 1 || binding.declarations[0] !== parameter)
      unsupported();
    const ids = new Set();
    const capturedCalls = [];
    const shadowed = [];
    const helpers = runtimeHelpers(runtime);
    for (const reference of visit(
      entry.node.body,
      (node) => ts.isIdentifier(node) && node.text === parameter.name.text && valueIdentifier(node),
    )) {
      const symbol = referenceSymbol(checker, reference);
      if (!symbol) unsupported();
      let expression = reference;
      while (
        ts.isParenthesizedExpression(expression.parent) &&
        expression.parent.expression === expression
      )
        expression = expression.parent;
      const parent = expression.parent;
      if (ts.isCallExpression(parent) && parent.expression === expression) {
        const captured = symbol === binding;
        if (!captured) {
          shadowed.push({ call: parent, declarations: symbol.declarations ?? [] });
          continue;
        }
        if (parent.questionDotToken) unsupported();
        atStage('dependency-arity', () => {
          if (parent.arguments.length !== 1) unsupported();
        });
        atStage('dependency-id', () => {
          if (!numeric(parent.arguments[0])) unsupported();
        });
        ids.add(parent.arguments[0].text);
        capturedCalls.push(parent);
        continue;
      }
      if (symbol !== binding) continue;
      if (
        ts.isPropertyAccessExpression(parent) &&
        parent.expression === expression &&
        !parent.questionDotToken &&
        helpers.has(parent.name.text) &&
        ts.isCallExpression(parent.parent) &&
        parent.parent.expression === parent &&
        !parent.parent.questionDotToken &&
        parent.parent.arguments.length === helpers.get(parent.name.text).arity &&
        !parent.parent.arguments.some(ts.isSpreadElement)
      )
        continue;
      unsupported();
    }
    return { ids: [...ids], captured: capturedCalls, shadowed };
  });
}

function resolverWitness(tables, runtime) {
  return atStage('binding-witness', () => {
    const witnesses = [];
    for (const entry of tables) {
      const parameter = entry.node.parameters[2];
      if (!parameter || !ts.isIdentifier(parameter.name)) continue;
      let captured;
      let shadowed;
      for (const call of visit(entry.node.body, ts.isCallExpression)) {
        const callee = unparen(call.expression);
        if (!identifier(callee, parameter.name.text)) continue;
        let nested = false;
        let declaration;
        for (let parent = call.parent; parent && parent !== entry.node; parent = parent.parent) {
          if (!ts.isFunctionLike(parent)) continue;
          nested = true;
          declaration ??= parent.parameters.find((p) => identifier(p.name, parameter.name.text));
        }
        if (!nested && call.arguments.length === 1 && numeric(call.arguments[0])) captured ??= call;
        if (declaration && call.arguments.length === 0) shadowed ??= { call };
      }
      if (captured && shadowed) witnesses.push({ entry, captured, shadowed });
    }
    atStage('witness-population', () => {
      if (!witnesses.length) unsupported();
    });
    const entry = atStage('witness-owner', () => {
      const selected = executableOriginal(
        witnesses.map((w) => w.entry),
        runtime,
      );
      factoryOwner(selected, runtime);
      return selected;
    });
    const witness = witnesses.find((w) => w.entry === entry);
    const dependencies = moduleDependencies(entry, runtime);
    atStage('witness-captured', () => {
      if (!dependencies.ids.length || !dependencies.captured.includes(witness.captured))
        unsupported();
    });
    atStage('witness-shadowed', () => {
      // The structural parameter need not be the nearest lexical declaration.
      const checker = bindingChecker(entry.ast);
      const shadowBinding = referenceSymbol(checker, unparen(witness.shadowed.call.expression));
      const loaderBinding = checker.getSymbolAtLocation(entry.node.parameters[2].name);
      const declarations = shadowBinding?.declarations;
      if (
        !shadowBinding ||
        shadowBinding === loaderBinding ||
        !declarations?.length ||
        declarations.some((declaration) => declaration.getSourceFile() !== entry.ast) ||
        !dependencies.shadowed.some(
          (s) =>
            s.call === witness.shadowed.call &&
            s.declarations.length === declarations.length &&
            s.declarations.every((declaration) => declarations.includes(declaration)),
        )
      )
        unsupported();
    });
    const text = entry.file.bytes.toString('utf8');
    return {
      v: 1,
      event: 'recipe_create_binding_compatibility',
      state: 'compatible',
      scope: 'ast_only',
      owner: entry.file.hash,
      factory: digest(Buffer.from(text.slice(entry.node.getStart(), entry.node.end), 'utf8')),
      population: witnesses.length,
      captured: dependencies.captured.length,
      shadowed: dependencies.shadowed.length,
      factoriesExecuted: 0,
      backend: 'not_applicable',
    };
  });
}

export function selectOriginalFactory(candidates, runtime) {
  if (!candidates.length) return atStage('dependency-lookup', unsupported);
  for (const candidate of candidates)
    atStage('table-owner', () => factoryOwner(candidate, runtime));
  const signature = (candidate) =>
    candidate.file.bytes.subarray(
      Buffer.byteLength(
        candidate.file.bytes.toString('utf8').slice(0, candidate.node.getStart()),
        'utf8',
      ),
      Buffer.byteLength(candidate.file.bytes.toString('utf8').slice(0, candidate.node.end), 'utf8'),
    );
  const requests = candidates.map(({ node }) =>
    atStage('native-identity', () => nativeIdentity(node)),
  );
  const request = requests.find((value) => value !== undefined);
  const nativeCohort = candidates.some(({ node }) => nativeProviderCandidate(node));
  if (nativeCohort) {
    atStage('native-identity', () => {
      if (request === undefined || requests.some((value) => value !== request)) unsupported();
    });
  } else {
    atStage('dependency-signature', () => {
      if (candidates.some((candidate) => !signature(candidate).equals(signature(candidates[0]))))
        unsupported();
    });
  }
  // Provenance above covers every candidate, including data-only owners.
  return atStage('registration', () => executableOriginal(candidates, runtime));
}

export function resolveBinding(build) {
  const runtime = atStage('runtime-admission', () => originalRuntime(build));
  const tables = atStage('table-discovery', () => moduleTables(build, runtime));
  return atStage('guard-binding', () => privateBinding(runtime, tables));
}

function privateBinding(runtime, tables) {
  const guards = tables.filter(
    ({ node }) =>
      ['recipe_create_ci_phase', 'recipe_create_ci_capture'].every((s) =>
        strings(node).includes(s),
      ) &&
      (strings(node).includes('__heirloomCreateCiV2') ||
        visit(node, (n) => property(n, '__heirloomCreateCiV2')).length > 0),
  );
  if (guards.length !== 1) return atStage('guard-binding', unsupported);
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
  if (lookups.length !== 1) return atStage('lookup-binding', unsupported);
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
    if (matches.length !== 1) return atStage('lookup-binding', unsupported);
    spans.push({ start: matches[0].getStart(), end: matches[0].end, name });
  }
  const chosen = new Map();
  const closure = new Map();
  function include(id) {
    if (closure.has(id)) return;
    const entry = selectOriginalFactory(
      tables.filter((t) => t.id === id),
      runtime,
    );
    const wrapper = atStage('registration', () => registration(entry.file));
    if (wrapper.runtime && resolve(dirname(entry.file.path), wrapper.runtime) !== runtime.path)
      return atStage('table-owner', unsupported);
    chosen.set(entry.file.path, wrapper);
    closure.set(id, entry);
    const checker = bindingChecker(entry.ast);
    const nativeReferences = visit(
      entry.node.body,
      (n) =>
        identifier(n, 'require') &&
        valueIdentifier(n) &&
        !referenceSymbol(checker, n)?.declarations?.length,
    );
    if (nativeReferences.length && nativeIdentity(entry.node) === undefined)
      return atStage('native-identity', unsupported);
    const dependencies = moduleDependencies(entry, runtime);
    for (const dependency of dependencies.ids) include(dependency);
    for (const call of visit(entry.node.body, ts.isCallExpression)) {
      if (
        identifier(call.expression, 'require') &&
        !referenceSymbol(checker, call.expression)?.declarations?.length
      ) {
        atStage('dependency-native', () => {
          if (
            call.arguments.length !== 1 ||
            !ts.isStringLiteral(call.arguments[0]) ||
            !natives.has(call.arguments[0].text)
          )
            unsupported();
        });
        if (nativeIdentity(entry.node) !== call.arguments[0].text)
          return atStage('native-identity', unsupported);
      }
    }
  }
  atStage('dependency-closure', () => include(guard.id));
  if (!chosen.size || !closure.size) unsupported();
  return {
    runtime,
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

function registerRuntime(build, binding, mutant, root) {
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
  const profile = atStage('runtime-admission', () => runtimeShape(binding.runtime));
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
  runtime = atStage('runtime-bootstrap', () => evaluate(binding.runtime));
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
      Reflect.apply(runtime.C, runtime, [table]);
      registrations++;
    }
  }
  if (
    registrations !== binding.wrappers.length ||
    !binding.closure.every((id) => typeof runtime.m?.[id] === 'function')
  )
    unsupported();
  return { runtime, registrations };
}

export function instantiate(build, binding, mutant, root = repository) {
  const { runtime, registrations } = atStage('table-registration', () =>
    registerRuntime(build, binding, mutant, root),
  );
  const observer = atStage('observer-export', () => {
    const value = runtime(Number(binding.guard.id))[binding.observer];
    if (typeof value !== 'function') unsupported();
    return value;
  });
  return { observer, registrations };
}

export function bootstrapOnly(build, root = repository) {
  const runtime = atStage('runtime-admission', () => originalRuntime(build));
  const tables = atStage('table-discovery', () => moduleTables(build, runtime));
  const nativeIds = new Set(
    tables.filter(({ node }) => nativeProviderCandidate(node)).map(({ id }) => id),
  );
  for (const id of nativeIds)
    selectOriginalFactory(
      tables.filter((entry) => entry.id === id),
      runtime,
    );
  const selected = atStage('registration', () => executableOriginal(tables, runtime));
  atStage('table-owner', () => factoryOwner(selected, runtime));
  const wrapper = atStage('registration', () => registration(selected.file));
  const witness = resolverWitness(tables, runtime);
  const loaded = atStage('table-registration', () =>
    registerRuntime(
      build,
      {
        runtime,
        wrappers: [wrapper],
        closure: wrapper.modules.map(({ id }) => id),
      },
      undefined,
      root,
    ),
  );
  const compatibility = {
    v: 1,
    event: 'recipe_create_bootstrap_compatibility',
    state: 'compatible',
    scope: 'bootstrap_only',
    runtime: runtime.hash,
    table: selected.file.hash,
    registrations: loaded.registrations,
    nativeCohorts: nativeIds.size,
    factoriesExecuted: 0,
    backend: 'not_applicable',
  };
  const proof = line(witness);
  if (
    proof.length > limits.line ||
    line(compatibility).length > limits.line ||
    metadataBytes(root) + proof.length + line(compatibility).length > limits.metadata ||
    writeSync(1, proof) !== proof.length
  )
    fail('capture_failed');
  return compatibility;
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
  await operationProof(intact.observer, binding.async).catch((error) =>
    atStage('operation', () => {
      throw error;
    }),
  );
  const folded = instantiate(build, binding, mutant, root);
  await operationProof(folded.observer, binding.async).catch((error) =>
    atStage('operation', () => {
      throw error;
    }),
  );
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

function childFailure(reason, cause) {
  const error = new EvidenceFault('compiled_integrity');
  faultStages.set(error, cause ?? { stage: 'verification', reason });
  throw error;
}

function propagateChildFailure(result) {
  if (
    result.error ||
    result.signal !== null ||
    !Number.isSafeInteger(result.status) ||
    result.status < 1 ||
    !Buffer.isBuffer(result.stdout) ||
    !Buffer.isBuffer(result.stderr) ||
    result.stdout.length > limits.line ||
    result.stderr.length > 64 * 1024
  )
    childFailure('child_process_refused');
  if (result.stdout.length) childFailure('child_diagnostic_refused');
  if (!result.stderr.length) childFailure('child_diagnostic_missing');
  const text = result.stderr.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(result.stderr) || result.stderr.at(-1) !== 10)
    childFailure('child_diagnostic_refused');
  const lines = text.slice(0, -1).split('\n');
  let cause;
  let endings = 0;
  for (const [index, item] of lines.entries()) {
    if (Buffer.byteLength(`${item}\n`, 'utf8') > limits.line)
      childFailure('child_diagnostic_refused');
    const external = /^recipe-create-evidence:([a-z_]+)$/.exec(item);
    if (
      (external && new EvidenceFault(external[1]).message === item) ||
      item === 'recipe-create-probe:unsupported' ||
      item === 'compiled-runtime-declaration-refused'
    ) {
      if (!cause || endings++ || index !== lines.length - 1)
        childFailure('child_diagnostic_refused');
      continue;
    }
    let value;
    try {
      value = JSON.parse(item);
    } catch {
      childFailure('child_diagnostic_refused');
    }
    if (value?.event === 'recipe_create_probe_refusal') {
      if (
        cause ||
        !value ||
        Object.keys(value).join(',') !== 'v,event,stage,reason' ||
        value.v !== 1 ||
        !stages.has(value.stage) ||
        !childReasons.has(value.reason) ||
        line(value).toString('utf8') !== `${item}\n`
      )
        childFailure('child_diagnostic_refused');
      cause = { stage: value.stage, reason: value.reason };
    } else if (cause || !decode(value)) {
      childFailure('child_diagnostic_refused');
    }
  }
  if (!cause) childFailure('child_diagnostic_missing');
  if (endings !== 1) childFailure('child_diagnostic_refused');
  childFailure(undefined, cause);
}

export function verifyChild(name, result) {
  if (result.status !== 0) propagateChildFailure(result);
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
  const { state, build, actual } = atStage('artifact-binding', () => {
    const state = metadataRead(root, 'applicability.json');
    const build = scanBuild(root);
    const actual = applicability(root, build);
    if (!sameApplicability(state, actual)) fail('artifact_mismatch');
    return { state, build, actual };
  });
  const compatibility = line(bootstrapOnly(build, root));
  if (
    compatibility.length > limits.line ||
    metadataBytes(root) + compatibility.length > limits.metadata ||
    writeSync(1, compatibility) !== compatibility.length
  )
    fail('capture_failed');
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
  const mutant = atStage('fold', () => foldedBytes(binding));
  writeOwned(root, join(runDirectory(root), 'fold-mutant.js'), mutant, limits.member);
  const controls = [];
  for (const name of cases) {
    const result = atStage('child-execution', () =>
      spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--child', name, root], {
        cwd: root,
        env: childEnvironment(name),
        timeout: 30_000,
        maxBuffer: 64 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      }),
    );
    controls.push(atStage('verification', () => verifyChild(name, result)));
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
      reportFailure(error);
      process.exitCode = 1;
    });
  } else {
    try {
      if (name || root) fail('schema');
      probe(mode ? resolve(mode) : repository);
    } catch (error) {
      reportFailure(error);
      process.exitCode = 1;
    }
  }
}
