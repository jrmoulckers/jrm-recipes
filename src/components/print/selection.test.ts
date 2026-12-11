import { execFileSync } from 'node:child_process';

import { afterAll, describe, expect, it } from 'vitest';

import type { UnitSystem } from '~/lib/cook-state';
import { formatIngredientAmount, serializeRecipePlainText } from './export';
import { selectedPrintRecipe } from './selection';
import type { PrintRecipe, PrintRecipeIngredient } from './types';

// TEMPORARY CI-only canonical projection producer, not regression or native proof.
afterAll(() => {
  if (process.env.GITHUB_ACTIONS !== 'true') return;

  const limit = 1024 * 1024;
  const script = String.raw`
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { format, resolveConfig, version } from 'prettier';
import { analyzeRoutes } from './scripts/lib/i18n-route-scope.mjs';
import { renderManifest } from './scripts/i18n-route-scope.mjs';

const limit = 1024 * 1024;
const [major, minor] = process.versions.node.split('.').map(Number);
if (!Number.isInteger(major) || !Number.isInteger(minor) ||
    major < 24 || (major === 24 && minor < 15)) {
  throw new Error('#1215 projection producer requires Node >=24.15');
}
if (version !== '3.9.6') {
  throw new Error('#1215 projection producer requires locked Prettier 3.9.6');
}
const checkout = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{40}$/.test(checkout)) {
  throw new Error('#1215 projection producer could not identify the checkout');
}
const targets = [
  'src/i18n/route-namespaces.ts',
  'src/components/print/print-view.tsx',
  'src/components/print/selection.test.ts',
  'tests/e2e/bug-1215.spec.ts',
];
const analysis = analyzeRoutes();
const strings = (value) => Array.isArray(value) &&
  value.every((entry) => typeof entry === 'string');
if (!Array.isArray(analysis.dynamic) || analysis.dynamic.length !== 0 ||
    !strings(analysis.shell) || !Array.isArray(analysis.routes) ||
    analysis.routes.length === 0 || typeof analysis.wantsAll !== 'boolean' ||
    !analysis.routes.every((entry) => Array.isArray(entry) && entry.length === 2 &&
      typeof entry[0] === 'string' && strings(entry[1]))) {
  throw new Error('#1215 projection producer received unresolved or invalid route analysis');
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const records = [{
  kind: 'report-begin', checkout, node: process.versions.node,
  prettier: version, targets, targetCount: targets.length,
}];
for (const [ordinal, target] of targets.entries()) {
  const filepath = resolve(target);
  const original = readFileSync(filepath);
  if (original.length === 0 || original.length > limit) {
    throw new Error('#1215 projection producer exceeded its input byte bound: ' + target);
  }
  const source = original.toString('utf8');
  if (!Buffer.from(source, 'utf8').equals(original)) {
    throw new Error('#1215 projection producer requires lossless UTF8 input: ' + target);
  }
  const config = await resolveConfig(filepath);
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('#1215 projection producer could not resolve repository config: ' + target);
  }
  const rendered = ordinal === 0
    ? await renderManifest(analysis)
    : await format(source, { ...config, filepath });
  if (typeof rendered !== 'string' || rendered.length === 0) {
    throw new Error('#1215 projection producer received an invalid rendering: ' + target);
  }
  const canonical = Buffer.from(rendered, 'utf8');
  if (canonical.length > limit) {
    throw new Error('#1215 projection producer exceeded its output byte bound: ' + target);
  }
  const encoded = canonical.toString('base64');
  const chunks = encoded.match(/.{1,4096}/g);
  if (!chunks || chunks.join('') !== encoded) {
    throw new Error('#1215 projection producer could not frame canonical bytes: ' + target);
  }
  const binding = {
    checkout, target, ordinal,
    originalBytes: original.length, originalSha256: digest(original),
    canonicalBytes: canonical.length, canonicalSha256: digest(canonical),
    chunkCount: chunks.length,
  };
  records.push(
    { kind: 'begin', ...binding },
    ...chunks.map((data, index) => ({ kind: 'chunk', target, ordinal, index, data })),
    { kind: 'end', ...binding },
  );
}
records.push({ kind: 'report-end', checkout, targets, targetCount: targets.length });
const report = records.map((record) =>
  'PRINT1215_PROJECTION ' + JSON.stringify(record)).join('\n') + '\n';
if (Buffer.byteLength(report, 'utf8') > limit) {
  throw new Error('#1215 projection producer exceeded its aggregate report bound');
}
process.stdout.write(report);
`;
  const report = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
    maxBuffer: limit,
  });
  if (report.length === 0 || report.length > limit) {
    throw new Error('#1215 projection subprocess returned an invalid report size');
  }
  process.stdout.write(report);
}, 30_000);

const ingredient = (
  item: string,
  quantity: number | null,
  unit: string | null,
  quantityMax: number | null = null,
): PrintRecipeIngredient => ({
  id: item,
  section: null,
  quantity,
  quantityMax,
  unit,
  item,
  note: null,
  optional: false,
});

