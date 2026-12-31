import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

test('development server routes API requests before the HTML fallback', { timeout: 30000 }, async () => {
  const child = spawn(process.execPath, ['scripts/dev.mjs'], {
    env: { ...process.env, PORT: '5198' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit').catch(() => []);
  let timer, log = '';
  child.stderr.on('data', data => { log = (log + data).slice(-2000); });
  try {
    await new Promise((resolve, reject) => {
      let output = '';
      timer = setTimeout(() => reject(Error('Dev server did not start. ' + log)), 15000);
      child.stdout.on('data', chunk => {
        output = (output + chunk).slice(-2048);
        if (output.replace(/\x1b\[[0-9;]*m/g, '').includes('Local:')) resolve();
      });
      child.once('error', reject);
      child.once('exit', code => reject(Error('Dev server exited with ' + code + '. ' + log)));
    });
    const response = await fetch('http://127.0.0.1:5198/api/not-a-route', {
      signal: AbortSignal.timeout(7000), headers: { connection: 'close' },
    });
    assert.equal(response.status, 404);
    assert.match(response.headers.get('content-type'), /application\/json/);
    assert.equal((await response.json()).error, 'Unknown API route');
  } finally {
    clearTimeout(timer);
    child.kill();
    await Promise.race([exited, delay(2000, undefined, { ref: false })]);
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    child.stdout.destroy();
    child.stderr.destroy();
    await exited;
  }
});
