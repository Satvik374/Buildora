import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import WebSocket from 'ws';
import {
  assertBindAllowed,
  evaluateAccess,
  isAllowedCorsOrigin,
  isLoopbackAddress,
  isUiOrigin,
  parseUiPorts,
  isLoopbackHostname
} from '../server/accessControl.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('loopback detection', () => {
  for (const ok of ['127.0.0.1', '127.5.0.9', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isLoopbackAddress(ok), true, ok);
  }
  for (const bad of ['192.168.1.5', '10.0.0.2', '::ffff:192.168.1.5', '', undefined]) {
    assert.equal(isLoopbackAddress(bad), false, String(bad));
  }
  assert.equal(isLoopbackHostname('localhost'), true);
  assert.equal(isLoopbackHostname('[::1]'), true);
  assert.equal(isLoopbackHostname('evil.example'), false);
  assert.equal(isLoopbackHostname('127.0.0.1.evil.example'), false);
});

test('default mode: loopback only, no cross-site, no DNS rebinding', () => {
  const base = { remoteAddress: '127.0.0.1', headers: { host: 'localhost:3001' } };
  assert.equal(evaluateAccess(base).allowed, true);
  assert.equal(evaluateAccess({ ...base, headers: { ...base.headers, origin: 'http://localhost:5174' } }).allowed, true);
  // Drive-by website: fetch and WebSocket both carry its Origin.
  assert.equal(evaluateAccess({ ...base, headers: { ...base.headers, origin: 'https://evil.example' } }).allowed, false);
  assert.equal(evaluateAccess({ ...base, headers: { ...base.headers, 'sec-fetch-site': 'cross-site' } }).allowed, false);
  // DNS rebinding: peer is loopback but Host is the attacker's name.
  assert.equal(evaluateAccess({ ...base, headers: { host: 'evil.example' } }).allowed, false);
  // LAN peer without a token.
  assert.equal(evaluateAccess({ remoteAddress: '192.168.1.5', headers: { host: '192.168.1.5:3001' } }).allowed, false);
});

test('token mode: token required, any transport', () => {
  const opts = { remoteAddress: '192.168.1.5', headers: { host: '192.168.1.5:3001' }, token: 's3cret' };
  assert.equal(evaluateAccess(opts).status, 401);
  assert.equal(evaluateAccess({ ...opts, headers: { ...opts.headers, 'x-buildora-token': 'wrong' } }).allowed, false);
  assert.equal(evaluateAccess({ ...opts, headers: { ...opts.headers, 'x-buildora-token': 's3cret' } }).allowed, true);
  assert.equal(evaluateAccess({ ...opts, headers: { ...opts.headers, authorization: 'Bearer s3cret' } }).allowed, true);
  assert.equal(evaluateAccess({ ...opts, url: '/ws?token=s3cret' }).allowed, true);
});

test('CORS reflects loopback origins only', () => {
  assert.equal(isAllowedCorsOrigin(undefined), true);
  assert.equal(isAllowedCorsOrigin('http://localhost:5174'), true);
  assert.equal(isAllowedCorsOrigin('https://evil.example'), false);
});

// The generated project's preview runs untrusted code on localhost:5173.
// "Loopback origin" alone let that code (and any other local web app) call
// the file/terminal APIs and open the shell WebSocket; only the Buildora
// UI's own origins may do that.
test('preview and other local-app origins are not the UI', () => {
  const base = { remoteAddress: '127.0.0.1', headers: { host: '127.0.0.1:3001' }, serverPort: 3001 };
  for (const origin of ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:8080', 'http://localhost']) {
    assert.equal(evaluateAccess({ ...base, headers: { ...base.headers, origin } }).allowed, false, origin);
    assert.equal(isAllowedCorsOrigin(origin, { serverPort: 3001 }), false, origin);
  }
  // The UI itself: dev server, production same-origin, configured extra port.
  for (const origin of ['http://localhost:5174', 'http://127.0.0.1:3001', 'http://localhost:3001']) {
    assert.equal(evaluateAccess({ ...base, headers: { ...base.headers, origin } }).allowed, true, origin);
  }
  assert.equal(isUiOrigin('http://localhost:5180', { uiPorts: parseUiPorts('5180, junk, 70000') }), true);
  assert.deepEqual(parseUiPorts('5180, junk, 70000, -1'), [5180]);
  // No Origin (curl / local tools) is unchanged.
  assert.equal(evaluateAccess(base).allowed, true);
  // Token mode: same-origin LAN UI with token works; preview origin is
  // refused even presenting the token.
  const lan = { remoteAddress: '192.168.1.5', token: 's3cret', serverPort: 3001 };
  assert.equal(evaluateAccess({ ...lan, headers: { host: '192.168.1.5:3001', origin: 'http://192.168.1.5:3001', 'x-buildora-token': 's3cret' } }).allowed, true);
  assert.equal(evaluateAccess({ ...lan, headers: { host: '192.168.1.5:3001', origin: 'http://localhost:5173', 'x-buildora-token': 's3cret' } }).allowed, false);
});

