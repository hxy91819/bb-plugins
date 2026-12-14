#!/usr/bin/env python3
"""Zero-dependency CLI client for BB Remote Bridge (bb-plugin-remote-bridge)."""

from __future__ import annotations

import argparse
import http.client
import json
import mimetypes
import os
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any


DEFAULT_CONFIG_PATH = Path.home() / ".config" / "bb-remote" / "config.json"


class BridgeClient:
    def __init__(self, base_url: str, token: str, ca_cert: str | None = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token.strip()
        self.ca_cert = ca_cert.strip() if ca_cert else None
        self.ssl_context: ssl.SSLContext | None = None
        if self.ca_cert:
            ca_path = Path(self.ca_cert).expanduser()
            if not ca_path.is_file():
                raise SystemExit(f"CA certificate file not found: {ca_path}")
            self.ssl_context = ssl.create_default_context(cafile=str(ca_path))

    @classmethod
    def from_args(cls, args: argparse.Namespace) -> "BridgeClient":
        cfg_path = Path(
            args.config or os.environ.get("BB_REMOTE_CONFIG") or str(DEFAULT_CONFIG_PATH)
        ).expanduser()
        file_cfg: dict[str, Any] = {}
        if cfg_path.is_file():
            try:
                file_cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
            except Exception as exc:
                raise SystemExit(f"Failed to read config {cfg_path}: {exc}") from exc

        url = (
            args.url
            or os.environ.get("BB_REMOTE_URL")
            or str(file_cfg.get("url") or "")
        ).rstrip("/")
        token = (
            args.token
            or os.environ.get("BB_REMOTE_TOKEN")
            or str(file_cfg.get("token") or "")
        ).strip()
        ca_cert = (
            args.ca_cert
            or os.environ.get("BB_REMOTE_CA_CERT")
            or str(file_cfg.get("caCert") or "")
        ).strip() or None

        if not url:
            raise SystemExit(
                "Missing bridge URL. Set BB_REMOTE_URL, pass --url, or configure ~/.config/bb-remote/config.json"
            )
        if not token:
            raise SystemExit(
                "Missing bearer token. Set BB_REMOTE_TOKEN, pass --token, or configure ~/.config/bb-remote/config.json"
            )
        return cls(url, token, ca_cert=ca_cert)

    def request_raw(
        self,
        method: str,
        path: str,
        *,
        query: dict[str, Any] | None = None,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
        timeout: float = 30.0,
    ) -> tuple[int, dict[str, str], bytes]:
        qs = ""
        if query:
            filtered = {k: str(v) for k, v in query.items() if v is not None and v != ""}
            if filtered:
                qs = "?" + urllib.parse.urlencode(filtered)
        full_url = f"{self.base_url}{path}{qs}"
        req_headers = {"Authorization": f"Bearer {self.token}"}
        if headers:
            req_headers.update(headers)
        req = urllib.request.Request(full_url, data=body, headers=req_headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=self.ssl_context) as resp:
                return resp.status, dict(resp.headers.items()), resp.read()
        except urllib.error.HTTPError as err:
            err_body = err.read().decode("utf-8", errors="replace")
            sys.stderr.write(f"HTTP {err.code}: {err_body}\n")
            raise SystemExit(1) from err
        except urllib.error.URLError as err:
            sys.stderr.write(f"Request failed: {err}\n")
            raise SystemExit(1) from err

    def request_json(
        self,
        method: str,
        path: str,
        *,
        query: dict[str, Any] | None = None,
        json_body: Any | None = None,
        timeout: float = 30.0,
    ) -> Any:
        body: bytes | None = None
        headers: dict[str, str] = {}
        if json_body is not None:
            body = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"
        _, _, raw = self.request_raw(
            method,
            path,
            query=query,
            body=body,
            headers=headers,
            timeout=timeout,
        )
        return json.loads(raw.decode("utf-8"))

    def watch(self, args: argparse.Namespace) -> None:
        cursor_path = Path(args.cursor_file).expanduser() if args.cursor_file else None
        cursor = args.after if args.after is not None else read_cursor_file(cursor_path)
        on_event_cmd = args.on_event_cmd or os.environ.get("BB_REMOTE_ON_EVENT_CMD")
        base_delay = max(0.05, float(args.reconnect_delay))
        max_delay = max(base_delay, float(args.max_reconnect_delay))
        read_timeout = max(5.0, float(args.read_timeout))
        delay = base_delay

        parsed_base = urllib.parse.urlparse(self.base_url)
        is_https = parsed_base.scheme == "https"
        host = parsed_base.hostname
        if not host:
            raise SystemExit(f"Invalid URL: {self.base_url}")
        port = parsed_base.port or (443 if is_https else 80)
        base_path = parsed_base.path.rstrip("/")

        query_params: dict[str, str] = {}
        if args.types:
            query_params["types"] = args.types
        if args.thread_id:
            query_params["threadId"] = args.thread_id
        if args.only_owned:
            query_params["onlyOwned"] = "1"

        while True:
            conn: http.client.HTTPConnection | None = None
            try:
                if is_https:
                    conn = http.client.HTTPSConnection(
                        host, port, timeout=read_timeout, context=self.ssl_context
                    )
                else:
                    conn = http.client.HTTPConnection(host, port, timeout=read_timeout)

                q = dict(query_params)
                if cursor > 0:
                    q["after"] = str(cursor)
                qs = ("?" + urllib.parse.urlencode(q)) if q else ""
                req_path = f"{base_path}/v1/events/stream{qs}"
                headers = {
                    "Authorization": f"Bearer {self.token}",
                    "Accept": "text/event-stream",
                    "Cache-Control": "no-cache",
                }
                if cursor > 0:
                    headers["Last-Event-ID"] = str(cursor)

                conn.request("GET", req_path, headers=headers)
                resp = conn.getresponse()
                if resp.status != 200:
                    detail = resp.read().decode("utf-8", errors="replace")
                    raise RuntimeError(f"SSE HTTP {resp.status}: {detail}")

                delay = base_delay
                event_id: str | None = None
                event_name = "message"
                data_lines: list[str] = []

                while True:
                    raw_line = resp.readline()
                    if not raw_line:
                        break
                    line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
                    if line == "":
                        if data_lines:
                            raw_data = "\n".join(data_lines)
                            if event_name != "connected":
                                try:
                                    parsed = json.loads(raw_data)
                                except Exception:
                                    parsed = {
                                        "cursor": int(event_id) if event_id and event_id.isdigit() else cursor,
                                        "type": event_name,
                                        "summary": raw_data,
                                        "payload": {"raw": raw_data},
                                    }
                                ok = dispatch_event_hook(on_event_cmd, parsed)
                                if ok:
                                    ev_cursor = parsed.get("cursor")
                                    candidate = (
                                        ev_cursor
                                        if isinstance(ev_cursor, int)
                                        else (int(event_id) if event_id and event_id.isdigit() else 0)
                                    )
                                    if candidate > cursor:
                                        cursor = candidate
                                        write_cursor_file(cursor_path, cursor)
                        event_id = None
                        event_name = "message"
                        data_lines = []
                        continue
                    if line.startswith(":"):
                        continue
                    if ":" in line:
                        field, value = line.split(":", 1)
                        if value.startswith(" "):
                            value = value[1:]
                    else:
                        field, value = line, ""
                    if field == "id":
                        event_id = value
                    elif field == "event":
                        event_name = value
                    elif field == "data":
                        data_lines.append(value)
            except KeyboardInterrupt:
                return
            except Exception as exc:
                sys.stderr.write(f"[bb-remote] watch disconnected: {exc}; reconnecting in {delay:.1f}s\n")
                sys.stderr.flush()
            finally:
                if conn is not None:
                    try:
                        conn.close()
                    except Exception:
                        pass
            try:
                time.sleep(delay)
            except KeyboardInterrupt:
                return
            delay = min(max_delay, delay * 2)


def print_json(data: Any) -> None:
    sys.stdout.write(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    sys.stdout.flush()


def read_cursor_file(path: Path | None) -> int:
    if path is None or not path.is_file():
        return 0
    try:
        val = int(path.read_text(encoding="utf-8").strip())
        return max(0, val)
    except Exception:
        return 0


def write_cursor_file(path: Path | None, cursor: int) -> None:
    if path is None:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(f"{cursor}\n", encoding="utf-8")
    os.replace(tmp, path)


def read_text_arg(inline: str | None, file_path: str | None, label: str) -> str:
    if inline:
        return inline
    if file_path:
        return Path(file_path).read_text(encoding="utf-8")
    raise SystemExit(f"Either --{label} or --{label}-file is required")


def dispatch_event_hook(on_event_cmd: str | None, event_obj: dict[str, Any]) -> bool:
    raw_json = json.dumps(event_obj, ensure_ascii=False)
    if not on_event_cmd:
        sys.stdout.write(raw_json + "\n")
        sys.stdout.flush()
        return True

    env = dict(os.environ)
    env["BB_EVENT_CURSOR"] = str(event_obj.get("cursor", ""))
    env["BB_EVENT_TYPE"] = str(event_obj.get("type", ""))
    env["BB_EVENT_THREAD_ID"] = str(event_obj.get("threadId") or "")
    env["BB_EVENT_PROJECT_ID"] = str(event_obj.get("projectId") or "")
    env["BB_EVENT_SUMMARY"] = str(event_obj.get("summary") or "")
    payload = event_obj.get("payload")
    if isinstance(payload, dict):
        env["BB_EVENT_TITLE"] = str(payload.get("title") or "")
    proc = subprocess.run(
        on_event_cmd,
        shell=True,
        input=raw_json.encode("utf-8"),
        env=env,
        check=False,
    )
    if proc.returncode != 0:
        sys.stderr.write(
            f"[bb-remote] on-event-cmd exited with code {proc.returncode} for cursor={env['BB_EVENT_CURSOR']}\n"
        )
        sys.stderr.flush()
        return False
    return True


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="bb-remote",
        description="Universal zero-dependency CLI for BB Remote Bridge",
    )
    parser.add_argument("--url", help="Base URL of BB Remote Bridge (e.g. https://host/api/v1/plugins/remote-bridge/http)")
    parser.add_argument("--token", help="Bearer token (or set BB_REMOTE_TOKEN)")
    parser.add_argument("--ca-cert", dest="ca_cert", help="Path to custom private CA PEM certificate for strict HTTPS verification (or set BB_REMOTE_CA_CERT)")
    parser.add_argument("--config", help="Path to JSON config file (default ~/.config/bb-remote/config.json)")

    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("health", help="Check bridge connectivity and active token scopes")
    sub.add_parser("projects", help="List accessible BB projects")

    p_threads = sub.add_parser("threads", help="List BB threads")
    p_threads.add_argument("--project", dest="project_id")
    p_threads.add_argument("--limit", type=int)
    p_threads.add_argument("--offset", type=int)
    p_threads.add_argument("--include-archived", action="store_true")
    p_threads.add_argument("--include-hidden", action="store_true")

    p_thread = sub.add_parser("thread", help="Get details for one thread")
    p_thread.add_argument("id")
    p_thread.add_argument("--timeline", action="store_true")
    p_thread.add_argument("--timeline-limit", type=int)

    p_out = sub.add_parser("output", help="Get final assistant output of a thread")
    p_out.add_argument("id")

    p_spawn = sub.add_parser("spawn", help="Spawn a new BB thread directly (disabled when server enforces dispatchOnly)")
    p_spawn.add_argument("--project", required=True, dest="project_id")
    p_spawn.add_argument("--prompt")
    p_spawn.add_argument("--prompt-file")
    p_spawn.add_argument("--title")
    p_spawn.add_argument("--environment", dest="environment_id")
    p_spawn.add_argument("--provider", dest="provider_id")
    p_spawn.add_argument("--model")
    p_spawn.add_argument("--reasoning", dest="reasoning_level")
    p_spawn.add_argument("--permission-mode", choices=["accept-edits", "auto", "full"])
    p_spawn.add_argument("--file-id", action="append", dest="file_ids", default=[])
    p_spawn.add_argument("--origin-tag")

    p_dispatch = sub.add_parser("dispatch", help="Dispatch a new BB thread via server-side routing config (simple|medium|complex|advise)")
    p_dispatch.add_argument("--project", required=True, dest="project_id")
    p_dispatch.add_argument("--difficulty", choices=["simple", "medium", "complex"])
    p_dispatch.add_argument("--purpose", choices=["work", "review", "advise"], default="work")
    p_dispatch.add_argument("--advisor")
    p_dispatch.add_argument("--task")
    p_dispatch.add_argument("--task-file")
    p_dispatch.add_argument("--title")
    p_dispatch.add_argument("--environment", dest="environment_id")
    p_dispatch.add_argument("--reasoning", dest="reasoning_level")
    p_dispatch.add_argument("--permission-mode", choices=["accept-edits", "auto", "full"])
    p_dispatch.add_argument("--file-id", action="append", dest="file_ids", default=[])
    p_dispatch.add_argument("--origin-tag")
    p_dispatch.add_argument("--dry-run", action="store_true")

    p_send = sub.add_parser("send", help="Send a follow-up message to an existing thread")
    p_send.add_argument("thread_id")
    p_send.add_argument("--message")
    p_send.add_argument("--message-file")
    p_send.add_argument("--file-id", action="append", dest="file_ids", default=[])
    p_send.add_argument("--origin-tag")
    p_send.add_argument("--watch", action="store_true", help="Claim ownership so --only-owned receives lifecycle events for this thread")

    p_stop = sub.add_parser("stop", help="Stop a running thread")
    p_stop.add_argument("thread_id")

    p_ints = sub.add_parser("interactions", help="List pending interactions on a thread")
    p_ints.add_argument("thread_id")

    p_resp = sub.add_parser("respond", help="Respond to a pending interaction")
    p_resp.add_argument("thread_id")
    p_resp.add_argument("interaction_id")
    p_resp.add_argument("--value-json", required=True, help="JSON value to submit")

    p_up = sub.add_parser("upload", help="Upload a local binary/text file and receive a fileId")
    p_up.add_argument("path")
    p_up.add_argument("--filename")
    p_up.add_argument("--mime-type")

    p_down = sub.add_parser("download", help="Download a staged file by fileId")
    p_down.add_argument("file_id")
    p_down.add_argument("--output", "-o", required=True)

    p_tf = sub.add_parser("thread-files", help="List files in a thread's storage directory")
    p_tf.add_argument("thread_id")

    p_td = sub.add_parser("thread-download", help="Download a file from a thread's storage directory")
    p_td.add_argument("thread_id")
    p_td.add_argument("remote_path")
    p_td.add_argument("--output", "-o", required=True)

    p_poll = sub.add_parser("poll", help="Poll cursor events (supports long-poll wait)")
    p_poll.add_argument("--after", type=int)
    p_poll.add_argument("--cursor-file")
    p_poll.add_argument("--wait", type=int, default=0)
    p_poll.add_argument("--limit", type=int, default=50)
    p_poll.add_argument("--types")
    p_poll.add_argument("--thread-id")
    p_poll.add_argument("--only-owned", action="store_true", help="Only receive thread events for threads spawned/claimed by this token (custom.notify still passes)")

    p_watch = sub.add_parser("watch", help="Stream live events over SSE with auto-reconnect and optional hook command")
    p_watch.add_argument("--after", type=int)
    p_watch.add_argument("--cursor-file")
    p_watch.add_argument("--types")
    p_watch.add_argument("--thread-id")
    p_watch.add_argument("--only-owned", action="store_true", help="Only receive thread events for threads spawned/claimed by this token (custom.notify still passes)")
    p_watch.add_argument("--on-event-cmd", help="Shell command invoked for each event (event JSON on stdin + BB_EVENT_* env)")
    p_watch.add_argument("--reconnect-delay", type=float, default=1.0)
    p_watch.add_argument("--max-reconnect-delay", type=float, default=30.0)
    p_watch.add_argument("--read-timeout", type=float, default=45.0)

    return parser


def main(argv: list[str] | None = None) -> None:
    parser = build_parser()
    args = parser.parse_args(argv)
    client = BridgeClient.from_args(args)

    cmd = args.command
    if cmd == "health":
        print_json(client.request_json("GET", "/v1/health"))
    elif cmd == "projects":
        print_json(client.request_json("GET", "/v1/projects"))
    elif cmd == "threads":
        print_json(
            client.request_json(
                "GET",
                "/v1/threads",
                query={
                    "projectId": args.project_id,
                    "limit": args.limit,
                    "offset": args.offset,
                    "includeArchived": "1" if args.include_archived else None,
                    "includeHidden": "1" if args.include_hidden else None,
                },
            )
        )
    elif cmd == "thread":
        print_json(
            client.request_json(
                "GET",
                "/v1/thread",
                query={
                    "id": args.id,
                    "includeTimeline": "1" if args.timeline else None,
                    "timelineLimit": args.timeline_limit,
                },
            )
        )
    elif cmd == "output":
        print_json(client.request_json("GET", "/v1/thread/output", query={"id": args.id}))
    elif cmd == "spawn":
        prompt = read_text_arg(args.prompt, args.prompt_file, "prompt")
        payload: dict[str, Any] = {"projectId": args.project_id, "prompt": prompt}
        if args.title:
            payload["title"] = args.title
        if args.environment_id:
            payload["environmentId"] = args.environment_id
        if args.provider_id:
            payload["providerId"] = args.provider_id
        if args.model:
            payload["model"] = args.model
        if args.reasoning_level:
            payload["reasoningLevel"] = args.reasoning_level
        if args.permission_mode:
            payload["permissionMode"] = args.permission_mode
        if args.file_ids:
            payload["fileIds"] = args.file_ids
        if args.origin_tag:
            payload["originTag"] = args.origin_tag
        print_json(client.request_json("POST", "/v1/threads/spawn", json_body=payload))
    elif cmd == "dispatch":
        task = read_text_arg(args.task, args.task_file, "task")
        payload = {"projectId": args.project_id, "task": task, "purpose": args.purpose}
        if args.difficulty:
            payload["difficulty"] = args.difficulty
        if args.advisor:
            payload["advisor"] = args.advisor
        if args.title:
            payload["title"] = args.title
        if args.environment_id:
            payload["environmentId"] = args.environment_id
        if args.reasoning_level:
            payload["reasoningLevel"] = args.reasoning_level
        if args.permission_mode:
            payload["permissionMode"] = args.permission_mode
        if args.file_ids:
            payload["fileIds"] = args.file_ids
        if args.origin_tag:
            payload["originTag"] = args.origin_tag
        if args.dry_run:
            payload["dryRun"] = True
        print_json(client.request_json("POST", "/v1/threads/dispatch", json_body=payload))
    elif cmd == "send":
        message = read_text_arg(args.message, args.message_file, "message")
        payload = {"threadId": args.thread_id, "message": message}
        if args.file_ids:
            payload["fileIds"] = args.file_ids
        if args.origin_tag:
            payload["originTag"] = args.origin_tag
        if args.watch:
            payload["watch"] = True
        print_json(client.request_json("POST", "/v1/thread/send", json_body=payload))
    elif cmd == "stop":
        print_json(
            client.request_json("POST", "/v1/thread/stop", json_body={"threadId": args.thread_id})
        )
    elif cmd == "interactions":
        print_json(
            client.request_json("GET", "/v1/thread/interactions", query={"threadId": args.thread_id})
        )
    elif cmd == "respond":
        value = json.loads(args.value_json)
        print_json(
            client.request_json(
                "POST",
                "/v1/interaction/respond",
                json_body={
                    "threadId": args.thread_id,
                    "interactionId": args.interaction_id,
                    "value": value,
                },
            )
        )
    elif cmd == "upload":
        file_path = Path(args.path)
        data = file_path.read_bytes()
        filename = args.filename or file_path.name
        mime_type = (
            args.mime_type
            or mimetypes.guess_type(filename)[0]
            or "application/octet-stream"
        )
        _, _, raw = client.request_raw(
            "POST",
            "/v1/files/upload",
            body=data,
            headers={"Content-Type": mime_type, "X-Filename": filename},
            timeout=120.0,
        )
        print_json(json.loads(raw.decode("utf-8")))
    elif cmd == "download":
        _, _, raw = client.request_raw(
            "GET",
            "/v1/files/download",
            query={"id": args.file_id},
            timeout=120.0,
        )
        out = Path(args.output)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(raw)
        print_json({"ok": True, "fileId": args.file_id, "output": str(out), "size": len(raw)})
    elif cmd == "thread-files":
        print_json(
            client.request_json("GET", "/v1/files/thread-list", query={"threadId": args.thread_id})
        )
    elif cmd == "thread-download":
        _, _, raw = client.request_raw(
            "GET",
            "/v1/files/thread-download",
            query={"threadId": args.thread_id, "path": args.remote_path},
            timeout=120.0,
        )
        out = Path(args.output)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(raw)
        print_json(
            {
                "ok": True,
                "threadId": args.thread_id,
                "path": args.remote_path,
                "output": str(out),
                "size": len(raw),
            }
        )
    elif cmd == "poll":
        cursor_path = Path(args.cursor_file).expanduser() if args.cursor_file else None
        after = args.after if args.after is not None else read_cursor_file(cursor_path)
        result = client.request_json(
            "GET",
            "/v1/events/poll",
            query={
                "after": after,
                "wait": args.wait,
                "limit": args.limit,
                "types": args.types,
                "threadId": args.thread_id,
                "onlyOwned": "1" if args.only_owned else None,
            },
            timeout=max(30.0, float(args.wait) + 15.0),
        )
        next_cursor = result.get("nextCursor")
        if isinstance(next_cursor, int) and next_cursor > after:
            write_cursor_file(cursor_path, next_cursor)
        print_json(result)
    elif cmd == "watch":
        client.watch(args)


if __name__ == "__main__":
    main()
