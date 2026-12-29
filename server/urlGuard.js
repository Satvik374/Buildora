// SSRF guard for AI provider base URLs.
//
// Buildora sends the stored AI API key (Authorization: Bearer ...) to
// whatever base URL is configured, and /api/test-connection fetches a
// caller-supplied URL server-side. Without a guard, a base URL pointing at
// a LAN service, a router admin page, or a cloud metadata endpoint turns
// the backend into an SSRF oracle that also leaks the key, and a redirect
// from a public URL can bounce the request somewhere private.
//
// Rules (fail closed, explicit opt-in):
// - http/https only; no embedded credentials, query string, or fragment.
// - Loopback stays allowed over http so local model servers keep working
//   (Ollama/LM Studio on http://localhost:11434/v1 etc).
// - Remote endpoints must be https (the key must not travel plaintext) and
//   every address the host resolves to must be globally routable.
// - Private/reserved/metadata addresses and remote http require
//   BUILDORA_ALLOW_PRIVATE_AI_URL=true (deliberate LAN model server).
// - Redirects are followed manually (max 5), each hop re-checked, and the
//   Authorization header is dropped when the origin changes.
//
// Residual risk: DNS-rebinding TOCTOU — the guard resolves the host, then
// fetch resolves it again. Closing that needs connection pinning.

import dns from 'dns/promises';
import net from 'net';

export function allowPrivateAiUrl(env = process.env) {
  return env.BUILDORA_ALLOW_PRIVATE_AI_URL === 'true';
}

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

function inRange(ipInt, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipInt & mask) === (ipv4ToInt(base) & mask);
}

// Returns 'loopback' | 'private' | 'global' for an IP literal.
export function classifyAddress(address) {
  let ip = String(address || '').trim().toLowerCase();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7); // v4-mapped IPv6
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    if (inRange(n, '127.0.0.0', 8)) return 'loopback';
    const privates = [
      ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10],
      ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
      ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
      ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
      ['224.0.0.0', 4], ['240.0.0.0', 4]
    ];
    return privates.some(([base, bits]) => inRange(n, base, bits)) ? 'private' : 'global';
  }
  if (net.isIPv6(ip)) {
    if (ip === '::1' || ip === '::') return 'loopback';
    if (/^fe[89ab]/.test(ip) || /^f[cd]/.test(ip) || ip.startsWith('ff')) return 'private';
    if (ip.startsWith('2001:db8')) return 'private';
    return 'global';
  }
  return 'private'; // unparseable: fail closed
}

function isLoopbackHostname(hostname) {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost');
}

// Synchronous shape checks. Returns a URL. Throws with a user-facing reason.
export function parseAiBaseUrl(value, { allowPrivate = allowPrivateAiUrl(), allowQuery = false } = {}) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid AI base URL: ${raw || '(empty)'}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('AI base URL must start with http:// or https://');
  }
  if (url.username || url.password) {
    throw new Error('AI base URL must not contain embedded credentials; use the API key field');
  }
  if (!allowQuery && (url.search || url.hash)) {
    throw new Error('AI base URL must not contain a query string or fragment');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const loopback = isLoopbackHostname(hostname) ||
    (net.isIP(hostname) && classifyAddress(hostname) === 'loopback');
  if (!allowPrivate && !loopback) {
    if (net.isIP(hostname) && classifyAddress(hostname) === 'private') {
      throw new Error(
        'AI base URL points at a private/reserved address. ' +
        'Set BUILDORA_ALLOW_PRIVATE_AI_URL=true for a deliberate LAN model server.'
      );
    }
    if (url.protocol === 'http:') {
      throw new Error(
        'Remote AI base URLs must use https:// (the API key must not travel in plaintext). ' +
        'Set BUILDORA_ALLOW_PRIVATE_AI_URL=true to override for a trusted LAN server.'
      );
    }
    if (hostname.endsWith('.local') || hostname.endsWith('.internal')) {
      throw new Error(
        'AI base URL points at a local-network name. ' +
        'Set BUILDORA_ALLOW_PRIVATE_AI_URL=true for a deliberate LAN model server.'
      );
    }
  }
  return url;
}

// Full check including DNS: every resolved address must be loopback (for a
// loopback name) or globally routable. Unresolvable hosts fail closed.
export async function assertAiUrlAllowed(url, { allowPrivate = allowPrivateAiUrl(), lookup } = {}) {
  const parsed = url instanceof URL ? url : parseAiBaseUrl(url, { allowPrivate });
  if (allowPrivate) return parsed;
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(hostname) || isLoopbackHostname(hostname)) return parsed;
  const resolve = lookup || ((host) => dns.lookup(host, { all: true, verbatim: true }));
  let addresses;
  try {
    addresses = await resolve(hostname);
  } catch {
    throw new Error(`AI base URL host does not resolve: ${hostname}`);
  }
  if (!addresses || addresses.length === 0) {
    throw new Error(`AI base URL host does not resolve: ${hostname}`);
  }
  for (const { address } of addresses) {
    if (classifyAddress(address) !== 'global') {
      throw new Error(
        `AI base URL host ${hostname} resolves to a non-public address (${address}). ` +
        'Set BUILDORA_ALLOW_PRIVATE_AI_URL=true for a deliberate LAN model server.'
      );
    }
  }
  return parsed;
}

// fetch() with the guard applied to the initial URL and every redirect hop.
export async function fetchAi(url, options = {}, guard = {}) {
  const allowPrivate = guard.allowPrivate ?? allowPrivateAiUrl();
  const doFetch = guard.fetchImpl || fetch;
  let current = await assertAiUrlAllowed(url, { allowPrivate, lookup: guard.lookup });
  let method = (options.method || 'GET').toUpperCase();
  let body = options.body;
  const headers = { ...(options.headers || {}) };

  for (let hop = 0; ; hop++) {
    const response = await doFetch(current, {
      ...options,
      method,
      body,
      headers,
      redirect: 'manual'
    });
    const location = response.headers?.get?.('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) {
      return response;
    }
    if (hop >= 5) throw new Error('AI endpoint redirected too many times');
    const next = new URL(location, current);
    // Re-check shape + DNS before following; a public URL must not bounce
    // the request (with the API key) into the LAN or a metadata endpoint.
    parseAiBaseUrl(next.toString(), { allowPrivate, allowQuery: true });
    await assertAiUrlAllowed(next, { allowPrivate, lookup: guard.lookup });
    if (next.origin !== current.origin) {
      for (const name of Object.keys(headers)) {
        if (name.toLowerCase() === 'authorization') delete headers[name];
      }
    }
    if ([301, 302, 303].includes(response.status) && method !== 'GET' && method !== 'HEAD') {
      method = 'GET';
      body = undefined;
      for (const name of Object.keys(headers)) {
        if (name.toLowerCase() === 'content-type') delete headers[name];
      }
    }
    current = next;
  }
}
