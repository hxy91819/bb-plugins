# Spec: Optional Remote Bridge Plugin & Universal Agent Client (`remote-bridge`)

## Problem Statement

Users running an external AI agent or automation environment on a separate machine (such as a managed container or remote workstation) have no clean, secure, universal way to inspect and orchestrate their BB instance, exchange rich/binary files (HTML reports, screenshots, Word documents, PDFs), or receive real-time notifications when BB threads finish, fail, or request interactive decisions.

Live probing showed two real-world constraints that break naive approaches:

1. Managed external agent gateways are frequently bound strictly to loopback with external webhook endpoints disabled and gateway restarts disallowed.
2. Segmented networks often permit outbound connections from the remote agent to the BB host while blocking reverse HTTP callbacks (even when an intermediate gateway accepts TCP handshakes before returning HTTP 403).
3. MCP alone is a poor primary transport for large/binary artifacts and remote multi-client authorization, while building agent-specific plugins fragments maintenance across agent ecosystems.

## Solution

Add an **optional, opt-in headless BB plugin** (`remote-bridge`) inside the `bb-plugins` collection, paired with a **zero-dependency single-file remote CLI**, a **universal `SKILL.md`**, and a **self-contained GitHub bootstrap install prompt**.

- **BB Plugin (`remote-bridge`):** Hooks BB's native lifecycle events and core SDK directly to expose a flat, authenticated HTTP API under the plugin HTTP prefix, backed by a plugin-owned SQLite database. Supports thread/project discovery, task dispatch, interaction resolution, safe bidirectional file transfer, a durable monotonic cursor event stream (SSE, long-polling, WebSocket), and optional outbound webhooks for bidirectional networks.
- **Universal Remote Client & Skill:** Any CLI-capable agent (OpenClaw, Claude Code, Codex, custom bots, or humans) installs a single zero-dependency Python 3 CLI and a generic `SKILL.md` by following a hosted install prompt on GitHub. Real-time notifications work over outbound SSE (`watch` subcommand) with automatic reconnect, local cursor persistence, and a configurable `--on-event-cmd` hook that invokes whatever local wakeup command the remote agent supports—requiring zero remote inbound ports or agent-specific plugins.

## User Stories

