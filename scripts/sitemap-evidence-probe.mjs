import { fork } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { channel } from 'node:diagnostics_channel';
import { closeSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { createConnection, createServer as createTcpServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { request } from '@playwright/test';
import { notifyCaptureFailure } from './sitemap-evidence.mjs';

const [mode, role] = process.argv.slice(2);
const canary = 'sitemap-canary-';
const serverOnly = ['server-cap', 'server-finish', 'server-close'].includes(mode);
let ownedChild;
const ownedConnections = [];

async function serve() {
  let requests = 0;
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

async function probe() {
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
