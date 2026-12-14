---
name: bb-remote
description: Control a remote BB instance via bb-remote.py (list projects and threads, dispatch tasks, exchange HTML/image/Word/PDF files, answer pending interactions, and subscribe to real-time SSE or polled lifecycle events). Use when the user asks to inspect, message, spawn, attach files to, or monitor threads on a remote BB host.
---

# BB Remote Bridge Skill

Use the bundled zero-dependency CLI (`bb-remote.py`, located in the same directory as this `SKILL.md`) to interact with a remote BB instance running the optional `remote-bridge` plugin.

## Configuration

The CLI reads credentials in priority order:

1. Flags: `--url`, `--token`, `--ca-cert`, `--config`
2. Environment variables: `BB_REMOTE_URL`, `BB_REMOTE_TOKEN`, `BB_REMOTE_CA_CERT`, `BB_REMOTE_CONFIG`
3. Config file (`0600`): `~/.config/bb-remote/config.json`:
   ```json
   {
     "url": "https://your-bb-host.example.com/api/v1/plugins/remote-bridge/http",
     "token": "bbrb_tok_...",
     "caCert": "/path/to/private-ca.crt"
   }
   ```
   (`caCert` is optional and only needed when connecting to an HTTPS bridge signed by a private root CA; TLS certificate and hostname/IP verification remain strictly enforced.)

Never echo, commit, or pass tokens in URL query strings (`?token=` is rejected by the server).

## Core Workflows

Assuming `CLI="python3 ~/.agents/skills/bb-remote/bb-remote.py"` (adjust to where this skill is installed):

### 1. Check connectivity and discover projects/threads
```bash
$CLI health
$CLI projects
$CLI threads --limit 20
$CLI threads --project <projectId> --limit 20
$CLI thread <threadId> --timeline --timeline-limit 20
$CLI output <threadId>
```

### 2. Dispatch a new task or follow up

When `health` reports `"dispatchEnabled": true` (and especially when `"dispatchOnly": true`, which disables direct `spawn` with arbitrary models), **always use `dispatch`** so the BB host selects provider/model/concurrency/cooldowns from the operator's routing config:
```bash
# Routine / clear-scope task
$CLI dispatch --project <projectId> --difficulty simple --task "Verify tests and report failures."

# Moderate or high-risk task
$CLI dispatch --project <projectId> --difficulty medium --task "Refactor session isolation and add regression tests."
$CLI dispatch --project <projectId> --difficulty complex --task "Investigate cross-service race condition."

# Advisor consultation (do not pass --difficulty)
$CLI dispatch --project <projectId> --purpose advise --task "Compare SSE vs WebSocket for our gateway."
$CLI dispatch --project <projectId> --purpose advise --advisor <alias> --task "Review this architecture."

# Preview routing without creating a thread
$CLI dispatch --project <projectId> --difficulty simple --task "Preview" --dry-run
```

If `"dispatchOnly"` is `false`, direct `spawn` is also available:
```bash
$CLI spawn --project <projectId> --title "Analyze report" --prompt "Review the attached PDF and summarize risks."
```

Follow-ups and cancellation:
```bash
$CLI send <threadId> --message "Focus on section 3 and export an HTML summary."
$CLI stop <threadId>
```

### 3. Exchange binary / rich files (HTML, images, Word, PDF)
Upload a local file first to receive a `fileId` (and SHA-256 checksum), then pass `--file-id` to `spawn` or `send`:
```bash
$CLI upload ./brief.pdf
# -> {"ok": true, "fileId": "fil_...", "sha256": "...", ...}

$CLI spawn --project <projectId> --prompt "Summarize this PDF" --file-id fil_...
```

List and download files produced in a BB thread's storage directory:
```bash
$CLI thread-files <threadId>
$CLI thread-download <threadId> reports/summary.html --output ./summary.html
```

Download a staged file by ID:
```bash
$CLI download <fileId> --output ./artifact.bin
```

### 4. Resolve pending interactions
```bash
$CLI interactions <threadId>
$CLI respond <threadId> <interactionId> --value-json '{"approved": true}'
```

### 5. Real-time event subscription (SSE watch) & polling fallback

