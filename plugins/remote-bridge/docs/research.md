# Remote Bridge — Technical Research & Prototype Verification

This document records the primary-source technical investigation and live prototype verification that shaped the design of `bb-plugin-remote-bridge`.

## 1. Problem Context

External AI agents and automation runners (for example, managed or containerized agent environments running on a separate host) often need to orchestrate a BB instance remotely:

- Discover projects and list active/historical threads
- Dispatch tasks (`spawn` new threads, send follow-up messages, stop runs, answer pending interactions)
- Exchange non-trivial binary and rich artifacts (HTML reports, screenshots/images, Word documents, PDFs)
- Receive low-latency notifications when BB threads settle, fail, or request human/agent input

## 2. Protocol Selection: HTTP + Universal CLI/Skill vs. MCP

| Criterion | HTTP API + Universal CLI/Skill (Selected) | MCP + Sidecar HTTP File API | Pure MCP |
| --- | --- | --- | --- |
| Binary / large files (HTML, images, DOCX, PDF) | Native `multipart/form-data` upload and streaming download; pass opaque `fileId` references in prompts | Works, but splits state and auth across two protocols | Poor fit; JSON-RPC/base64 payloads bloat model context and hit size limits |
| Auth & reverse proxy | Standard HTTPS + Header token (`Authorization: Bearer` / `x-bb-plugin-token`) behind existing Caddy/Nginx | Dual auth and routing maintenance | Remote Streamable HTTP/SSE auth and proxy behavior still uneven |
| Real-time push & recovery | Unified monotonic cursor log backing SSE, long-polling, WebSocket, and optional Webhooks | Extra plumbing outside MCP | Limited durable cursor replay |
| Client portability | Zero-dependency single-file Python CLI + generic `SKILL.md`; works for any CLI-capable agent or human | Requires MCP client support + custom file tooling | Requires MCP client support |
| Context cost | Low; agent invokes concise CLI commands on demand | Medium-high | High tool-schema overhead |

**Decision:** Standardize on a single authenticated **HTTP API** (REST + multipart/streaming files + SSE/long-poll/WebSocket/optional Webhook event delivery) paired with a **zero-dependency single-file CLI + generic `SKILL.md`** rather than an agent-specific plugin or MCP primary transport.

## 3. Live Prototype Verification Findings

Before writing production code, a minimal end-to-end prototype was verified across two separate hosts (an outbound-capable managed agent host and a BB host). Three empirical findings directly shaped the architecture:

1. **Reverse connectivity can look "open" at TCP while failing at HTTP:**
   - Outbound connectivity from the remote agent host to the BB host succeeded cleanly across ICMP, TCP, HTTP health checks, binary file upload (1 KiB payload verified bit-for-bit via SHA-256), and long-lived SSE streams.
   - Reverse probes from the BB host to the remote agent host had ICMP dropped and TCP `connect()` accepted by an intermediate egress/access gateway, yet actual HTTP `POST` requests were rejected with `HTTP 403` by network policy.
   - **Implication:** Outbound-initiated **SSE (`GET /v1/events/stream`)** and **cursor long-polling (`GET /v1/events/poll`)** must be first-class delivery modes; reverse Webhooks cannot be assumed to work in managed/segmented networks.

2. **Managed agent gateways are commonly loopback-only and non-restartable:**
   - In managed deployments, external agent gateways frequently bind strictly to `127.0.0.1` with inbound webhook hooks disabled and gateway restarts restricted to administrators.
   - However, running a lightweight local background process that opens an outbound SSE stream and invokes the agent's local CLI wakeup command (for example, `openclaw system event --text "..." --mode now`) worked out of the box with **< 2 second end-to-end delivery latency** and zero gateway configuration changes.
   - **Implication:** The remote CLI's `watch` command must accept a generic `--on-event-cmd` hook (and environment variable equivalent) so any agent or automation system can wire its own local wakeup command without writing an agent-specific plugin.

3. **SSE client socket timeout caveat:**
   - In Python `urllib` / `http.client`, passing `timeout=0` configures a non-blocking socket and immediately fails SSE reads. Long-lived SSE readers must use an explicit read timeout compatible with server keepalive heartbeats (or `timeout=None` with heartbeat watchdog) plus automatic reconnect using `Last-Event-ID` / local cursor persistence.

## 4. BB Plugin SDK Primary-Source Findings

