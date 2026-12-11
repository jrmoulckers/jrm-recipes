import { subscribe } from 'node:diagnostics_channel';
import { errorMonitor } from 'node:events';
import {
  clock,
  createWriter,
  errorCode,
  fault,
  limits,
  notifyCaptureFailure,
  ownedDirectory,
} from './sitemap-evidence.mjs';

function install() {
  const writer = createWriter(
    ownedDirectory(process.env.SITEMAP_EVIDENCE_ROOT),
    process.env.SITEMAP_EVIDENCE_SCOPE ?? 'suite',
  );
  const scope = process.env.SITEMAP_EVIDENCE_SCOPE ?? 'suite';
  let boundPort = null;
  const servicePort = () => {
    const configured = Number(process.env.E2E_PORT ?? 3000);
    return configured === 0 && scope !== 'suite' ? boundPort : configured;
  };
  const configured = Number(process.env.E2E_PORT ?? 3000);
  if (
    !Number.isInteger(configured) ||
    configured < (scope === 'suite' ? 1 : 0) ||
    configured > 65535
  ) {
    writer.fail('invalid');
    return;
  }
  const requests = new WeakMap();
  const sockets = new WeakMap();
  let nextRequest = 0;
  let nextSocket = 0;
  let activeRequests = 0;
  let activeSockets = 0;
  let activeChildren = 0;
  const emit = (kind, fields, observed) => writer.append(kind, fields, false, observed);
  const guard =
    (callback) =>
    (...args) => {
      if (writer.failed) return;
      try {
        callback(...args);
      } catch (error) {
        writer.fail(error.evidenceCode ?? 'capture-failed', error.hitLimit ?? null);
      }
    };
  const channel = (name, callback) =>
    subscribe(
      name,
      guard((message) => {
        const required =
          name === 'child_process'
            ? ['process']
            : name.includes('listen')
              ? ['server']
              : name === 'net.server.socket'
                ? ['socket']
                : name === 'http.server.request.start'
                  ? ['request', 'response', 'socket']
                  : name.includes('response')
                    ? ['request', 'response']
                    : ['request'];
        if (!message || required.some((key) => !message[key] || typeof message[key] !== 'object')) {
          throw fault('unsupported');
        }
        callback(message);
      }),
    );
  const addressFamily = (address) => {
    if (address === '127.0.0.1' || address === '::ffff:127.0.0.1') return 'ipv4';
    if (address === '::1') return 'ipv6';
    return null;
  };
  function trackSocket(socket, side) {
    const existing = sockets.get(socket);
    if (existing) return existing;
    const family = addressFamily(socket.remoteAddress);
    if (
      !family ||
      (side === 'client' ? socket.remotePort : socket.localPort) !== servicePort() ||
      !Number.isInteger(socket.localPort) ||
      !Number.isInteger(socket.remotePort)
    )
      return null;
    if (activeSockets >= limits.sockets) throw fault('truncated', 'sockets');
    activeSockets++;
    const state = { socketId: ++nextSocket, ordinal: 0, pending: new Set() };
    sockets.set(socket, state);
    emit('socket-open', {
      socketId: state.socketId,
      side,
      family,
      servicePort: servicePort(),
      clientPort: side === 'client' ? socket.localPort : socket.remotePort,
    });
    socket.once(
      'end',
      guard(() => emit('socket-end', { socketId: state.socketId })),
    );
    socket.once(
      'close',
      guard((hadError) => {
        for (const release of state.pending) release();
        activeSockets--;
        emit('socket-close', { socketId: state.socketId, hadError });
      }),
    );
    socket.on(
      errorMonitor,
      guard((error) =>
        emit('socket-error', { socketId: state.socketId, errorCode: errorCode(error) }),
      ),
    );
    return state;
  }
  writer.append('process-start', { node: process.versions.node.split('.').map(Number) });
  process.once('exit', (exitCode) => {
    try {
      writer.append('process-exit', { exitCode });
      writer.close();
    } catch {
      writer.fail('capture-failed');
    }
  });
  channel('tracing:net.server.listen:asyncEnd', ({ server }) => {
    const address = server.address();
    if (address && typeof address === 'object') {
      if (configured === 0 && scope !== 'suite') boundPort = address.port;
      if (address.port === servicePort()) emit('listening', { servicePort: servicePort() });
    }
  });
  channel('net.server.socket', ({ socket }) => trackSocket(socket, 'server'));
  channel('http.client.request.created', ({ request }) => {
    if (['method', 'path', 'protocol', 'host'].some((key) => typeof request[key] !== 'string')) {
      throw fault('unsupported');
    }
    if (
      request.method !== 'GET' ||
      request.path !== '/sitemap.xml' ||
      request.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '::1', '[::1]'].includes(request.host)
    )
      return;
    if (activeRequests >= limits.requests) throw fault('truncated', 'requests');
    activeRequests++;
    const state = { requestId: ++nextRequest, eligibility: 'pending', pending: [] };
    requests.set(request, state);
    const record = (kind, fields = {}) => {
      if (state.eligibility === 'yes') emit(kind, { requestId: state.requestId, ...fields });
      else if (state.eligibility === 'pending') {
        if (state.pending.length >= 16) throw fault('truncated', 'pending');
        state.pending.push([kind, fields, clock()]);
      }
    };
    state.record = record;
    record('request-created');
    request.once(
      'socket',
      guard((socket) => {
        const assigned = guard(() => {
          const tracked = trackSocket(socket, 'client');
          if (!tracked) {
            state.eligibility = 'no';
            state.pending = [];
            return;
          }
          state.eligibility = 'yes';
          for (const [kind, fields, observed] of state.pending) {
            emit(kind, { requestId: state.requestId, ...fields }, observed);
          }
          state.pending = [];
          emit('request-socket', {
            requestId: state.requestId,
            socketId: tracked.socketId,
            sitemapOrdinal: ++tracked.ordinal,
            reusedSocket: typeof request.reusedSocket === 'boolean' ? request.reusedSocket : null,
          });
        });
        if (socket.connecting) socket.once('connect', assigned);
        else assigned();
      }),
    );
    request.once(
      'finish',
      guard(() => record('request-finish')),
    );
    request.once(
      'close',
      guard(() => {
        activeRequests--;
        record('request-close');
        if (state.eligibility === 'pending') writer.fail('target-unverified');
      }),
    );
  });
  channel('http.client.request.start', ({ request }) => {
    const state = requests.get(request);
    state?.record('request-start');
  });
  channel('http.client.request.error', ({ request, error }) => {
    const state = requests.get(request);
    state?.record('request-error', { errorCode: errorCode(error) });
  });
  channel('http.client.response.finish', ({ request, response }) => {
    const state = requests.get(request);
    if (state?.eligibility !== 'yes') return;
    emit('client-response', { requestId: state.requestId, statusCode: response.statusCode });
    response.once(
      'end',
      guard(() =>
        emit('response-end', { requestId: state.requestId, complete: response.complete }),
      ),
    );
    response.once(
      'close',
      guard(() =>
        emit('response-close', { requestId: state.requestId, complete: response.complete }),
      ),
    );
  });
  channel('http.server.request.start', ({ request, response, socket }) => {
    if (request.method !== 'GET' || request.url !== '/sitemap.xml') return;
    const tracked = trackSocket(socket, 'server');
    if (!tracked) return;
    if (activeRequests >= limits.requests) throw fault('truncated', 'requests');
    activeRequests++;
    const state = { requestId: ++nextRequest, active: true };
    state.release = () => {
      if (!state.active) return;
      state.active = false;
      activeRequests--;
      tracked.pending.delete(state.release);
    };
    tracked.pending.add(state.release);
    requests.set(request, state);
    response.once('finish', guard(state.release));
    response.once('close', guard(state.release));
    emit('server-request', {
      requestId: state.requestId,
      socketId: tracked.socketId,
      sitemapOrdinal: ++tracked.ordinal,
    });
  });
  channel('http.server.response.finish', ({ request, response }) => {
    const state = requests.get(request);
    if (state) {
      state.release();
      emit('server-response', { requestId: state.requestId, statusCode: response.statusCode });
    }
  });
  channel('child_process', ({ process: child }) => {
    if (activeChildren >= limits.children) throw fault('truncated', 'children');
    activeChildren++;
    child.once(
      'spawn',
      guard(() => emit('child-start', { childPid: child.pid })),
    );
    child.once(
      'exit',
      guard((exitCode, signal) =>
        emit('child-exit', {
          childPid: child.pid,
          exitCode,
          signal:
            signal === null || ['SIGINT', 'SIGTERM', 'SIGKILL'].includes(signal) ? signal : 'other',
        }),
      ),
    );
    child.once(
      'close',
      guard(() => {
        activeChildren--;
      }),
    );
    child.on(
      errorMonitor,
      guard(() => writer.fail('capture-failed')),
    );
  });
  emit('process-ready');
}

if (process.env.SITEMAP_EVIDENCE === '1') {
  try {
    install();
  } catch {
    notifyCaptureFailure();
  }
}