1. As a BB operator, I want `remote-bridge` to be registered as an optional plugin in the `bb-plugins` collection, so that I only install it when I need remote agent access without forcing it on other collection users.
2. As a BB operator, I want the plugin to keep BB Server bound to loopback and expose only the plugin's own HTTP route prefix behind a reverse proxy, so that the rest of the BB management API is never exposed to the network.
3. As a BB operator, I want the plugin manifest to opt out of auto-importing the remote client skill into local BB threads, so that local BB agents are not confused by remote-client instructions.
4. As a BB operator, I want to issue, list, rotate, and revoke independent scoped API tokens (`threads:read`, `threads:write`, `files:read`, `files:write`, `events:read`, `admin`) via local BB CLI/admin API, so that each remote client receives least-privilege access.
5. As a BB operator, I want raw API tokens to be shown only once on creation and stored exclusively as cryptographic hashes in SQLite, so that database inspection never leaks bearer credentials.
6. As a BB operator, I want every remote HTTP endpoint to accept credentials strictly via request headers (`Authorization: Bearer <token>`) and reject query-string tokens (`?token=`), so that secrets never leak into reverse-proxy access logs.
7. As a BB operator, I want to optionally configure an allowlist of project IDs, so that a remote agent can only inspect or dispatch tasks inside authorized projects.
8. As a remote agent, I want to call a health endpoint to verify reachability and confirm my token's active scopes before doing real work, so that misconfiguration fails fast and clearly.
9. As a remote agent, I want to list BB projects, so that I know which project IDs are available for browsing or dispatching tasks.
10. As a remote agent, I want to list BB threads with filters (`projectId`, `limit`, `offset`, `includeArchived`), so that I can inspect ongoing and completed work.
11. As a remote agent, I want to fetch a specific thread's details, recent timeline messages, and final assistant output, so that I can read results without scraping UI state.
12. As a remote agent, I want to spawn a new BB thread with a prompt, optional title, project/environment/provider/model options, and attached uploaded files, so that I can delegate tasks to BB.
13. As a remote agent, I want to send follow-up messages (optionally with file attachments) to an existing thread, so that I can continue multi-turn collaboration.
14. As a remote agent, I want to stop a running thread remotely, so that I can cancel runaway or obsolete tasks.
15. As a remote agent, I want to list pending interactions on a thread and submit an interaction response remotely, so that approval/clarification checkpoints do not stall remote workflows.
16. As a remote agent, I want to upload arbitrary binary or rich files (HTML, images, Word `.docx`, PDF, archives) via `multipart/form-data` and receive an opaque `fileId` with size and SHA-256 checksum, so that I can attach files to prompts without bloating JSON or model context.
17. As a remote agent, I want to download uploaded files or authorized thread-storage artifacts as raw bytes with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`, so that file integrity is preserved and HTML/SVG files cannot execute script if opened in a browser.
18. As a BB operator, I want file uploads capped by a configurable maximum byte size and cleaned up after a configurable TTL, so that remote file transfers cannot exhaust host disk space.
19. As a BB operator, I want all file downloads to reject path traversal (`..`, absolute paths, or escapes outside the plugin's staging directory or the requested thread's storage directory), so that a remote client cannot read arbitrary host files.
20. As a remote agent, I want every relevant BB lifecycle change (`thread.created`, `thread.active`, `thread.idle`, `thread.failed`, `thread.archived`, `thread.deleted`, `interaction.pending`) recorded into a durable SQLite event log with a monotonically increasing numeric cursor, so that no notifications are lost across reconnects or plugin reloads.
21. As a remote agent in a unidirectional network, I want to subscribe to an outbound SSE stream (`GET /v1/events/stream`) supporting `Last-Event-ID` / `after` cursor replay, event-type and thread filters, and periodic keepalive heartbeats, so that I receive real-time push notifications without opening any inbound port.
22. As a remote agent that cannot run a long-lived background process, I want to poll events incrementally via `GET /v1/events/poll` with `after` cursor and optional long-poll `wait` seconds, so that scheduled cron jobs can reliably catch up without duplicates or gaps.
23. As a BB operator in a bidirectional network, I want to optionally register outbound webhook subscriptions with event/thread filters, `Idempotency-Key` headers, optional HMAC-SHA256 signatures, bounded exponential-backoff retries, and a static admin-configured host allowlist, so that self-hosted webhook consumers can also receive push notifications safely without enabling SSRF.
24. As a BB operator, I want event payloads to carry origin metadata and deduplication IDs, so that two autonomous agents can avoid infinite ping-pong loops.
25. As a remote agent user, I want a single zero-dependency Python 3 CLI that wraps health checks, projects, threads, interactions, file upload/download, cursor polling, and a resilient SSE `watch` daemon with local cursor persistence and a configurable `--on-event-cmd` hook, so that any agent can adopt it with no package installation.
26. As a remote agent user, I want a generic `SKILL.md` and a single GitHub-hosted bootstrap install prompt, so that I can hand one URL/prompt plus my bridge URL and token to OpenClaw or any other agent to download, configure, verify, and start using the bridge automatically.
27. As an open-source maintainer, I want zero hardcoded internal IPs, hostnames, internal proxy configs, or credentials anywhere in the plugin, client, skill, docs, or tests, so that the repository passes secret scanning and is safe for public GitHub distribution.

## Implementation Decisions

### 1. Architecture & Packaging

- **Headless BB Plugin in `bb-plugins`:** Implemented as an optional member (`remote-bridge`, package `bb-plugin-remote-bridge`) in `.bb/plugins.json`, pinned to the collection's `@get-bb/plugin-sdk` release (`0.6.75`). Manifest sets `skills: []` so the remote agent skill is never auto-injected into local BB threads.
- **No Agent-Specific Plugin on the Remote Side:** Remote integration consists exclusively of a zero-dependency Python 3 CLI, a universal `SKILL.md`, and a GitHub-hosted bootstrap install prompt containing copyable examples (including OpenClaw's local wakeup command via `--on-event-cmd`).

### 2. Authentication, Scopes & Security Boundaries

- **Route Registration & Auth Enforcement:** All plugin HTTP routes register with `{ auth: "none" }` at the BB host layer and pass through a shared plugin authentication guard so the plugin can enforce:
  - Header-only credentials (`Authorization: Bearer <token>`) and explicit `401` rejection if `?token=` is present in the query string.
  - Scoped tokens stored in SQLite as SHA-256 digests (`id`, `name`, `token_hash`, `scopes_json`, `created_at`, `revoked_at`, `last_used_at`), verified with constant-time comparison.
  - Optional bootstrap admin token via a secret BB plugin setting (`adminToken`) and local BB CLI commands (`bb remote-bridge token create/list/revoke`) for zero-friction local provisioning without exposing unauthenticated token creation over HTTP.
  - Optional project allowlist setting (`allowedProjectIds`, comma-separated; empty allows all projects for low-friction trusted setups).
- **Least-Privilege Scopes:**
  - `threads:read`: health, projects list, threads list/get/output/timeline, interactions list.
  - `threads:write`: threads spawn, thread send, thread stop, interaction respond.
  - `files:read`: staged file download, thread artifact list & download.
  - `files:write`: file upload.
  - `events:read`: SSE stream, WebSocket stream, cursor poll.
  - `admin`: token management, webhook subscription management.

### 3. Flat HTTP API Contract (Exact-Match Routes)

Because BB's `bb.http.route` performs exact path matching (`:` and `*` are literal), all dynamic IDs are passed via query parameters or JSON body under `/api/v1/plugins/remote-bridge/http/...`:

- **System & Auth:**
  - `GET /v1/health` — returns `{ ok: true, plugin: "remote-bridge", version, scopes, latestCursor }`.
  - `GET /v1/tokens`, `POST /v1/tokens`, `POST /v1/tokens/revoke` — `admin` scope; create returns raw token once (`bbrb_<id>.<secret>`).
- **Projects & Threads:**
  - `GET /v1/projects` — lists projects (filtered by `allowedProjectIds` when configured).
  - `GET /v1/threads` — query: `projectId`, `limit`, `offset`, `includeArchived`, `includeHidden`.
  - `GET /v1/thread` — query: `id` (plus optional `includeTimeline=1`, `timelineLimit`).
  - `GET /v1/thread/output` — query: `id`.
  - `POST /v1/threads/spawn` — JSON body: `{ projectId, prompt, title?, providerId?, model?, reasoningLevel?, permissionMode?, fileIds?, originTag? }`. Staged `fileIds` are uploaded into the target project via `bb.sdk.projects.attachments.upload` and included as prompt attachments (or safely referenced).
  - `POST /v1/thread/send` — JSON body: `{ threadId, message, fileIds?, originTag? }`.
  - `POST /v1/thread/stop` — JSON body: `{ threadId }`.
  - `GET /v1/thread/interactions` — query: `threadId`.
  - `POST /v1/interaction/respond` — JSON body: `{ threadId, interactionId, value }`.
- **Files & Thread Artifacts:**
  - `POST /v1/files/upload` — `multipart/form-data` (`file` field, optional `filename`, `ttlSeconds`) or raw binary with `X-Filename`; enforces `maxUploadBytes` (default 50 MiB), computes SHA-256, persists file in plugin-owned staging directory and metadata row in SQLite, returns `{ fileId, filename, mimeType, size, sha256, expiresAt }`.
  - `GET /v1/files/download` — query: `id`; streams staged file bytes if non-expired with `Content-Disposition: attachment; filename="..."` and `X-Content-Type-Options: nosniff`.
  - `GET /v1/files/thread-list` — query: `threadId`; lists files in the thread's storage via `bb.sdk.threads.storageFiles`.
  - `GET /v1/files/thread-download` — query: `threadId`, `path`; validates relative path (rejects `..`, null bytes, leading `/`, symlink/root escapes), reads bytes via `bb.sdk.files.read` scoped strictly to the thread's `storageLocation`, and returns with `attachment` + `nosniff`.
- **Events & Subscriptions:**
  - `GET /v1/events/poll` — query: `after` (default `0`), `limit` (default `50`, max `200`), `wait` (`0..25` seconds long-poll), `types` (comma-separated), `threadId`. Returns `{ events, nextCursor, latestCursor }`.
  - `GET /v1/events/stream` — SSE stream (`text/event-stream`), honors `Last-Event-ID` header or `after` query param, filters by `types` / `threadId`, replays missed events from SQLite, streams live events immediately, emits `: keepalive` comment every 15s, and cleans up subscriber on disconnect/plugin disposal.
  - `WS /v1/events/ws` — optional WebSocket mirror of the same cursor stream.
  - `GET /v1/subscriptions`, `POST /v1/subscriptions`, `POST /v1/subscriptions/delete` — `admin` scope; manages optional outbound webhooks (`name`, `url`, `events`, `threadId`, `secret`, `authHeaderName`, `authHeaderValue`, `template`: `"generic" | "openclaw-wake" | "openclaw-agent"`). Webhook URLs are validated against an admin-configured `webhookAllowlist` setting (comma-separated allowed origins/hosts; empty disables outbound webhook creation to prevent SSRF).

### 4. Durable SQLite Schema & Event Lifecycle

Append-only SQLite migrations via `bb.storage.migrate(db, [...])`:

- `tokens`: `id`, `name`, `token_hash`, `scopes_json`, `created_at`, `revoked_at`, `last_used_at`
- `files`: `id`, `filename`, `mime_type`, `size_bytes`, `sha256`, `storage_path`, `created_at`, `expires_at`
- `events`: `cursor` (`INTEGER PRIMARY KEY AUTOINCREMENT`), `event_type`, `thread_id`, `project_id`, `origin_tag`, `payload_json`, `created_at`
- `subscriptions`: `id`, `name`, `url`, `events_json`, `thread_id`, `template`, `headers_json`, `hmac_secret`, `enabled`, `created_at`
- `deliveries`: `id`, `subscription_id`, `event_cursor`, `status`, `attempts`, `next_attempt_at`, `last_status_code`, `last_error`, `updated_at`

Plugin subscribes via `bb.events.on` to `thread.created`, `thread.active`, `thread.idle`, `thread.failed`, `thread.archived`, `thread.deleted`, and `interaction.pending` (stable SDK `0.6.75` events), inserts normalized events into `events` (with bounded retention pruning), notifies in-memory SSE/long-poll waiters immediately, and dispatches matching enabled webhooks asynchronously with `Idempotency-Key: remote-bridge-<cursor>-<subscriptionId>`, optional `X-Bridge-Signature-256`, and capped exponential backoff.

### 5. Universal Remote CLI, Skill & Bootstrap Prompt

- Single-file Python 3 standard-library CLI (`bb-remote.py`) configured via env vars (`BB_REMOTE_URL`, `BB_REMOTE_TOKEN`) or a `0600` JSON config file (`~/.config/bb-remote/config.json`).
- Subcommands: `health`, `projects`, `threads`, `thread`, `output`, `spawn`, `send`, `stop`, `interactions`, `respond`, `upload`, `download`, `thread-files`, `thread-download`, `poll`, `watch`.
- `watch` maintains a persistent SSE connection (safe read timeout compatible with server keepalive, never `timeout=0`), persists the last processed cursor to `--cursor-file`, reconnects with exponential backoff sending `Last-Event-ID`, and runs `--on-event-cmd` with event JSON on stdin plus convenience env vars (`BB_EVENT_CURSOR`, `BB_EVENT_TYPE`, `BB_EVENT_THREAD_ID`, `BB_EVENT_SUMMARY`).
- Generic `SKILL.md` documenting workflows for any CLI-capable agent, plus a self-contained GitHub-hosted `INSTALL_PROMPT.md` that guides an agent to download `bb-remote.py` and `SKILL.md`, configure credentials safely, verify connectivity, and start watching events.

## Testing Decisions

Tests follow TDD (red → green, vertical slices) and verify observable behavior strictly through external interfaces—never coupling to private helpers or raw SQL internals.

1. **Seam 1 — BB Plugin HTTP & Lifecycle Harness Seam (Primary):**
   - Uses `createFakePluginHost` from `@get-bb/plugin-sdk/testing`, driving behavior through `harness.behavior.fetchHttp(...)`, `harness.behavior.emitEvent(...)`, `harness.behavior.setSettings(...)`, and `harness.lifecycle.reload(...)` (following the established prior art in `plugins/machine-gateway/server.test.ts`).
   - Covers: header-only auth, query-token rejection, token creation/scope enforcement/rotation/revocation, project allowlist enforcement, thread CRUD/spawn/send/stop/interactions, file upload/download/size limit/TTL/attachment & nosniff headers/path-traversal rejection, durable cursor event log across reload, SSE replay & live push, long-poll wakeup, and optional webhook SSRF allowlist, HMAC signing, idempotency header, and retry behavior.
2. **Seam 2 — Remote CLI Subprocess Seam:**
   - Spawns `python3` running `bb-remote.py` against an ephemeral in-process test HTTP/SSE server.
   - Covers: config/env loading, JSON output of thread/project commands, binary upload/download SHA-256 integrity, SSE `watch` framing/reconnect with `Last-Event-ID`/cursor file persistence/`--on-event-cmd` execution, and `poll` fallback.
3. **Collection & Build Verification:**
   - Runs plugin `typecheck`, `test`, and `bb plugin build .` using the pinned BB runtime toolchain, plus the root `scripts/verify.test.mjs` collection runner tests.

## Out of Scope

- Native MCP server transport (can be added later as a thin adapter over this HTTP API if ever needed).
- Building an OpenClaw-specific plugin package (intentionally replaced by the universal CLI + `SKILL.md`).
- Full BB web UI management panel for `remote-bridge` in v1 (headless plugin managed via BB CLI / settings / admin API first).
- Modifying BB core or exposing the full BB management API outside the plugin prefix.
- Automated reverse-proxy reconfiguration on the host (documented via Caddy/Nginx snippets instead).

## Further Notes

- Live prototype verification against a managed remote agent confirmed that outbound SSE + local agent wakeup CLI delivers BB notifications in under 2 seconds even when reverse webhooks are blocked by network policy and the remote gateway is loopback-only.
- See `plugins/remote-bridge/docs/research.md` for detailed primary-source findings.
