import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = join(PLUGIN_DIR, "clients/bb-remote/bb-remote.py");
const TEST_TOKEN = "bbrb_tok_cli.secretvalue123";

function runCli(
  args: string[],
  env: Record<string, string>,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", [CLI_PATH, ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`CLI timed out: ${args.join(" ")}`));
    }, 10_000);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

test("bb-remote.py handles REST commands, binary upload/download sha256, cursor polling, and SSE watch reconnect with on-event-cmd", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "bb-remote-cli-test-"));
  const storedFiles = new Map<string, { filename: string; bytes: Buffer }>();
  let sseConnections = 0;
  const seenLastEventIds: string[] = [];
  let sawPollOnlyOwned = false;
  let sawWatchOnlyOwned = false;

  const server = createServer((req, res) => {
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${TEST_TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: { code: "unauthorized" } }));
      return;
    }

    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (req.method === "GET" && url.pathname === "/v1/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ ok: true, plugin: "remote-bridge", latestCursor: 2 }),
      );
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/projects") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          projects: [{ id: "proj_1", name: "Demo" }],
        }),
      );
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/threads/dispatch") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          projectId: string;
          difficulty?: string;
          purpose?: string;
          task: string;
        };
        res.writeHead(201, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            dryRun: false,
            threadId: "thr_cli_dispatch_1",
            selection: {
              project: body.projectId,
              difficulty: body.difficulty,
              purpose: body.purpose,
            },
          }),
        );
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/files/upload") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const bytes = Buffer.concat(chunks);
        const filename = String(req.headers["x-filename"] ?? "file.bin");
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        storedFiles.set("fil_demo_1", { filename, bytes });
        res.writeHead(201, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            fileId: "fil_demo_1",
            filename,
            size: bytes.length,
            sha256,
          }),
        );
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/files/download") {
      const id = url.searchParams.get("id") ?? "";
      const file = storedFiles.get(id);
      if (!file) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="${file.filename}"`,
      });
      res.end(file.bytes);
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/events/poll") {
      if (url.searchParams.get("onlyOwned") === "1") sawPollOnlyOwned = true;
      const after = Number.parseInt(url.searchParams.get("after") ?? "0", 10);
      const events =
        after < 1
          ? [
              {
                cursor: 1,
                type: "thread.idle",
                threadId: "thr_poll",
                summary: "[thread.idle] Poll demo",
                payload: {},
              },
            ]
          : [];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          events,
          nextCursor: events.length ? 1 : after,
          latestCursor: 1,
        }),
      );
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/events/stream") {
      if (url.searchParams.get("onlyOwned") === "1") sawWatchOnlyOwned = true;
      sseConnections += 1;
      const lastId = String(
        req.headers["last-event-id"] ?? url.searchParams.get("after") ?? "0",
      );
      seenLastEventIds.push(lastId);
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
      });
      res.write(`event: connected\ndata: {"ok":true}\n\n`);
      if (sseConnections === 1) {
        const ev1 = {
          cursor: 1,
          type: "thread.idle",
          threadId: "thr_sse_1",
          summary: "[thread.idle] First event",
          payload: { lastAssistantText: "Done 1" },
        };
        res.write(
          `id: 1\nevent: thread.idle\ndata: ${JSON.stringify(ev1)}\n\n`,
        );
        // Simulate server drop to exercise reconnect + Last-Event-ID
        setTimeout(() => res.end(), 60);
      } else {
        const ev2 = {
          cursor: 2,
          type: "interaction.pending",
          threadId: "thr_sse_2",
          summary: "[interaction.pending] Needs decision",
          payload: { interaction: { id: "int_9" } },
        };
        res.write(
          `id: 2\nevent: interaction.pending\ndata: ${JSON.stringify(ev2)}\n\n`,
        );
      }
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    BB_REMOTE_URL: baseUrl,
    BB_REMOTE_TOKEN: TEST_TOKEN,
  };

  try {
    // 1. Health & projects
    const health = await runCli(["health"], env);
    assert.equal(health.status, 0, health.stderr);
    assert.equal(JSON.parse(health.stdout).ok, true);

    const projects = await runCli(["projects"], env);
    assert.equal(projects.status, 0, projects.stderr);
    assert.equal(JSON.parse(projects.stdout).projects[0].id, "proj_1");

    const dispatched = await runCli(
      ["dispatch", "--project", "proj_1", "--difficulty", "simple", "--task", "Check status"],
      env,
    );
    assert.equal(dispatched.status, 0, dispatched.stderr);
    const dispatchJson = JSON.parse(dispatched.stdout) as {
      threadId: string;
      selection: { difficulty: string };
    };
    assert.equal(dispatchJson.threadId, "thr_cli_dispatch_1");
    assert.equal(dispatchJson.selection.difficulty, "simple");

    // 2. Binary upload + download sha256 match
    const sampleBytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x42]);
    const expectedSha = createHash("sha256").update(sampleBytes).digest("hex");
    const uploadFile = join(workDir, "sample.pdf");
    const downloadFile = join(workDir, "downloaded.pdf");
    await writeFile(uploadFile, sampleBytes);

    const upload = await runCli(["upload", uploadFile], env);
    assert.equal(upload.status, 0, upload.stderr);
    const uploadJson = JSON.parse(upload.stdout) as {
      fileId: string;
      sha256: string;
    };
    assert.equal(uploadJson.sha256, expectedSha);

    const download = await runCli(
      ["download", uploadJson.fileId, "--output", downloadFile],
      env,
    );
    assert.equal(download.status, 0, download.stderr);
    assert.deepEqual(await readFile(downloadFile), sampleBytes);

    // 3. Poll with cursor file persistence and --only-owned
    const pollCursor = join(workDir, "poll.cursor");
    const poll1 = await runCli(["poll", "--only-owned", "--cursor-file", pollCursor], env);
    assert.equal(poll1.status, 0, poll1.stderr);
    assert.equal(JSON.parse(poll1.stdout).events.length, 1);
    assert.equal(sawPollOnlyOwned, true);
    assert.equal((await readFile(pollCursor, "utf8")).trim(), "1");

    const poll2 = await runCli(["poll", "--cursor-file", pollCursor], env);
    assert.equal(poll2.status, 0, poll2.stderr);
    assert.equal(JSON.parse(poll2.stdout).events.length, 0);

    // 4. SSE watch + reconnect with Last-Event-ID + --on-event-cmd
    const watchCursor = join(workDir, "watch.cursor");
    const hookLog = join(workDir, "hook-events.jsonl");
    const onEventCmd = `python3 -c 'import os,sys,json; d=json.loads(sys.stdin.read()); open(sys.argv[1],"a").write(json.dumps({"cursor":os.environ.get("BB_EVENT_CURSOR"),"type":os.environ.get("BB_EVENT_TYPE"),"thread":os.environ.get("BB_EVENT_THREAD_ID"),"summary":os.environ.get("BB_EVENT_SUMMARY"),"raw_cursor":d["cursor"]})+"\\n")' ${JSON.stringify(hookLog)}`;

    const watcher = spawn(
      "python3",
      [
        CLI_PATH,
        "watch",
        "--only-owned",
        "--cursor-file",
        watchCursor,
        "--reconnect-delay",
        "0.1",
        "--on-event-cmd",
        onEventCmd,
      ],
      { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
    );

    try {
      const deadline = Date.now() + 4000;
      let lines: string[] = [];
      let cursorValue = "";
      while (Date.now() < deadline) {
        try {
          const content = await readFile(hookLog, "utf8");
          lines = content.trim().split("\n").filter(Boolean);
        } catch {
          // Wait for file creation
        }
        try {
          cursorValue = (await readFile(watchCursor, "utf8")).trim();
        } catch {
          // Wait for cursor persistence after on-event-cmd succeeds
        }
        if (lines.length >= 2 && cursorValue === "2") break;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      assert.equal(lines.length, 2, `Expected 2 hook events, got: ${lines}`);
      const first = JSON.parse(lines[0]) as Record<string, unknown>;
      const second = JSON.parse(lines[1]) as Record<string, unknown>;
      assert.equal(first.cursor, "1");
      assert.equal(first.type, "thread.idle");
      assert.equal(second.cursor, "2");
      assert.equal(second.type, "interaction.pending");
      assert.equal(cursorValue, "2");
      assert.equal(sawWatchOnlyOwned, true);
      assert.ok(seenLastEventIds.includes("1"), `Seen Last-Event-IDs: ${seenLastEventIds}`);
    } finally {
      watcher.kill("SIGTERM");
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(workDir, { recursive: true, force: true });
  }
});

test("bb-remote.py watch does not advance cursor file when --on-event-cmd fails", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "bb-remote-cursor-fail-test-"));
  const server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TEST_TOKEN}`) {
      res.writeHead(401);
      res.end();
      return;
    }
    if (req.url?.startsWith("/v1/events/stream")) {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
      });
      res.write(`event: connected\ndata: {"ok":true}\n\n`);
      const ev = {
        cursor: 5,
        type: "thread.idle",
        threadId: "thr_fail",
        summary: "[thread.idle] Hook failure keeps cursor unchanged",
        payload: {},
      };
      res.write(`id: 5\nevent: thread.idle\ndata: ${JSON.stringify(ev)}\n\n`);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const env = {
    BB_REMOTE_URL: `http://127.0.0.1:${port}`,
    BB_REMOTE_TOKEN: TEST_TOKEN,
  };

  try {
    const watchCursor = join(workDir, "watch.cursor");
    const markerFile = join(workDir, "hook-ran.txt");
    await writeFile(watchCursor, "1\n");
    const onEventCmd = `python3 -c 'import sys; open(sys.argv[1],"w").write("failed"); sys.exit(1)' ${JSON.stringify(markerFile)}`;
    const watcher = spawn(
      "python3",
      [
        CLI_PATH,
        "watch",
        "--cursor-file",
        watchCursor,
        "--reconnect-delay",
        "5",
        "--on-event-cmd",
        onEventCmd,
      ],
      { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    watcher.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    try {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (stderr.includes("on-event-cmd exited with code 1")) break;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      assert.match(stderr, /on-event-cmd exited with code 1/);
      assert.equal(await readFile(markerFile, "utf8"), "failed");
      assert.equal((await readFile(watchCursor, "utf8")).trim(), "1");
    } finally {
      watcher.kill("SIGTERM");
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(workDir, { recursive: true, force: true });
  }
});

test("bb-remote.py enforces TLS verification and trusts a private CA via --ca-cert for REST and HTTPS SSE", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "bb-remote-tls-test-"));
  const caKey = join(workDir, "ca.key");
  const caCrt = join(workDir, "ca.crt");
  const srvKey = join(workDir, "srv.key");
  const srvCsr = join(workDir, "srv.csr");
  const srvCrt = join(workDir, "srv.crt");
  const extFile = join(workDir, "san.ext");

  execFileSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    caKey,
    "-out",
    caCrt,
    "-days",
    "2",
    "-subj",
    "/CN=Test Bridge CA",
  ], { stdio: "ignore" });
  execFileSync("openssl", [
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    srvKey,
    "-out",
    srvCsr,
    "-subj",
    "/CN=127.0.0.1",
  ], { stdio: "ignore" });
  await writeFile(extFile, "subjectAltName=IP:127.0.0.1\n");
  execFileSync("openssl", [
    "x509",
    "-req",
    "-in",
    srvCsr,
    "-CA",
    caCrt,
    "-CAkey",
    caKey,
    "-CAcreateserial",
    "-out",
    srvCrt,
    "-days",
    "2",
    "-extfile",
    extFile,
  ], { stdio: "ignore" });

  const tlsServer = createHttpsServer(
    {
      key: await readFile(srvKey),
      cert: await readFile(srvCrt),
    },
    (req, res) => {
      if (req.headers.authorization !== `Bearer ${TEST_TOKEN}`) {
        res.writeHead(401);
        res.end();
        return;
      }
      if (req.url === "/v1/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, tls: true }));
        return;
      }
      if (req.url?.startsWith("/v1/events/stream")) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
        const ev = {
          cursor: 1,
          type: "thread.idle",
          threadId: "thr_tls",
          summary: "[thread.idle] TLS OK",
          payload: {},
        };
        res.write(`id: 1\nevent: thread.idle\ndata: ${JSON.stringify(ev)}\n\n`);
        return;
      }
      res.writeHead(404);
      res.end();
    },
  );
  await new Promise<void>((resolve) => tlsServer.listen(0, "127.0.0.1", resolve));
  const { port } = tlsServer.address() as AddressInfo;
  const baseUrl = `https://127.0.0.1:${port}`;
  const env = { BB_REMOTE_URL: baseUrl, BB_REMOTE_TOKEN: TEST_TOKEN };

  try {
    // Without --ca-cert, private CA cert is rejected
    const untrusted = await runCli(["health"], env);
    assert.notEqual(untrusted.status, 0);

    // With --ca-cert, strict TLS succeeds for REST
    const trusted = await runCli(["--ca-cert", caCrt, "health"], env);
    assert.equal(trusted.status, 0, trusted.stderr);
    assert.equal(JSON.parse(trusted.stdout).tls, true);

    // With --ca-cert, HTTPS SSE watch delivers event
    const watchOut = join(workDir, "tls-event.txt");
    const watcher = spawn(
      "python3",
      [
        CLI_PATH,
        "--ca-cert",
        caCrt,
        "watch",
        "--on-event-cmd",
        `python3 -c 'import os,sys; open(sys.argv[1],"w").write(os.environ.get("BB_EVENT_SUMMARY",""))' ${JSON.stringify(watchOut)}`,
      ],
      { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
    );
    try {
      const deadline = Date.now() + 3000;
      let summary = "";
      while (Date.now() < deadline) {
        try {
          summary = await readFile(watchOut, "utf8");
          if (summary.length > 0) break;
        } catch {
          // Wait for event
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      assert.equal(summary, "[thread.idle] TLS OK");
    } finally {
      watcher.kill("SIGTERM");
    }
  } finally {
    tlsServer.closeAllConnections();
    await new Promise<void>((resolve) => tlsServer.close(() => resolve()));
    await rm(workDir, { recursive: true, force: true });
  }
});