Verified against `@get-bb/plugin-sdk` (`0.6.75`, `bb-fork-v0.47.0-20261029.1`, `bundled-types/bb-plugin-sdk.d.ts` and `bb-plugin-authoring` references):

- **Native plugin vs. external CLI wrapper:** Building the server side as a **headless BB plugin** (`bb-plugin-remote-bridge`, plugin ID `remote-bridge`) eliminates polling `bb` CLI subprocesses and gives direct access to:
  - **Lifecycle events (`bb.events.on`):** `thread.created`, `thread.active`, `thread.idle` (includes `lastAssistantText`), `thread.failed` (includes `error`), `thread.archived`, `thread.deleted`, and `interaction.pending` (stable in SDK `0.6.75`; newer BB runtimes also add `experimental_thread.settled`). Note that events missed while a plugin is unloaded are not replayed by core.
  - **HTTP & WebSocket surface (`bb.http.route`, `bb.http.experimental_websocket`):** Mounted under `/api/v1/plugins/remote-bridge/http/<path>`.
    - **Critical routing contract:** `bb.http.route` performs **exact path matching** (`:` and `*` are literal characters, not path parameters). All dynamic identifiers (`threadId`, `fileId`, `subscriptionId`) must therefore be passed via query parameters or JSON request bodies.
    - **Auth modes:** `"token"` enforces BB's per-plugin token (`x-bb-plugin-token` header or `?token=`), while `"none"` delegates authentication to the plugin handler. To support **scoped/rotatable Bearer tokens**, **strict header-only auth (rejecting `?token=` query strings to keep secrets out of proxy logs)**, and **optional compatibility with `x-bb-plugin-token`**, routes can enforce authentication inside a shared plugin auth middleware.
  - **Durable plugin storage (`bb.storage.database()`, `bb.storage.migrate`):** Provides a plugin-owned WAL SQLite database (`data.db`) with append-only ordered migrations—ideal for the monotonic cursor event log, scoped token hashes, file metadata/TTL registry, webhook subscriptions, and delivery logs.
  - **Core SDK (`bb.sdk`):** `projects.list`, `projects.attachments.upload/read`, `threads.list/get/spawn/send/stop/output/timeline/interactions.list/interactions.respond/storageFiles/storageLocation`, and `files.read`.
  - **Manifest isolation:** Setting `"skills": []` in `package.json` prevents the external client skill (meant for remote agents) from being auto-injected into local BB threads.
- **Collection integration (`bb-plugins`):** Every member in `.bb/plugins.json` is installed individually on demand (`bb plugin install git:<repo>@main --plugin remote-bridge`), so `remote-bridge` can live cleanly inside `bb-plugins` as an **optional** plugin while still participating in the repository's standard CI (`typecheck`, `test`, `build`, `gitleaks`).

## 5. Security & Authentication Model

1. **Minimal reverse-proxy exposure:** Keep BB Server bound to `127.0.0.1`. Reverse proxies (Caddy/Nginx) should forward **only** `/api/v1/plugins/remote-bridge/http/*` over HTTPS, never exposing the full BB server API.
2. **Header-only, scoped, rotatable credentials:**
   - Tokens are passed strictly via `Authorization: Bearer <token>` (never query parameters).
   - Store only SHA-256 hashes (or HMAC-verified credentials) in SQLite; raw token values are shown once on creation and never logged.
   - Support least-privilege scopes: `threads:read`, `threads:write`, `files:read`, `files:write`, `events:read`, `admin`.
   - Support independent token revocation and rotation without downtime.
3. **File transfer boundaries:**
   - Uploaded files are stored in a plugin-owned staging directory indexed by random UUID `fileId` with SHA-256 checksum, configurable size cap (default 50 MiB), and TTL expiration cleanup.
   - Downloads strictly reject path traversal (`..`, absolute paths, symlink escapes outside authorized thread storage) and serve responses with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff` to prevent HTML/SVG XSS.
4. **Loop guard & Webhook SSRF protection:**
   - Events carry monotonic `cursor` (`event_id`), `origin` metadata, and `Idempotency-Key` headers on webhook deliveries to prevent ping-pong loops between two autonomous agents.
   - Outbound webhook targets (optional mode for bidirectional networks) require admin scope and static origin/host allowlist configuration, with optional HMAC-SHA256 (`X-Bridge-Signature-256`) signing and bounded exponential-backoff retries.
5. **Open-source hygiene:** Zero hardcoded IPs, private hostnames, internal proxy settings, or credentials in repository code, examples, or docs.
