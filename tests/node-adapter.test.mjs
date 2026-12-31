import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { handleNodeRequest } from '../server/node-adapter.js';

test('a closed local HTTP connection cancels its server-side request', { timeout: 15000 }, async () => {
  const { promise: active, resolve: entered } = Promise.withResolvers();
  const { promise: aborted, resolve: cancelled } = Promise.withResolvers();
  const server = http.createServer((req, res) => handleNodeRequest(req, res, request => {
    entered();
    return new Promise((_, reject) => request.signal.addEventListener('abort', () => {
      cancelled();
      reject(request.signal.reason);
    }, { once: true }));
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const controller = new AbortController();
  const deadline = AbortSignal.timeout(8000);
  const timeout = new Promise((_, reject) => deadline.addEventListener('abort',
    () => reject(Error('HTTP cancellation timed out')), { once: true }));
  try {
    const pending = fetch('http://127.0.0.1:' + server.address().port, { signal: controller.signal });
    await Promise.race([active, timeout, pending.then(() => { throw Error('Unexpected HTTP response'); })]);
    controller.abort();
    await Promise.race([assert.rejects(pending, { name: 'AbortError' }), timeout]);
    await Promise.race([aborted, timeout]);
  } finally {
    controller.abort();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
