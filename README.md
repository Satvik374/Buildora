# Buildora

Browser-based coding workspace: Monaco editor, integrated terminal, AI chat
and live preview, served by a Node backend (`server/`) with a React frontend
(`src/`).

## Run

```bash
npm install
npm run server   # backend on http://127.0.0.1:3001
npm run dev      # frontend on http://localhost:5174 (proxies /api, /preview, /ws)
```

Copy `.env.example` to `.env` and set your AI provider, or use the in-app
settings. `npm test` runs the server tests; `npm run build` builds the
frontend into `dist/`, which the backend then serves directly.

## Security model

The backend includes a real shell (WebSocket terminal), file read/write APIs
and a settings endpoint, so it is **loopback-only by default**: it binds
`127.0.0.1`, and `/api`, `/preview` and `/ws` reject non-loopback peers,
non-loopback `Host` headers (DNS rebinding) and cross-site origins
(drive-by websites). CORS reflects loopback origins only.

To use Buildora from another device on your network, set both:

```bash
HOST=0.0.0.0
BUILDORA_ACCESS_TOKEN=<long random string>
```

then open the app once with `?token=<token>`; the tab keeps it in
sessionStorage and sends it with API and WebSocket requests. Binding beyond
loopback without a token is refused at startup. `ALLOW_REMOTE_ACCESS=true`
restores fully open access (anyone who can reach the port gets a shell) and
should only be used on a trusted network.

Project files are confined to their project directory by real path, so a
symlink inside a project cannot make the file APIs read or write outside it.
Terminal commands (including AI tool executions) receive a minimal
environment allowlist — never `AI_API_KEY` or `BUILDORA_ACCESS_TOKEN`. Add
extra variable names with `BUILDORA_TERMINAL_ENV_PASSTHROUGH=NAME1,NAME2` if
a build tool needs them; the server's own secrets are always stripped.

AI provider base URLs are SSRF-guarded (`server/urlGuard.js`): the stored API
key is only sent to loopback model servers (http allowed, e.g. Ollama) or to
remote https endpoints whose host resolves entirely to public addresses.
Private/reserved/metadata addresses, remote http, embedded credentials, and
redirects into private space are refused. For a deliberate LAN model server,
set `BUILDORA_ALLOW_PRIVATE_AI_URL=true`.

---

# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
