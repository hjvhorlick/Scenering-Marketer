import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';

let child, base;
const fakeKey = 'test-only-not-a-real-api-key';

before(async () => {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const env = { ...process.env, PORT: String(port) };
  delete env.GEMINI_API_KEY;
  delete env.API_KEY;
  child = spawn(process.execPath, ['server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  base = `http://127.0.0.1:${port}`;
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server did not start')), 10000);
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`Server exited early: ${code}`)));
    child.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('listening')) { clearTimeout(timeout); resolve(); }
    });
  });
});

after(() => { if (child) child.kill(); });

async function post(headers = {}) {
  return fetch(`${base}/api/social/generate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}',
  });
}

test('a key from settings is accepted per request and not retained', async () => {
  let response = await post();
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /Settings/);
  response = await post({ 'X-Gemini-Api-Key': fakeKey });
  assert.equal(response.status, 400); // Empty video data; no external API call is made.
  assert.match((await response.json()).error, /Video title/);
  response = await post();
  assert.equal(response.status, 503);
  assert.ok(!(await response.text()).includes(fakeKey));
});

test('extension preflight permits the key header', async () => {
  const response = await fetch(`${base}/api/social/generate`, {
    method: 'OPTIONS',
    headers: { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(response.status, 204);
  assert.match(response.headers.get('access-control-allow-headers'), /x-gemini-api-key/i);
});
