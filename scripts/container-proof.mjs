import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { buildContract } from '../src/config/deployment.js';

export function proofConfiguration(revision) {
  const configuration = {
    SOURCE_REVISION: revision,
    NEXT_PUBLIC_APP_URL: 'https://heirloom.invalid',
    NEXT_PUBLIC_SITE_URL: 'https://heirloom.invalid',
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from('clerk.heirloom.invalid$').toString('base64')}`,
    NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
    BACKUP_RETENTION_HOURS: '168',
  };
  buildContract(configuration);
  return configuration;
}

export function redactProofOutput(output, token) {
  return token ? output.replaceAll(token, '[REDACTED]') : output;
}

export function assertTokenAbsent(output, token) {
  assert.ok(!token || !output.includes(token), 'Token leaked into image metadata.');
}

export function executeProof(
  cleanupOnly,
  {
    spawn = spawnSync,
    readRevision = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  } = {},
) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'This proof runs only on its hosted CI job.');
  assert.match(process.env.GITHUB_RUN_ID || '', /^\d+$/);
  assert.match(process.env.GITHUB_RUN_ATTEMPT || '', /^\d+$/);
  const prefix = `heirloom-proof-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`;
  const image = `${prefix}:synthetic`;
  const label = `heirloom.container-proof=${prefix}`;
  const token = process.env.CONTAINER_PROOF_TOKEN;
  delete process.env.CONTAINER_PROOF_TOKEN;
  const dockerEnvironment = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    DOCKER_BUILDKIT: '1',
  };
  const docker = (args, { timeout = 60_000, env = {}, rejectToken = false } = {}) => {
    const result = spawn('docker', args, {
      env: { ...dockerEnvironment, ...env },
      encoding: 'utf8',
      timeout,
      maxBuffer: 64 * 1024 * 1024,
    });
    const rawOutput = `${result.stdout || ''}${result.stderr || ''}`;
    if (rejectToken) assertTokenAbsent(rawOutput, token);
    const output = redactProofOutput(rawOutput, token);
    if (result.error) throw new Error(`Docker process failed: ${result.error.message}`);
    if (result.status !== 0) {
      throw new Error(`Docker ${args[0]} failed (${result.status}):\n${output}`);
    }
    return { status: result.status, output };
  };
  const ownedContainers = () =>
    docker(['container', 'ls', '-aq', '--filter', `label=${label}`])
      .output.trim()
      .split(/\s+/)
      .filter(Boolean);
  const ownedImages = () =>
    docker(['image', 'ls', '-q', '--filter', `reference=${image}`]).output.trim();
  const diagnostics = () => {
    for (const id of ownedContainers()) {
      assert.match(id, /^[a-f0-9]{12,64}$/);
      for (const [kind, args] of [
        ['state', ['container', 'inspect', '--format', '{{json .State}}', id]],
        ['bootLogs', ['logs', id]],
      ]) {
        try {
          console.log(JSON.stringify({ diagnostic: kind, container: id, output: docker(args).output }));
        } catch (error) {
          console.error(
            redactProofOutput(`Container ${kind} collection failed: ${error.message}`, token),
          );
        }
      }
    }
  };
  const cleanup = () => {
    const containers = ownedContainers();
    for (const id of containers) {
      assert.match(id, /^[a-f0-9]{12,64}$/);
      docker(['container', 'rm', '-f', id]);
    }
    if (ownedImages()) docker(['image', 'rm', '-f', image]);
    assert.deepEqual(ownedContainers(), []);
    assert.equal(ownedImages(), '');
    console.log(JSON.stringify({ cleanup: 'verified', owner: prefix, containers: 0, images: 0 }));
  };
  if (cleanupOnly) return cleanup();
  assert.ok(token, 'The approved ephemeral package-read token is required.');
  const configuration = proofConfiguration(process.env.PROOF_REVISION);
  assert.equal(
    readRevision(),
    configuration.SOURCE_REVISION,
    'Checked-out source differs from the approved PR head.',
  );
  let imageId;
  const runtime = {
    ...configuration,
    APP_ENV: 'production',
    NODE_ENV: 'production',
    HOST_PROVIDER: 'node',
    CRON_OWNER: 'none',
    CLERK_SECRET_KEY: 'sk_test_fixture',
    DATABASE_URL: 'postgresql://fixture:fixture@127.0.0.1:1/fixture',
  };
  const run = (name, overrides = {}) =>
    docker([
      'run',
      '-d',
      '--name',
      `${prefix}-${name}`,
      '--label',
      label,
      '--network',
      'none',
      '--memory',
      '1g',
      '--cpus',
      '1',
      '--pids-limit',
      '128',
      ...Object.entries({ ...runtime, ...overrides }).flatMap(([key, value]) => [
        '-e',
        `${key}=${value}`,
      ]),
      imageId,
    ]).output.trim();
  let failure;
  try {
    assert.deepEqual(ownedContainers(), []);
    assert.equal(ownedImages(), '');
    console.log(docker(['version', '--format', '{{.Server.Version}}']).output);
    const build = docker(
      [
        'build',
        '--no-cache',
        '--progress=plain',
        '--tag',
        image,
        '--label',
        `org.opencontainers.image.revision=${configuration.SOURCE_REVISION}`,
        '--secret',
        'id=npmrc,env=HEIRLOOM_CI_NPMRC',
        '--secret',
        'id=actions_key,env=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY',
        ...Object.entries(configuration)
          .filter(([key]) => key !== 'NEXT_SERVER_ACTIONS_ENCRYPTION_KEY')
          .flatMap(([key, value]) => ['--build-arg', `${key}=${value}`]),
        '.',
      ],
      {
        timeout: 25 * 60_000,
        env: {
          HEIRLOOM_CI_NPMRC: `//npm.pkg.github.com/:_authToken=${token}\n`,
          NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: configuration.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY,
        },
      },
    );
    console.log(build.output);
    const inspect = docker(['image', 'inspect', image], { rejectToken: true }).output;
    docker(['history', '--no-trunc', '--format', '{{.CreatedBy}}', image], { rejectToken: true });
    const [metadata] = JSON.parse(inspect);
    assert.match(metadata.Id, /^sha256:[a-f0-9]{64}$/);
    imageId = metadata.Id;
    assert.equal(metadata.Config.User, 'node');
    assert.equal(
      metadata.Config.Labels['org.opencontainers.image.revision'],
      configuration.SOURCE_REVISION,
    );
    console.log(
      JSON.stringify({
        imageId: metadata.Id,
        layers: metadata.RootFS.Layers,
        user: metadata.Config.User,
      }),
    );
    const positive = run('positive');
    const probe = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const { createHash } = require('node:crypto');
      (async () => {
        assert.notEqual(process.getuid(), 0, 'Runtime must be non-root.');
        const built = JSON.parse(fs.readFileSync('.hosting-build.json', 'utf8'));
        assert.deepEqual(built.contract, ${JSON.stringify(buildContract(configuration))});
        assert.equal(fs.readFileSync('.next/BUILD_ID', 'utf8').trim(), process.env.SOURCE_REVISION);
        for (const path of ['server.js', 'scripts/container-cache.cjs', 'public/sw.js', 'public/ocr', 'public/dietary-runtime']) {
          assert.ok(fs.existsSync(path), path);
        }
        const ocrAssets = ['worker.min.js', 'tesseract-core-lstm.wasm.js', ...['ara', 'deu', 'eng', 'spa'].map(language => language + '.traineddata.gz')];
        const dietaryAssets = ['asyncify.mjs', 'asyncify.wasm', 'jsep.mjs', 'jsep.wasm', 'jspi.mjs', 'jspi.wasm', 'mjs', 'wasm'].map(suffix => 'ort-wasm-simd-threaded.' + suffix);
        for (const [directory, files] of [['ocr', ocrAssets], ['dietary-runtime', dietaryAssets]]) {
          for (const file of files) assert.ok(fs.statSync('public/' + directory + '/' + file).size > 0, file);
        }
        assert.ok(!fs.existsSync('/run/secrets/actions_key'));
        const png = await require('sharp')({ create: { width: 1, height: 1, channels: 3, background: '#fff' } }).png().toBuffer();
        assert.ok(png.length > 0);
        let response;
        for (let attempt = 0; attempt < 60; attempt++) {
          try { response = await fetch('http://127.0.0.1:3000/api/health/live'); }
          catch (error) {
            if (attempt === 59) throw error;
            await new Promise(resolve => setTimeout(resolve, 1000));
            continue;
          }
          break;
        }
        assert.equal(response.status, 200);
        assert.equal((await response.json()).sha, process.env.SOURCE_REVISION);
        assert.match(response.headers.get('cache-control') || '', /no-store/);
        assert.ok(response.headers.get('content-security-policy'));
        assert.equal((await fetch('http://127.0.0.1:3000/sw.js')).status, 200);
        const staticPath = fs.readdirSync('.next/static', { recursive: true }).find(path => path.endsWith('.js'));
        assert.ok(staticPath, 'No generated static JavaScript found.');
        const asset = await fetch('http://127.0.0.1:3000/_next/static/' + staticPath);
        assert.equal(asset.status, 200);
        assert.deepEqual(Buffer.from(await asset.arrayBuffer()), fs.readFileSync('.next/static/' + staticPath));
        console.log(JSON.stringify({ runtime: 'passed', revision: process.env.SOURCE_REVISION, contractSha256: createHash('sha256').update(JSON.stringify(built.contract)).digest('hex'), sharp: 'executed', liveness: 200, serviceWorker: 200, staticAsset: staticPath }));
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `;
    console.log(docker(['exec', positive, 'node', '-e', probe], { timeout: 90_000 }).output);
    docker([
      'exec',
      '--user',
      '0',
      positive,
      'node',
      '-e',
      "require('node:assert/strict').equal(require('node:fs').existsSync('/root/.npmrc'), false);",
    ]);
    for (const [name, overrides, reason] of [
      [
        'revision',
        {
          SOURCE_REVISION:
            configuration.SOURCE_REVISION === 'b'.repeat(40) ? 'c'.repeat(40) : 'b'.repeat(40),
        },
        'differs from the built artifact',
      ],
      [
        'key',
        { NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') },
        'key differs',
      ],
      ['retention', { BACKUP_RETENTION_HOURS: '' }, 'BACKUP_RETENTION_HOURS'],
      ['bypass', { SKIP_ENV_VALIDATION: '1' }, 'forbidden on a production host'],
    ]) {
      const id = run(name, overrides);
      assert.equal(docker(['wait', id], { timeout: 30_000 }).output.trim(), '1', name);
      const logs = docker(['logs', id]).output;
      assert.ok(logs.includes(reason), `${name}: wrong failure: ${logs}`);
      assert.doesNotMatch(logs, /Ready in|Local:\s+http/);
      console.log(JSON.stringify({ negativeBoot: name, exitCode: 1, reason }));
    }
  } catch (error) {
    failure = error;
    console.error(redactProofOutput(error.message, token));
    try {
      diagnostics();
    } catch (diagnosticError) {
      console.error(
        redactProofOutput(`Container diagnostic collection failed: ${diagnosticError.message}`, token),
      );
    }
    throw error;
  } finally {
    try {
      cleanup();
    } catch (cleanupError) {
      if (!failure) throw cleanupError;
      console.error(redactProofOutput(`Container cleanup failed: ${cleanupError.message}`, token));
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  executeProof(process.argv[2] === 'cleanup');
}
