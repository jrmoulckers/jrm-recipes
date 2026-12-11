import { fork, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { channel } from 'node:diagnostics_channel';
import {
  closeSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createServer, get } from 'node:http';
import { createConnection, createServer as createTcpServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request } from '@playwright/test';
import { notifyCaptureFailure, ownedDirectory, scenarios } from './sitemap-evidence.mjs';

const [mode, role] = process.argv.slice(2);
const canary = 'sitemap-canary-';
const serverOnly = ['server-cap', 'server-finish', 'server-close', 'server-bytes'].includes(mode);
let ownedChild;
const helpers = [];
const ownedConnections = [];

async function serve() {
  let requests = 0;
  let closedConnections = 0;
  const abortSockets = new WeakSet();
  const raw = ['no-arrival', 'unhandled', 'socket-cap', 'request-cap'].includes(mode);
  const server = raw
    ? createTcpServer((socket) => {
        ownedConnections.push(socket);
        if (ownedConnections.length === 257 && ['socket-cap', 'request-cap'].includes(mode)) {
          process.send({ accepted: 257 });
        }
        if (mode === 'unhandled') {
          socket.once('data', () => {
            if (socket.listenerCount('error') !== 0) {
              throw new Error('Synthetic unhandled error acquired a consumer');
            }
            socket.emit('error', new Error(`${canary}unhandled`));
          });
        } else if (mode === 'no-arrival') {
          socket.once('data', () => socket.resetAndDestroy());
        }
      })
    : createServer((incoming, response) => {
        requests++;
        if (mode === 'server-bytes' && !abortSockets.has(incoming.socket)) {
          abortSockets.add(incoming.socket);
          incoming.socket.once('close', () => process.send({ closed: ++closedConnections }));
        }
        if (mode === 'server-cap' && requests > 1) {
          if (requests === 258) process.send({ received: 257 });
          return;
        }
        if (mode === 'server-close' && requests <= 512) {
          if (!abortSockets.has(incoming.socket)) {
            abortSockets.add(incoming.socket);
            incoming.socket.once('close', () => process.send({ drained: 256 }));
          }
          if (requests % 256 === 0) process.send({ received: 256 });
          return;
        }
        if (mode === 'reset') {
          incoming.socket.resetAndDestroy();
          return;
        }
        response.setHeader('x-synthetic', `${canary}response-header`);
        response.end(`${canary}response-body`);
      });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  if (mode === 'worker-init') {
    process.env.E2E_PORT = String(server.address().port);
    process.env.SITEMAP_EVIDENCE_SCOPE = 'suite';
    process.env.SITEMAP_EVIDENCE = '1';
    await import(new URL('./sitemap-evidence-preload.mjs', import.meta.url).href);
  }
  process.send({ port: server.address().port });
  process.once('message', () => {
    process.send({ requests }, () => {
      if (mode === 'signal') {
        process.kill(process.pid, 'SIGTERM');
        return;
      }
      server.close(() => {
        if (process.connected) process.disconnect();
        process.exitCode = mode === 'process' ? 7 : 0;
      });
      // Raw cap fixtures do not consume input; FIN alone cannot drain paused sockets.
      for (const connection of ownedConnections) connection.destroy();
      if (!raw) server.closeAllConnections();
    });
  });
  process.once('disconnect', () => {
    for (const connection of ownedConnections) connection.destroy();
    if (server.listening) server.close();
  });
}

async function workerInitialization() {
  const root = ownedDirectory(process.env.SITEMAP_EVIDENCE_ROOT);
  const prefix = join(dirname(root), basename(root));
  const config = `${prefix}-config.mjs`;
  const spec = `${prefix}.spec.mjs`;
  const mutant = `${prefix}-preload.mjs`;
  const claim = `${prefix}-claim`;
  const bad = `${prefix}-bad-sink`;
  const report = `${prefix}-results.json`;
  const output = `${prefix}-output`;
  const preload = new URL('./sitemap-evidence-preload.mjs', import.meta.url);
  const source = readFileSync(preload, 'utf8');
  const anchor = 'function install() {';
  if (source.split(anchor).length !== 2) throw new Error('Synthetic preload anchor is not unique');
  const injected = `${anchor}
    if (typeof process.send === 'function' &&
        /(?:^|[\\\\/])workerProcessEntry\\.js$/.test(process.argv[1] ?? '')) {
      let first = false;
      try {
        const fd = claimOpen(${JSON.stringify(claim)}, 'wx');
        claimClose(fd);
        first = true;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      if (first) createWriter(${JSON.stringify(bad)}, 'suite');
    }`;
  writeFileSync(
    mutant,
    "import { openSync as claimOpen, closeSync as claimClose } from 'node:fs';\n" +
      source
        .replace(
          "'./sitemap-evidence.mjs'",
          JSON.stringify(new URL('./sitemap-evidence.mjs', import.meta.url).href),
        )
        .replace(anchor, injected),
    { flag: 'wx' },
  );
  writeFileSync(bad, 'synthetic-not-a-directory', { flag: 'wx' });
  const child = fork(fileURLToPath(import.meta.url), ['worker-init', 'server'], {
    execArgv: [],
    env: { ...process.env, NODE_OPTIONS: '', SITEMAP_EVIDENCE: '0' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  ownedChild = child;
  let diagnosticBytes = 0;
  const consume = (chunk) => {
    diagnosticBytes += chunk.length;
    if (diagnosticBytes > 64 * 1024) child.kill('SIGKILL');
  };
  child.stdout.on('data', consume);
  child.stderr.on('data', consume);
  const exited = once(child, 'exit');
  try {
    const [ready] = await once(child, 'message');
    if (!Number.isInteger(ready.port)) throw new Error('Synthetic companion server is unavailable');
    writeFileSync(
      spec,
      `import { test, expect } from '@playwright/test';
       for (const name of ['first', 'second']) test(name, async ({ request }) => {
         const response = await request.get('/sitemap.xml');
         expect(response.status()).toBe(200);
       });`,
      { flag: 'wx' },
    );
    writeFileSync(
      config,
      `export default {
        testDir: ${JSON.stringify(dirname(root))},
        testMatch: ${JSON.stringify(basename(spec))},
        fullyParallel: true, workers: 2, retries: 0, respectGitIgnore: false,
        outputDir: ${JSON.stringify(output)},
        reporter: [['json', { outputFile: ${JSON.stringify(report)} }]],
        use: { baseURL: 'http://127.0.0.1:${ready.port}' }
      };`,
      { flag: 'wx' },
    );
    if (!process.env.npm_execpath) throw new Error('Run synthetic workers through pnpm');
    const result = spawnSync(
      process.execPath,
      [process.env.npm_execpath, 'exec', 'playwright', 'test', '--config', config],
      {
        env: {
          ...process.env,
          CI: '1',
          SITEMAP_EVIDENCE: '1',
          SITEMAP_EVIDENCE_SCOPE: 'suite',
          E2E_PORT: String(ready.port),
          NODE_OPTIONS: `--import=${pathToFileURL(mutant).href}`,
        },
        maxBuffer: 64 * 1024,
        timeout: 20_000,
      },
    );
    if (result.error || result.signal || result.status !== 0 || !existsSync(claim)) {
      throw new Error('Synthetic two-worker execution did not pass');
    }
    writeFileSync(
      join(root, 'controls.json'),
      JSON.stringify({
        schema: 1,
        results: Object.fromEntries(scenarios.map((name) => [name, 'passed'])),
        fault: null,
      }),
      { flag: 'wx' },
    );
    const received = once(child, 'message');
    child.send('finish');
    const [message] = await received;
    const [childExit, childSignal] = await exited;
    if (message.requests !== 2 || diagnosticBytes > 64 * 1024) {
      throw new Error('Synthetic worker population did not serve both tests within its bounds');
    }
    return { statusCode: 200, errorCode: null, requests: 2, childExit, childSignal };
  } finally {
    for (const file of [config, spec, mutant, claim, bad]) {
      if (existsSync(file)) unlinkSync(file);
    }
    if (existsSync(output)) {
      const lastRun = join(output, '.last-run.json');
      if (existsSync(lastRun)) unlinkSync(lastRun);
      if (!readdirSync(output).length) rmdirSync(output);
    }
  }
}

async function probe() {
  if (mode === 'worker-init') return workerInitialization();
  if (mode === 'closed-stderr') {
    closeSync(2);
    if (notifyCaptureFailure() !== 'notification-unavailable') {
      throw new Error('Synthetic closed notification sink was not detected');
    }
    return { statusCode: 204, errorCode: null, requests: 0, childExit: null, childSignal: null };
  }
  if (mode === 'child-cap') {
    for (let index = 0; index < 65; index++) {
      channel('child_process').publish({ process: new EventEmitter() });
    }
    return { statusCode: null, errorCode: null, requests: 0, childExit: null, childSignal: null };
  }
  if (mode === 'unsupported') {
    channel('http.client.request.created').publish({ request: {} });
    return { statusCode: null, errorCode: null, requests: 0, childExit: null, childSignal: null };
  }
  if (mode === 'unverified') {
    const context = await request.newContext();
    let errorCode = null;
    try {
      await context.get('http://127.0.0.1:1/sitemap.xml');
    } catch (error) {
      if (/\bECONNREFUSED\b/.test(error.message)) errorCode = 'ECONNREFUSED';
      else
        throw new Error('Synthetic unverifiable request did not reach its expected failure', {
          cause: error,
        });
    } finally {
      await context.dispose();
    }
    return { statusCode: null, errorCode, requests: 0, childExit: null, childSignal: null };
  }
  const child = fork(fileURLToPath(import.meta.url), [mode, 'server'], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: serverOnly ? { ...process.env, SITEMAP_EVIDENCE: '1' } : process.env,
  });
  ownedChild = child;
  let diagnosticBytes = 0;
  const consume = (chunk) => {
    diagnosticBytes += chunk.length;
    if (diagnosticBytes > 64 * 1024) child.kill('SIGKILL');
  };
  child.stdout.on('data', consume);
  child.stderr.on('data', consume);
  const exited = once(child, 'exit');
  const [ready] = await once(child, 'message');
  if (!Number.isInteger(ready.port)) throw new Error('Synthetic server did not announce a port');
  process.env.E2E_PORT = String(ready.port);
  if (mode === 'server-bytes') {
    let serverClosed = 0;
    child.on('message', (message) => {
      if (message.closed !== undefined) {
        if (message.closed !== serverClosed + 1)
          throw new Error('Synthetic close acknowledgement differs');
        serverClosed = message.closed;
      }
    });
    const waitForServerClose = async (count) => {
      while (serverClosed < count) await once(child, 'message');
    };
    const client = fork(fileURLToPath(import.meta.url), [mode, 'hot-client'], {
      env: { ...process.env, SITEMAP_EVIDENCE: '1' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    helpers.push(client);
    client.stdout.on('data', consume);
    client.stderr.on('data', consume);
    const clientExit = once(client, 'exit');
    const [started] = await once(client, 'message');
    if (started.ready !== true) throw new Error('Synthetic sentinel client unavailable');
    const sentinel = async () => {
      const received = once(client, 'message');
      client.send('get');
      const [result] = await received;
      if (result.status !== 200) throw new Error('Synthetic sentinel request failed');
    };
    await sentinel();
    await waitForServerClose(1);
    for (let index = 0; index < 740; index++) {
      await new Promise((fulfill, reject) => {
        get(`http://127.0.0.1:${ready.port}/sitemap.xml`, (response) => {
          const socket = response.socket;
          const closed = once(socket, 'close');
          response.resume();
          response.once('end', () => {
            socket.end();
            closed.then(() => {
              if (response.statusCode === 200) fulfill();
              else reject(new Error('Synthetic pressure response failed'));
            }, reject);
          });
        }).once('error', reject);
      });
      await waitForServerClose(index + 2);
    }
    await sentinel();
    await waitForServerClose(742);
    client.send('finish');
    const [clientCode, clientSignal] = await clientExit;
    if (clientCode !== 0 || clientSignal !== null)
      throw new Error('Synthetic sentinel process failed');
    const received = once(child, 'message');
    child.send('finish');
    const [message] = await received;
    const [childExit, childSignal] = await exited;
    if (message.requests !== 742) throw new Error('Synthetic pressure population differs');
    return { statusCode: 200, errorCode: null, requests: message.requests, childExit, childSignal };
  }
  if (serverOnly) {
    const plainGet = () =>
      new Promise((fulfill, reject) => {
        get(`http://127.0.0.1:${ready.port}/sitemap.xml`, (response) => {
          response.resume();
          response.once('end', () => {
            if (response.statusCode !== 200) reject(new Error('Synthetic server response failed'));
            else fulfill();
          });
        }).once('error', reject);
      });
    if (mode === 'server-finish') {
      for (let index = 0; index < 257; index++) await plainGet();
    } else {
      if (mode === 'server-cap') await plainGet();
      const rounds = mode === 'server-close' ? 2 : 1;
      for (let round = 0; round < rounds; round++) {
        const connection = createConnection({ host: '127.0.0.1', port: ready.port });
        ownedConnections.push(connection);
        await once(connection, 'connect');
        const received = once(child, 'message');
        const count = mode === 'server-cap' ? 257 : 256;
        connection.write('GET /sitemap.xml HTTP/1.1\r\nHost: localhost\r\n\r\n'.repeat(count));
        const [acknowledgement] = await received;
        if (acknowledgement.received !== count) {
          throw new Error('Synthetic server outstanding population was not received');
        }
        if (mode === 'server-close') {
          const drained = once(child, 'message');
          connection.destroy();
          const [acknowledgement] = await drained;
          if (acknowledgement.drained !== 256) {
            throw new Error('Synthetic aborted-response population was not closed');
          }
        } else {
          connection.destroy();
        }
      }
      if (mode === 'server-close') {
        await plainGet();
      }
    }
    const report = once(child, 'message');
    child.send('finish');
    const [message] = await report;
    const [childExit, childSignal] = await exited;
    return { statusCode: 200, errorCode: null, requests: message.requests, childExit, childSignal };
  }
  if (['socket-cap', 'request-cap'].includes(mode)) {
    let unexpectedError = false;
    const accepted = once(child, 'message');
    await Promise.all(
      Array.from({ length: 257 }, () => {
        if (mode === 'socket-cap') {
          const connection = createConnection({ host: '127.0.0.1', port: ready.port });
          ownedConnections.push(connection);
          return once(connection, 'connect');
        }
        const outgoing = get(`http://127.0.0.1:${ready.port}/sitemap.xml`);
        ownedConnections.push(outgoing);
        outgoing.on('error', (error) => {
          unexpectedError ||= error.code !== 'ECONNRESET';
        });
        return new Promise((fulfill) =>
          outgoing.once('socket', (socket) => {
            if (socket.connecting) socket.once('connect', fulfill);
            else fulfill();
          }),
        );
      }),
    );
    const [acknowledgement] = await accepted;
    if (acknowledgement.accepted !== 257) {
      throw new Error('Synthetic capacity population was not accepted');
    }
    for (const connection of ownedConnections) connection.destroy();
    const report = once(child, 'message');
    child.send('finish');
    await report;
    const [childExit, childSignal] = await exited;
    if (unexpectedError) throw new Error('Unexpected synthetic request-cap failure');
    return { statusCode: null, errorCode: null, requests: 0, childExit, childSignal };
  }
  const context = await request.newContext({ baseURL: `http://127.0.0.1:${ready.port}` });
  let statusCode = null;
  let errorCode = null;
  try {
    const count = mode === 'reuse' ? 2 : 1;
    for (let index = 0; index < count; index++) {
      const response = await context.get('/sitemap.xml', {
        headers: {
          'x-synthetic': `${canary}request-header`,
          cookie: `synthetic=${canary}cookie`,
        },
      });
      statusCode = response.status();
    }
    if (mode === 'privacy') {
      await context.get(`/sitemap.xml?synthetic=${canary}query`);
      await context.get(
        `http://${canary}username:${canary}password@127.0.0.1:${ready.port}/other#${canary}fragment`,
      );
    }
  } catch (error) {
    if (/\bECONNRESET\b|socket hang up/.test(error.message)) errorCode = 'ECONNRESET';
    else throw new Error('Synthetic reset did not reach its expected failure', { cause: error });
  } finally {
    for (const connection of ownedConnections) connection.destroy();
    await context.dispose();
  }
  let requests = 0;
  if (mode !== 'unhandled') {
    const report = once(child, 'message');
    child.send('finish');
    const [message] = await report;
    requests = message.requests;
  }
  const [childExit, childSignal] = await exited;
  if (diagnosticBytes > 64 * 1024) throw new Error('Synthetic child output exceeded its bound');
  return { statusCode, errorCode, requests, childExit, childSignal };
}

async function hotClient() {
  process.send({ ready: true });
  while (true) {
    const [message] = await once(process, 'message');
    if (message === 'finish') {
      process.disconnect();
      return;
    }
    if (message !== 'get') throw new Error('Invalid synthetic sentinel command');
    const context = await request.newContext();
    let status;
    try {
      const response = await context.get(`http://127.0.0.1:${process.env.E2E_PORT}/sitemap.xml`);
      status = response.status();
    } finally {
      await context.dispose();
    }
    process.send({ status });
  }
}

if (role === 'server') {
  await serve();
} else if (role === 'hot-client') {
  await hotClient();
} else {
  try {
    console.log(JSON.stringify(await probe()));
  } catch {
    console.error('Sitemap synthetic control failed.');
    process.exitCode = 1;
  } finally {
    if (ownedChild && ownedChild.exitCode === null && ownedChild.signalCode === null) {
      ownedChild.kill('SIGKILL');
    }
    for (const helper of helpers) {
      if (helper.exitCode === null && helper.signalCode === null) helper.kill('SIGKILL');
    }
  }
}
