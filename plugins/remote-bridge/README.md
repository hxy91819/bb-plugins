# Remote Bridge (`remote-bridge`) — Optional Plugin

**Optional plugin (按需安装，非必选).** Expose a scoped, authenticated HTTP API for external AI agents and automation systems to inspect BB projects/threads, dispatch tasks, exchange binary/rich files (HTML, images, Word, PDF), resolve pending interactions, and subscribe to real-time BB lifecycle events via **SSE**, **cursor long-polling**, **WebSocket**, or **optional outbound Webhooks**.

Pairs with a zero-dependency single-file Python 3 CLI and universal `SKILL.md` (`clients/bb-remote/`) so any CLI-capable agent (OpenClaw, Claude Code, Codex, custom bots) can connect without an agent-specific plugin.

## 1. Install the Optional BB Plugin

```sh
bb plugin install git:https://github.com/hxy91819/bb-plugins.git@main --plugin remote-bridge --yes
```

Issue a least-privilege bearer token locally on the BB host (shown once; stored as a SHA-256 hash in the plugin's SQLite database):

```sh
bb remote-bridge token create \
  --name my-remote-agent \
  --scopes threads:read,threads:write,files:read,files:write,events:read
```

Expose **only** `/api/v1/plugins/remote-bridge/http/*` via your reverse proxy. See [docs/reverse-proxy.md](docs/reverse-proxy.md).

## 2. Connect Any Remote Agent (One-Shot Bootstrap Prompt)

Give your remote agent (such as OpenClaw) the hosted bootstrap prompt at:

- [clients/bb-remote/INSTALL_PROMPT.md](clients/bb-remote/INSTALL_PROMPT.md)

Or copy the two files directly from `clients/bb-remote/`:
- `bb-remote.py` — zero-dependency Python 3 CLI
- `SKILL.md` — universal agent instructions

## 3. Settings

Configure via `bb plugin config remote-bridge set <key> <value>`:

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `adminToken` | secret string | `""` | Optional bootstrap token with `admin` scope for HTTP token/subscription management |
| `allowedProjectIds` | string | `""` | Optional comma-separated BB project ID allowlist (empty allows all projects) |
| `maxUploadBytes` | number | `52428800` | Maximum uploaded file size in bytes (50 MiB) |
| `fileTtlSeconds` | number | `86400` | Retention TTL in seconds for staged uploads |
| `eventRetentionCount` | number | `5000` | Maximum retained cursor events in SQLite |
| `webhookAllowlist` | string | `""` | Comma-separated allowed webhook origins/hosts (empty disables outbound webhooks to prevent SSRF) |
| `dispatchCommand` | string | `""` | Optional path to an external BB task router (e.g. `bb-dispatch`) for `POST /v1/threads/dispatch` |
| `dispatchConfig` | string | `""` | Optional explicit YAML config path forwarded to `dispatchCommand` via `--config` |
| `dispatchOnly` | boolean | `false` | When `true`, blocks `POST /v1/threads/spawn` so remote clients cannot invoke arbitrary providers/models and must route via `POST /v1/threads/dispatch` |

## 4. HTTP API Overview

All endpoints live under `/api/v1/plugins/remote-bridge/http` and require `Authorization: Bearer <token>` (query-string `?token=` is always rejected with `401`).

- **System & Tokens:** `GET /v1/health`, `GET /v1/tokens`, `POST /v1/tokens`, `POST /v1/tokens/rotate`, `POST /v1/tokens/revoke`
- **Projects & Threads:** `GET /v1/projects`, `GET /v1/threads`, `GET /v1/thread?id=`, `GET /v1/thread/output?id=`, `POST /v1/threads/dispatch`, `POST /v1/threads/spawn`, `POST /v1/thread/send`, `POST /v1/thread/stop`, `GET /v1/thread/interactions?threadId=`, `POST /v1/interaction/respond`
- **Files & Artifacts:** `POST /v1/files/upload`, `GET /v1/files/download?id=`, `GET /v1/files/thread-list?threadId=`, `GET /v1/files/thread-download?threadId=&path=`
- **Events & Webhooks:** `GET /v1/events/stream` (SSE, supports `onlyOwned=1`), `GET /v1/events/poll` (cursor/long-poll, supports `onlyOwned=1`), `WS /v1/events/ws`, `GET /v1/subscriptions`, `POST /v1/subscriptions`, `POST /v1/subscriptions/delete`
- **Proactive Local Push (`custom.notify`):** Local BB agents and scheduled jobs (such as daily reports) can push Markdown text and staged files directly over the existing encrypted stream via `bb remote-bridge notify --title "..." --message-file report.md --file report.html [--target <client-name>]` (exposed to local BB threads through `skills/remote-bridge-notify/SKILL.md`). Remote clients running `bb-remote.py watch --only-owned` receive callbacks only for threads they spawned/claimed plus explicit `custom.notify` pushes—eliminating noise from unrelated local BB chats.

## 5. Docs & Development

- Technical research & prototype verification: [docs/research.md](docs/research.md)
- Specification: [docs/spec.md](docs/spec.md)
- Reverse-proxy templates: [docs/reverse-proxy.md](docs/reverse-proxy.md)

```sh
npm ci
npm run typecheck
npm test
bb plugin build .
```
