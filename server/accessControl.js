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
//   - Browser Origin, when present, must be the Buildora UI itself: either
//     same-origin with the Host header (production UI served by this
//     server, any bind host) or a loopback origin on a UI port (the Vite
//     dev server, 5174 by default; BUILDORA_UI_PORTS adds more). Any other
//     loopback origin is refused even though the peer is local: the
//     generated project's preview dev server (5173) and every other local
//     web app run untrusted code in the browser, and "loopback origin"
//     alone would let that code call the file/terminal APIs and open the
//     shell WebSocket. Requests with no Origin (curl, local tools) are
//     unaffected; they already run as the local user.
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

// Ports the Buildora UI itself may be served from in a browser: this
// server's port (production) and the Vite dev server port (5174, see
// vite.config.js). BUILDORA_UI_PORTS="5180,8080" adds more, e.g. when the
// dev server port is changed. The generated project's preview port (5173)
// is deliberately NOT in this set.
export const DEFAULT_UI_PORTS = [5174];

export function parseUiPorts(value) {
  return String(value || '')
    .split(',')
    .map(part => Number(part.trim()))
    .filter(port => Number.isInteger(port) && port > 0 && port <= 65535);
}

function originPort(url) {
  if (url.port) return Number(url.port);
  return url.protocol === 'https:' ? 443 : 80;
}

// Is this browser Origin the Buildora UI? Same-origin with the Host header
// counts (production UI, including token mode on a LAN host); otherwise the
// origin must be loopback AND on a UI port (dev UI, or an explicitly
// configured extra port). Any other origin — cross-site, the preview dev
// server, another local app — is not the UI.
export function isUiOrigin(origin, { host = '', serverPort = null, uiPorts = [] } = {}) {
  if (!origin) return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (host && url.host.toLowerCase() === String(host).trim().toLowerCase()) return true;
  if (!isLoopbackHostname(url.hostname)) return false;
  const allowed = new Set([...DEFAULT_UI_PORTS, ...uiPorts.map(Number)]);
  if (serverPort) allowed.add(Number(serverPort));
  return allowed.has(originPort(url));
}

// CORS: only the Buildora UI may read responses. Other loopback origins
// (preview dev server, other local apps) get no CORS grant, matching the
// Origin check in evaluateAccess.
export function isAllowedCorsOrigin(origin, opts = {}) {
  return !origin || isUiOrigin(origin, opts);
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
export function evaluateAccess({ remoteAddress, headers = {}, url = '', token = '', allowRemote = false, serverPort = null, uiPorts = [] } = {}) {
  if (allowRemote) return { allowed: true, reason: 'ALLOW_REMOTE_ACCESS opt-in' };

  // A browser Origin that is not the Buildora UI is refused in every mode,
  // token included: untrusted code in the preview iframe or another local
  // app must not reach the shell even if it somehow learns the token.
  const origin = headers.origin;
  if (origin && !isUiOrigin(origin, { host: headers.host, serverPort, uiPorts })) {
    return { allowed: false, status: 403, reason: 'Origin is not the Buildora UI (preview/other local app origins cannot use the terminal/file APIs)' };
  }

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
