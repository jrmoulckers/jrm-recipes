import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { request } from '@playwright/test';

const [mode, role] = process.argv.slice(2);
const canary = 'sitemap-canary-';
let ownedChild;

async function serve() {
  let requests = 0;
  const raw = ['no-arrival', 'unhandled'].includes(mode);
  const server = raw
    ? createTcpServer((socket) => {
        if (mode === 'unhandled') {
          setImmediate(() => {
            socket.removeAllListeners('error');
            socket.emit('error', new Error(`${canary}unhandled`));
          });
        } else {
          socket.once('data', () => socket.resetAndDestroy());
        }
      })
    : createServer((incoming, response) => {
        requests++;
        if (mode === 'reset') {
          incoming.socket.resetAndDestroy();
          return;
        }
        response.setHeader('x-synthetic', `${canary}response-header`);
        response.end(`${canary}response-body`);
      });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  process.send({ port: server.address().port });
  process.once('message', () => {
    process.send({ requests }, () => {
      if (mode === 'signal') {
        process.kill(process.pid, 'SIGTERM');
        return;
      }
      server.close(() => {
        process.disconnect();
        process.exitCode = mode === 'process' ? 7 : 0;
      });
      if (!raw) server.closeAllConnections();
    });
  });
}

async function probe() {
  if (mode === 'unverified') {
    const context = await request.newContext();
    let errorCode = null;
    try {
      await context.get('http://127.0.0.1:1/sitemap.xml');
    } catch (error) {
      if (/\bECONNREFUSED\b/.test(error.message)) errorCode = 'ECONNREFUSED';
      else throw new Error('Synthetic unverifiable request did not reach its expected failure');
    } finally {
      await context.dispose();
    }
    return { statusCode: null, errorCode, requests: 0, childExit: null, childSignal: null };
  }
  const child = fork(fileURLToPath(import.meta.url), [mode, 'server'], {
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
  const [ready] = await once(child, 'message');
  if (!Number.isInteger(ready.port)) throw new Error('Synthetic server did not announce a port');
  process.env.E2E_PORT = String(ready.port);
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
    else throw new Error('Synthetic reset did not reach its expected failure');
  } finally {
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

if (role === 'server') {
  await serve();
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
  }
}
