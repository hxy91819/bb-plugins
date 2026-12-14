---
name: remote-bridge-notify
description: Push proactive notifications, daily reports, or files (HTML, images, Word, PDF) from a local BB thread to connected remote agents (such as OpenClaw) via `bb remote-bridge notify`. Use when the user asks to notify, send a report, or push a file to a connected remote agent, or at the end of a scheduled BB job that delivers results externally.
---

# Push Notifications & Reports to Remote Agents

When the optional `remote-bridge` plugin is installed and a remote agent is watching events over SSE/poll, push proactive updates directly from BB with `bb remote-bridge notify`.

## Usage

### Short notification
```bash
bb remote-bridge notify \
  --title "Task update" \
  --message "Build finished and staging verification passed."
```

### Long Markdown report (e.g., daily summary)
Write the report to a file (or use an existing file) and pass `--message-file` (inline limit 256 KiB):
```bash
bb remote-bridge notify \
  --title "Agent Daily Report" \
  --message-file "$BB_THREAD_STORAGE/daily-report.md"
```

### Push files (HTML, images, Word, PDF)
Pass `--file <path>` (repeatable). Each file is automatically staged with SHA-256 and TTL, and its `fileId` is included in `payload.files` so the remote agent can download it via `bb-remote.py download <fileId> -o <path>`:
```bash
bb remote-bridge notify \
  --title "Audit Report Ready" \
  --message "Attached HTML report and PDF summary." \
  --file "$BB_THREAD_STORAGE/report.html" \
  --file "$BB_THREAD_STORAGE/summary.pdf"
```

### Target a specific connected client (optional)
By default `custom.notify` is delivered to all subscribed clients. To target one client token by name or token ID:
```bash
bb remote-bridge notify \
  --title "Direct update" \
  --message "Ready for review" \
  --target openclaw-remote
```

## Notes
- This pushes a `custom.notify` event over the bridge's existing encrypted event stream; no outbound IP or client credentials are needed inside the BB thread.
- Remote clients running with `--only-owned` still receive `custom.notify` events (while unrelated local BB thread noise stays filtered out).
