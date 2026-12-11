// @vitest-environment node

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

import * as prettier from 'prettier';
import { expect, it } from 'vitest';

const targets = [
  {
    path: 'src/components/recipe/recipe-editor-timer.test.tsx',
    sha256: '615e9405d18d2d53b76189f40ef13d2a6722c1b88f5b3282da8ac8b1966501f4',
  },
  {
    path: 'src/components/recipe/recipe-editor.tsx',
    sha256: 'b7b87b7d27f32a7b344bd7234331bfa75141691b94e2d9a4b2abc36205893cf1',
  },
];

const identity = (content: Buffer) => ({
  bytes: content.length,
  sha256: createHash('sha256').update(content).digest('hex'),
});

it('TEMPORARY hosted formatter producer, not product acceptance (#1229)', async () => {
  const [major, minor] = process.versions.node.split('.').map(Number);
  expect(major! > 24 || (major === 24 && minor! >= 15)).toBe(true);
  const root = process.cwd();
  const require = createRequire(resolve(root, 'package.json'));
  const pnpm = execFileSync('pnpm', ['--version'], { encoding: 'utf8' }).trim();
  expect(pnpm).toBe('10.6.1');
  const packagePins = ['prettier', 'prettier-plugin-tailwindcss', 'tailwindcss'].map((name) => {
    let directory = dirname(require.resolve(name));
    while (true) {
      const path = resolve(directory, 'package.json');
      const withinRoot = relative(root, path);
      expect(isAbsolute(withinRoot) || withinRoot.startsWith('..')).toBe(false);
      if (existsSync(path)) {
        const content = readFileSync(path);
        const manifest: { name: string; version: string } = JSON.parse(content.toString('utf8'));
        if (manifest.name === name) {
          return { name, version: manifest.version, path: withinRoot, ...identity(content) };
        }
      }
      const parent = dirname(directory);
      expect(parent).not.toBe(directory);
      directory = parent;
    }
  });
  const graph = [
    'package.json',
    'pnpm-lock.yaml',
    'prettier.config.js',
    '.prettierignore',
    'engineering-configs.lock.json',
    'config/engineering/prettier/index.js',
    'src/styles/globals.css',
    'src/styles/themes.css',
    'src/styles/a11y.css',
  ].map((path) => ({ path, ...identity(readFileSync(resolve(root, path))) }));
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const results = [];
  for (const target of targets) {
    const filepath = resolve(root, target.path);
    const input = readFileSync(filepath);
    expect(identity(input).sha256).toBe(target.sha256);
    const configPath = await prettier.resolveConfigFile(filepath);
    if (!configPath) throw new Error('Formatter configuration is missing');
    expect(configPath).toBe(resolve(root, 'prettier.config.js'));
    const config = await prettier.resolveConfig(filepath);
    expect(config).not.toBeNull();
    const options = { ...config, filepath };
    const inputCheck = await prettier.check(input.toString('utf8'), options);
    const output = Buffer.from(await prettier.format(input.toString('utf8'), options), 'utf8');
    const outputCheck = await prettier.check(output.toString('utf8'), options);
    const second = Buffer.from(await prettier.format(output.toString('utf8'), options), 'utf8');
    expect(outputCheck).toBe(true);
    expect(second.equals(output)).toBe(true);
    expect(readFileSync(filepath).equals(input)).toBe(true);
    const streams = [];
    for (const [kind, content] of [
      ['input', input],
      ['output', output],
    ] as const) {
      const encoded = content.toString('base64');
      const chunks = encoded.match(/.{1,6000}/g)!;
      streams.push({ kind, ...identity(content), encodedLength: encoded.length, count: chunks.length });
      for (const [index, data] of chunks.entries()) {
        console.log(
          `TIMER1229_FORMAT_CHUNK ${JSON.stringify({
            path: target.path,
            kind,
            index,
            count: chunks.length,
            length: data.length,
            sha256: identity(Buffer.from(data, 'ascii')).sha256,
            data,
          })}`,
        );
      }
    }
    results.push({ path: target.path, configPath: relative(root, configPath), config, inputCheck, outputCheck, idempotent: second.equals(output), streams });
  }
  console.log(
    `TIMER1229_FORMAT_MANIFEST ${JSON.stringify({
      commit,
      node: process.version,
      pnpm,
      prettier: prettier.version,
      packagePins,
      graph,
      results,
    })}`,
  );
}, 30_000);
