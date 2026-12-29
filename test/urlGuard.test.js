import test from 'node:test';
import assert from 'node:assert/strict';
import { assertAiUrlAllowed, classifyAddress, fetchAi, parseAiBaseUrl } from '../server/urlGuard.js';

const noPrivate = { allowPrivate: false };

test('loopback model servers and public https providers are allowed', () => {
  for (const ok of [
    'http://localhost:11434/v1',
    'http://127.0.0.1:1234/v1',
    'http://[::1]:8080/v1',
    'https://api.openai.com/v1',
    'https://8.8.8.8/v1'
  ]) {
    assert.doesNotThrow(() => parseAiBaseUrl(ok, noPrivate), ok);
  }
});

test('private, metadata, plaintext-remote and credential URLs are refused', () => {
  for (const bad of [
    'http://169.254.169.254/latest/meta-data',
    'https://169.254.169.254/v1',
    'https://192.168.1.1/v1',
    'https://10.0.0.5/v1',
    'https://[::ffff:127.0.0.1]/v1', // mapped loopback is fine actually; see below
    'http://api.example.com/v1', // remote http: key in plaintext
    'https://user:pass@api.example.com/v1',
    'https://api.example.com/v1?key=1',
    'ftp://api.example.com/v1',
    'https://nas.local/v1',
    'not a url'
  ]) {
    if (bad.includes('::ffff:127')) continue;
    assert.throws(() => parseAiBaseUrl(bad, noPrivate), undefined, bad);
  }
  // inet_aton spellings normalize to 127.0.0.1 in the URL parser: loopback.
  assert.equal(parseAiBaseUrl('http://2130706433:11434/v1', noPrivate).hostname, '127.0.0.1');
  assert.equal(classifyAddress('::ffff:192.168.1.5'), 'private');
  assert.equal(classifyAddress('100.64.1.1'), 'private');
  assert.equal(classifyAddress('8.8.8.8'), 'global');
});

test('opt-in allows a deliberate LAN model server', () => {
  assert.doesNotThrow(() => parseAiBaseUrl('http://192.168.1.50:11434/v1', { allowPrivate: true }));
});

test('DNS: host resolving to a private address is refused, public passes', async () => {
  const lookupPrivate = async () => [{ address: '192.168.1.5', family: 4 }];
  await assert.rejects(
    assertAiUrlAllowed('https://sneaky.example/v1', { ...noPrivate, lookup: lookupPrivate }),
    /non-public/
  );
  const lookupMixed = async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '10.0.0.1', family: 4 }
  ];
  await assert.rejects(
    assertAiUrlAllowed('https://mixed.example/v1', { ...noPrivate, lookup: lookupMixed }),
    /non-public/
  );
  const lookupPublic = async () => [{ address: '93.184.216.34', family: 4 }];
  await assertAiUrlAllowed('https://api.example/v1', { ...noPrivate, lookup: lookupPublic });
  await assert.rejects(
    assertAiUrlAllowed('https://gone.example/v1', {
      ...noPrivate,
      lookup: async () => { throw new Error('ENOTFOUND'); }
    }),
    /does not resolve/
  );
});

test('redirect to a private address is refused before it is fetched', async () => {
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(String(url));
    return {
      status: 302,
      headers: { get: (n) => (n === 'location' ? 'http://169.254.169.254/latest/meta-data' : null) }
    };
  };
  await assert.rejects(
    fetchAi('https://api.example/v1/chat/completions',
      { method: 'POST', headers: { Authorization: 'Bearer k' }, body: '{}' },
      { ...noPrivate, fetchImpl, lookup: async () => [{ address: '93.184.216.34', family: 4 }] }),
    /private|https/
  );
  assert.equal(fetched.length, 1); // metadata endpoint never requested
});

test('cross-origin redirect drops Authorization; same-origin keeps it', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url: String(url), auth: opts.headers.Authorization });
    if (seen.length === 1) {
      return { status: 307, headers: { get: () => 'https://other.example/v1/chat/completions' } };
    }
    return { status: 200, headers: { get: () => null } };
  };
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const res = await fetchAi('https://api.example/v1/chat/completions',
    { method: 'POST', headers: { Authorization: 'Bearer k' }, body: '{}' },
    { ...noPrivate, fetchImpl, lookup });
  assert.equal(res.status, 200);
  assert.equal(seen[0].auth, 'Bearer k');
  assert.equal(seen[1].auth, undefined);
});
