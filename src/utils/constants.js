// In dev mode, Vite proxies /ws to the backend (port from .env).
// In production, the WS connects to the same host that serves the app.
// Using a relative path means the client never hardcodes the backend port.
const isDev = import.meta.env.DEV;

const SERVER_URL = isDev ? '' : window.location.origin;
const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
const WS_URL = `${wsProtocol}//${window.location.host}/ws`;

// When the backend runs with BUILDORA_ACCESS_TOKEN (required for non-loopback
// binds), open the app once with ?token=<token>; it is kept in sessionStorage
// for the tab and sent as a header (fetch) / query param (WebSocket).
const TOKEN_KEY = 'buildora-access-token';

function getAccessToken() {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('token');
    if (fromUrl) {
      window.sessionStorage.setItem(TOKEN_KEY, fromUrl);
      return fromUrl;
    }
    return window.sessionStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

function accessHeaders(extra = {}) {
  const token = getAccessToken();
  return token ? { ...extra, 'X-Buildora-Token': token } : extra;
}

export { SERVER_URL, WS_URL, getAccessToken, accessHeaders };