const recipe: PrintRecipe = {
  id: 'carbonara',
  slug: 'carbonara',
  title: 'Carbonara',
  description: null,
  coverImageUrl: null,
  coverImageAlt: null,
  visibility: 'public',
  servings: 4,
  servingsNoun: null,
  prepMinutes: null,
  cookMinutes: null,
  totalMinutes: null,
  difficulty: null,
  cuisine: null,
  cuisines: [],
  sourceName: null,
  sourceUrl: null,
  notes: null,
  author: null,
  ingredients: [
    ingredient('spaghetti', 400, 'g'),
    ingredient('pancetta', 150, 'g'),
    ingredient('large eggs', 4, null),
    ingredient('egg yolks', 2, null),
    ingredient('parmesan', 100, 'g'),
    ingredient('salt', 1, 'tsp'),
  ],
  steps: [],
  tags: [],
};

const amounts = (current: PrintRecipe) =>
  current.ingredients.map((item) =>
    formatIngredientAmount(item, { unitPrecision: true, locale: 'en' }),
  );

describe('print cooking selection (#1215)', () => {
  it('renders the reported six-serving Metric quantities without mutating authored data', () => {
    const authored = structuredClone(recipe);
    const text = serializeRecipePlainText(recipe);
    const selected = selectedPrintRecipe(recipe, { servings: 6, system: 'metric' });
    expect(selected.servings).toBe(6);
    expect(amounts(selected)).toEqual(['600 g', '225 g', '6', '3', '150 g', '7.4 ml']);
    expect(recipe).toEqual(authored);
    expect(serializeRecipePlainText(recipe)).toBe(text);
    expect(text).toContain('4 servings');
    expect(text).toContain('400 g spaghetti');
    expect(text).toContain('1 tsp salt');
    expect(selectedPrintRecipe(recipe, { servings: 6, system: 'metric' })).toEqual(selected);
    expect(amounts(selectedPrintRecipe(recipe, { servings: 8, system: 'original' }))[0]).toBe(
      '800 g',
    );
  });

  it('keeps a direct/no-selection print authored even with auto-conversion preferences', () => {
    expect(
      selectedPrintRecipe(recipe, {}, { defaultSystem: 'us', autoConvert: true }),
    ).toBe(recipe);
    expect(selectedPrintRecipe(recipe, { servings: 6 }).ingredients[5]?.unit).toBe('tsp');
    expect(
      amounts(
        selectedPrintRecipe(
          recipe,
          { servings: 6 },
          { defaultSystem: 'metric', autoConvert: true },
        ),
      )[5],
    ).toBe('7.4 ml');
  });

  it.each([
    ['original', 'tsp'],
    ['us', 'tsp'],
    ['metric', 'ml'],
    ['grams', 'g'],
  ] satisfies [UnitSystem, string][])('honors the explicit %s system', (system, unit) => {
    const selected = selectedPrintRecipe(recipe, { servings: 6, system });
    expect(selected.servings).toBe(6);
    expect(selected.ingredients[5]?.unit).toBe(unit);
    expect(selected.ingredients[2]).toMatchObject({ quantity: 6, unit: null });
  });

  it.each([null, 0, -1, NaN, Infinity])('does not invent a scalable yield from %s', (servings) => {
    const selected = selectedPrintRecipe({ ...recipe, servings }, { servings: 6 });
    expect(selected.servings).toBe(servings);
    expect(selected.ingredients[0]?.quantity).toBe(400);
  });

  it('scales and converts a range coherently while preserving null and unsupported amounts', () => {
    const current = {
      ...recipe,
      ingredients: [
        ingredient('water', 2, 'cup', 3),
        ingredient('pepper', null, null),
        ingredient('unknown spice', 1, 'pinch', 2),
      ],
    };
    const metric = selectedPrintRecipe(current, { servings: 6, system: 'metric' });
    expect(metric.ingredients[0]?.quantity).toBeCloseTo(709.764, 2);
    expect(metric.ingredients[0]?.quantityMax).toBeCloseTo(1064.646, 2);
    expect(metric.ingredients[0]?.unit).toBe('ml');
    expect(metric.ingredients[1]).toMatchObject({
      quantity: null,
      quantityMax: null,
      unit: null,
    });
    expect(metric.ingredients[2]).toMatchObject({
      quantity: 1.5,
      quantityMax: 3,
      unit: 'pinch',
    });
    expect(
      selectedPrintRecipe(current, { servings: 6, system: 'grams' }).ingredients[2],
    ).toMatchObject({ quantity: 1.5, quantityMax: 3, unit: 'pinch' });
  });

  it('uses the same saved dimension/custom-unit conversion for both range endpoints', () => {
    const selected = selectedPrintRecipe(
      { ...recipe, ingredients: [ingredient('flour', 400, 'g', 800)] },
      { servings: 6, system: 'metric' },
      { defaultSystem: 'us', autoConvert: false, massUnit: 'scoop' },
      [{ name: 'scoop', dimension: 'mass', baseUnit: 'g', baseAmount: 100 }],
    );
    expect(selected.ingredients[0]).toMatchObject({
      quantity: 6,
      quantityMax: 12,
      unit: 'scoop',
    });
  });
});