**Preferred (real-time push over outbound SSE, works behind unidirectional networks and loopback-only gateways):**
Pass `--only-owned` so you only receive lifecycle callbacks (`thread.idle`, `thread.failed`, `interaction.pending`) for threads **you spawned** (or claimed with `send --watch`), avoiding noise from unrelated local BB chats—while still receiving explicit local `custom.notify` pushes (such as daily reports and pushed files):
```bash
$CLI watch \
  --only-owned \
  --cursor-file ~/.local/state/bb-remote/events.cursor \
  --types thread.idle,thread.failed,interaction.pending,custom.notify \
  --on-event-cmd 'your-local-notify-command "$BB_EVENT_SUMMARY"'
```

For each event, `--on-event-cmd` receives the full JSON event on `stdin` (for `custom.notify`, full Markdown body is in `payload.message` and attached files are in `payload.files[].fileId`) plus environment variables:
- `BB_EVENT_CURSOR`
- `BB_EVENT_TYPE`
- `BB_EVENT_THREAD_ID`
- `BB_EVENT_PROJECT_ID`
- `BB_EVENT_TITLE`
- `BB_EVENT_SUMMARY`

Example hook for OpenClaw (replace `<session-key>` with your target session):
```bash
$CLI watch \
  --only-owned \
  --cursor-file ~/.local/state/bb-remote/events.cursor \
  --types thread.idle,thread.failed,interaction.pending,custom.notify \
  --on-event-cmd 'openclaw system event --text "$BB_EVENT_SUMMARY" --mode now --session-key "<session-key>"'
```

**Fallback (cron / scheduled cursor polling):**
```bash
$CLI poll --only-owned --cursor-file ~/.local/state/bb-remote/events.cursor --types thread.idle,thread.failed,interaction.pending,custom.notify
```

## Long-running watcher (production)

`watch` is designed as a long-lived SSE listener process. In agent-hosted session runtimes (OpenClaw, Claude Code, etc.), do **not** start it as a foreground exec step: the runtime reaps child processes it spawned when the session turn ends, `watch` receives `SIGTERM`, and event listening silently stops (reproduced twice in an OpenClaw environment: one run survived 19 minutes, another only 1 minute).

1. **Detach from the session lifecycle.** Linux: prefer `setsid -f` (creates a new session/process group so runtimes that kill the entire exec process group cannot reap `watch`) or a `systemd --user` service; macOS: `nohup ... &` or a `launchd` agent; Windows: a Scheduled Task or NSSM.
   ```bash
   mkdir -p ~/.local/state/bb-remote
   setsid -f python3 ~/.agents/skills/bb-remote/bb-remote.py watch \
     --only-owned \
     --cursor-file ~/.local/state/bb-remote/events.cursor \
     --types thread.idle,thread.failed,interaction.pending,custom.notify \
     --on-event-cmd 'timeout 30 openclaw system event --text "$BB_EVENT_SUMMARY" --mode now --session-key "<session-key>"' \
     </dev/null > ~/.local/state/bb-remote/watch.log 2>&1
   ```
2. **Keep `--on-event-cmd` lightweight and timeout-guarded.** If the callback calls a local agent CLI (e.g. `openclaw system event`), wrap it in a timeout (`timeout 30 ...` on Linux; `gtimeout` via Homebrew coreutils on macOS) and keep the work inside minimal so a slow or hung callback cannot stall the SSE read loop.
3. **Resume from the cursor file.** `watch` persists the cursor continuously (in-process reconnects already resume via `Last-Event-ID`), so across a process restart the same `--cursor-file` path prevents missed or replayed events. After an unexpected exit, backfill the interrupted window with a one-shot `poll` using the same cursor file, then restart `watch`:
   ```bash
   $CLI poll --only-owned --cursor-file ~/.local/state/bb-remote/events.cursor --types thread.idle,thread.failed,interaction.pending,custom.notify
   nohup $CLI watch --only-owned --cursor-file ~/.local/state/bb-remote/events.cursor --types thread.idle,thread.failed,interaction.pending,custom.notify --on-event-cmd '...' > ~/.local/state/bb-remote/watch.log 2>&1 &
   ```
4. **Verify.** After starting, confirm the watcher detached from the session: `ps aux | grep bb-remote` (Windows: `Get-Process python*`), and confirm the cursor file advances as events are consumed.