test('bind guard refuses network exposure without token or opt-in', () => {
  assert.doesNotThrow(() => assertBindAllowed('127.0.0.1', {}));
  assert.doesNotThrow(() => assertBindAllowed('0.0.0.0', { token: 'x' }));
  assert.doesNotThrow(() => assertBindAllowed('0.0.0.0', { allowRemote: true }));
  assert.throws(() => assertBindAllowed('0.0.0.0', {}), /Refusing to bind/);
});

// --- Integration: real server process ---

function startServer(env) {
  return new Promise((resolve, reject) => {
    const port = 3400 + Math.floor(Math.random() * 400);
    const proc = spawn(process.execPath, ['server/index.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(port), ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    const timer = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15000);
    proc.stdout.on('data', d => {
      out += d;
      if (out.includes('Buildora Server running')) {
        clearTimeout(timer);
        resolve({ proc, port });
      }
    });
    proc.stderr.on('data', d => { out += d; });
    proc.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`server exited ${code}: ${out}`));
    });
  });
}

function wsConnect(port, { origin, query = '' } = {}) {
  return new Promise(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${query}`, origin ? { origin } : {});
    ws.on('open', () => { ws.close(); resolve(true); });
    ws.on('error', () => resolve(false));
    setTimeout(() => { try { ws.close(); } catch { /* already closed */ } resolve(false); }, 5000);
  });
}

test('integration: default mode blocks cross-site API and WS, allows loopback', async () => {
  const { proc, port } = await startServer({});
  try {
    const evil = await fetch(`http://127.0.0.1:${port}/api/settings`, {
      headers: { Origin: 'https://evil.example' }
    });
    assert.equal(evil.status, 403);
    assert.notEqual(evil.headers.get('access-control-allow-origin'), '*');

    const local = await fetch(`http://127.0.0.1:${port}/api/settings`, {
      headers: { Origin: 'http://localhost:5174' }
    });
    assert.equal(local.status, 200);
    assert.equal(local.headers.get('access-control-allow-origin'), 'http://localhost:5174');

    // fetch() refuses to set Host, so use a raw request for the rebinding case.
    const { default: http } = await import('http');
    const reboundStatus = await new Promise((resolve, reject) => {
      const req = http.get(
        { host: '127.0.0.1', port, path: '/api/settings', headers: { Host: 'evil.example' } },
        res => { res.resume(); resolve(res.statusCode); }
      );
      req.on('error', reject);
    });
    assert.equal(reboundStatus, 403);

    assert.equal(await wsConnect(port, { origin: 'https://evil.example' }), false);
    assert.equal(await wsConnect(port, { origin: 'http://localhost:5174' }), true);

    // Generated-project preview origin (5173): untrusted local code must
    // not reach the API or the shell WebSocket.
    const preview = await fetch(`http://127.0.0.1:${port}/api/settings`, {
      headers: { Origin: 'http://localhost:5173' }
    });
    assert.equal(preview.status, 403);
    assert.equal(preview.headers.get('access-control-allow-origin'), null);
    assert.equal(await wsConnect(port, { origin: 'http://localhost:5173' }), false);
  } finally {
    proc.kill();
  }
});

test('integration: token mode requires the token for API and WS', async () => {
  const { proc, port } = await startServer({ BUILDORA_ACCESS_TOKEN: 'test-token' });
  try {
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/settings`)).status, 401);
    const ok = await fetch(`http://127.0.0.1:${port}/api/settings`, {
      headers: { 'X-Buildora-Token': 'test-token' }
    });
    assert.equal(ok.status, 200);
    assert.equal(await wsConnect(port, {}), false);
    assert.equal(await wsConnect(port, { query: '?token=test-token' }), true);
  } finally {
    proc.kill();
  }
});

test('integration: HOST=0.0.0.0 without token refuses to start', async () => {
  const proc = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: '3999', HOST: '0.0.0.0' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  proc.stdout.on('data', d => { out += d; });
  proc.stderr.on('data', d => { out += d; });
  const code = await new Promise(resolve => proc.on('exit', resolve));
  assert.notEqual(code, 0);
  assert.match(out, /Refusing to bind/);
});
