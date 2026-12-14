# Bootstrap Install Prompt for Remote Agents (OpenClaw / Claude Code / Codex / Any CLI Agent)

Send this prompt (or its raw GitHub URL) to your remote agent along with your `BB_REMOTE_URL` and `BB_REMOTE_TOKEN`. The agent will download the universal `bb-remote` skill and zero-dependency Python 3 CLI, configure credentials safely, verify connectivity, and optionally start real-time SSE event notifications.

---

```text
Please install and configure the `bb-remote` skill on this machine so you can control my remote BB instance and receive real-time task notifications.

Inputs:
- BB_REMOTE_URL: <YOUR_BB_BRIDGE_URL, e.g. https://bb.example.com/api/v1/plugins/remote-bridge/http>
- BB_REMOTE_TOKEN: <YOUR_SCOPED_BEARER_TOKEN>
- BB_REMOTE_CA_CERT_PEM: <OPTIONAL: private root CA public PEM if using self-hosted HTTPS; omit for public CA>
- SOURCE_BASE: https://raw.githubusercontent.com/hxy91819/bb-plugins/main/plugins/remote-bridge/clients/bb-remote
- ENABLE_WATCHER: <yes | no> (if yes, also provide your local wakeup command or ask me to confirm)

Steps:
1. Choose your standard local skills directory (for example `~/.agents/skills/bb-remote` or your agent's configured skills directory) and create it.
2. Download these two files from `SOURCE_BASE` into that directory:
   - `SKILL.md` (`$SOURCE_BASE/SKILL.md`)
   - `bb-remote.py` (`$SOURCE_BASE/bb-remote.py`, mark executable `chmod +x`)
   Verify `python3 --version` (Python 3.9+ standard library only, no pip install needed).
3. If `BB_REMOTE_CA_CERT_PEM` was provided, save it to `~/.config/bb-remote/ca.crt` (`chmod 644`) and set `"caCert": "~/.config/bb-remote/ca.crt"` in config.
   Save credentials securely to `~/.config/bb-remote/config.json` with `chmod 600` (never print the full token in chat or logs, and never put it in URL query strings):
   ```json
   {
     "url": "<BB_REMOTE_URL>",
     "token": "<BB_REMOTE_TOKEN>",
     "caCert": "~/.config/bb-remote/ca.crt"
   }
   ```
   (Omit `"caCert"` when using a publicly trusted certificate.)
4. Read the downloaded `SKILL.md` and run a smoke check:
   - `python3 <skill-dir>/bb-remote.py health`
   - `python3 <skill-dir>/bb-remote.py projects`
5. If `ENABLE_WATCHER` is `yes`:
   - Start a background SSE watcher using `bb-remote.py watch --only-owned` with `--cursor-file ~/.local/state/bb-remote/events.cursor` and `--types thread.idle,thread.failed,interaction.pending,custom.notify` (so you only get callbacks for threads spawned/claimed by this token plus explicit `custom.notify` pushes).
   - Wire `--on-event-cmd` to this agent's local wakeup/notification command.
     - For OpenClaw: `--on-event-cmd 'openclaw system event --text "$BB_EVENT_SUMMARY" --mode now --session-key "<current-session-key>"'`
     - For other agents/environments: use the appropriate local notification or inbox command, or fall back to scheduled `bb-remote.py poll --only-owned --cursor-file ...`.
6. Report back: installed skill path, `health` scopes & `latestCursor`, accessible project count, and watcher status (without revealing the token).
```
