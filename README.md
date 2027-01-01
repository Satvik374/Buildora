# Buildora

**An AI-powered coding workspace in your browser.** Buildora pairs a Monaco
editor, a real integrated terminal, and a live preview with an AI chat panel
that can read, write, and run code in your project — served by a Node/Express
backend (`server/`) with a React + Vite frontend (`src/`).

## Features

- 🧠 **AI chat with tools** — describe what you want; the assistant edits
  files, runs commands, and iterates with you. Bring any OpenAI-compatible
  provider (base URL + API key + model ID), including local servers like
  Ollama.
- 📝 **Monaco editor** — the same editor core as VS Code, with syntax
  highlighting and multi-file project browsing.
- 💻 **Integrated terminal** — a real shell over WebSocket (xterm.js +
  node-pty), right next to your code.
- 👀 **Live preview** — see your web app update as it changes.
- 📁 **Project management** — create and switch between projects stored
  under `projects/`.
- 🧩 **Skill marketplace** — reusable skill packs the AI can draw on while
  building.
- 🔒 **Local-first security** — the backend is loopback-only by default
  (see [Security model](#security-model)); your shell and files are not
  exposed to your network or to drive-by websites.

## Quick start

Requirements: Node.js 20+ and npm.

```bash
npm install
cp .env.example .env   # set AI_BASE_URL, AI_API_KEY, AI_MODEL_ID
npm run server         # backend on http://127.0.0.1:3001
npm run dev            # frontend on http://localhost:5174 (proxies /api, /preview, /ws)
```

Then open <http://localhost:5174>. You can also configure the AI provider
later from the in-app settings instead of `.env`.

For a production-style run, build the frontend and let the backend serve it:

```bash
npm run build          # builds into dist/
npm start              # backend serves the app on http://127.0.0.1:3001
```

### Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Vite dev server for the frontend (port 5174) |
| `npm run server` / `npm start` | Express backend (port 3001, `PORT` to override) |
| `npm run build` | Build the frontend into `dist/` |
| `npm run preview` | Preview the built frontend with Vite |
| `npm test` | Run the server test suite (Node's built-in test runner) |
| `npm run lint` | ESLint over the repo |

## Configuration

All configuration is via `.env` (see `.env.example`) or the in-app settings.

| Variable | Purpose |
| --- | --- |
| `AI_BASE_URL` | OpenAI-compatible API base URL (remote must be `https://`; loopback http allowed for Ollama etc.) |
| `AI_API_KEY` | API key for your AI provider |
| `AI_MODEL_ID` | Model to use |
| `PORT` | Backend port (default `3001`) |
| `HOST` | Bind address (default `127.0.0.1`; see security notes before changing) |
| `BUILDORA_ACCESS_TOKEN` | Required token for non-loopback access |
| `ALLOW_REMOTE_ACCESS` | `true` restores fully open remote access — trusted networks only |
| `BUILDORA_ALLOW_PRIVATE_AI_URL` | `true` allows a deliberate LAN/private AI endpoint |
| `BUILDORA_UI_PORTS` | Extra local ports the UI may be served from (comma-separated; never the preview port 5173) |
| `BUILDORA_TERMINAL_ENV_PASSTHROUGH` | Extra env var names terminal commands may inherit (comma-separated) |

## Security model

The backend includes a real shell (WebSocket terminal), file read/write APIs
and a settings endpoint, so it is **loopback-only by default**: it binds
`127.0.0.1`, and `/api`, `/preview` and `/ws` reject non-loopback peers,
non-loopback `Host` headers (DNS rebinding) and cross-site origins
(drive-by websites). CORS reflects loopback origins only.

To use Buildora from another device on your network, set both:

```bash
HOST=0.0.0.0
BUILDORA_ACCESS_TOKEN=<a long random token>
```

then open the app once with `?token=<token>`; the tab keeps it in
sessionStorage and sends it with API and WebSocket requests. Binding beyond
loopback without a token is refused at startup. `ALLOW_REMOTE_ACCESS=true`
restores fully open access (anyone who can reach the port gets a shell) and
should only be used on a trusted network.

Only the Buildora UI's own browser origins may use `/api`, `/preview` and
`/ws` (this server's port, the Vite dev UI on 5174, or ports listed in
`BUILDORA_UI_PORTS`). Other loopback origins are refused — in particular
the generated project's preview dev server on 5173, where untrusted
generated code runs, cannot call the file/terminal APIs or open the shell
WebSocket, even in token mode.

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

## Project structure

```
Buildora/
├── server/            # Express backend
│   ├── index.js       # API routes, WebSocket terminal/preview wiring
│   ├── ai.js          # AI provider chat + tool execution
│   ├── urlGuard.js    # SSRF guard for AI base URLs
│   ├── accessControl.js  # loopback/token access rules
│   ├── fileManager.js # project file APIs (sandbox-confined)
│   ├── terminal.js    # node-pty shell sessions
│   └── …              # projects, skills, assets, system prompt
├── src/               # React frontend
│   ├── components/    # Chat, Editor, Preview, Projects, Settings, Skills, Terminal
│   └── pages/         # Landing page + workspace
├── test/              # server tests (npm test)
├── projects/          # your Buildora projects live here
└── .env.example       # documented configuration template
```

## Tech stack

React 19 · Vite · Monaco Editor · xterm.js · Express 5 · WebSockets (`ws`,
`node-pty`) · Node.js
