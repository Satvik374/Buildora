import crypto from 'crypto';

// Buildora's backend is a shell: the WebSocket terminal, the file APIs and
// the settings endpoint (which rewrites .env) must never be reachable by
// anyone but the person running it. There is no user account system, so
// access is decided by where the request comes from:
//
//   - Default (no token): loopback only. The server binds 127.0.0.1, and
//     /api, /preview and /ws additionally require a loopback peer, a
//     loopback Host header (blocks DNS rebinding) and no cross-site
//     Origin / Sec-Fetch-Site (blocks drive-by websites, which can open
//     WebSockets to localhost even though CORS blocks their fetches).
//   - BUILDORA_ACCESS_TOKEN set: every /api, /preview and /ws request
//     must present the token (X-Buildora-Token header, Authorization:
//     Bearer, or ?token= for the browser WebSocket). This is the mode
//     for binding beyond loopback (HOST=0.0.0.0).
//   - ALLOW_REMOTE_ACCESS=true: explicit opt-in to the old open behavior.
//     Anyone who can reach the port gets a shell. Only for trusted LANs.
//
// Binding beyond loopback without a token or the explicit opt-in is
// refused at startup instead of silently exposing a shell.

export function isLoopbackAddress(address) {
  if (!address) return false;
  let addr = String(address).trim().toLowerCase();
  if (addr.startsWith('::ffff:')) addr = addr.slice('::ffff:'.length);
  if (addr === '::1') return true;
  const parts = addr.split('.');
  return parts.length === 4 && parts[0] === '127' && parts.every(p => /^\d{1,3}$/.test(p));
}

export function isLoopbackHostname(hostname) {
  if (!hostname) return false;
  const host = String(hostname).trim().toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.localhost') || isLoopbackAddress(host);
}

// Host header may be "localhost:3001", "127.0.0.1:3001" or "[::1]:3001".
export function hostnameFromHostHeader(hostHeader) {
  if (!hostHeader) return '';
  const value = String(hostHeader).trim();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end === -1 ? value : value.slice(1, end);
  }
  return value.split(':')[0];
}

export function isLoopbackOrigin(origin) {
  if (!origin) return false;
  try {
    return isLoopbackHostname(new URL(origin).hostname);
  } catch {
    return false;
  }
}

// CORS: only the local Vite dev server / local pages may read responses.
export function isAllowedCorsOrigin(origin) {
  return !origin || isLoopbackOrigin(origin);
}

function timingSafeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function presentedToken(headers = {}, url = '') {
  const headerToken = headers['x-buildora-token'];
  if (headerToken) return String(headerToken);
  const auth = String(headers.authorization || '');
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  try {
    return new URL(url, 'http://localhost').searchParams.get('token') || '';
  } catch {
    return '';
  }
}

// Decide whether an /api, /preview or /ws request may proceed.
// Returns { allowed, status, reason }.
export function evaluateAccess({ remoteAddress, headers = {}, url = '', token = '', allowRemote = false } = {}) {
  if (allowRemote) return { allowed: true, reason: 'ALLOW_REMOTE_ACCESS opt-in' };

  if (token) {
    return timingSafeEqual(presentedToken(headers, url), token)
      ? { allowed: true, reason: 'access token' }
      : { allowed: false, status: 401, reason: 'missing or invalid access token' };
  }

  if (!isLoopbackAddress(remoteAddress)) {
    return { allowed: false, status: 403, reason: 'non-loopback peer; set BUILDORA_ACCESS_TOKEN for remote access' };
  }
  if (!isLoopbackHostname(hostnameFromHostHeader(headers.host))) {
    return { allowed: false, status: 403, reason: 'non-loopback Host header (possible DNS rebinding)' };
  }
  const origin = headers.origin;
  if (origin && !isLoopbackOrigin(origin)) {
    return { allowed: false, status: 403, reason: 'cross-site Origin' };
  }
  const fetchSite = String(headers['sec-fetch-site'] || '').toLowerCase();
  if (fetchSite === 'cross-site') {
    return { allowed: false, status: 403, reason: 'cross-site fetch' };
  }
  return { allowed: true, reason: 'loopback' };
}

// Refuse to expose a shell on the network by accident.
export function assertBindAllowed(host, { token = '', allowRemote = false } = {}) {
  if (isLoopbackHostname(host) || token || allowRemote) return;
  throw new Error(
    `Refusing to bind Buildora to ${host}: the terminal and file APIs would be ` +
    'reachable by anyone on the network. Set BUILDORA_ACCESS_TOKEN to require ' +
    'a token, or ALLOW_REMOTE_ACCESS=true if you really want open access on a ' +
    'trusted network.'
  );
}
