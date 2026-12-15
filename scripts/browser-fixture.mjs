import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

async function port() {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const value = listener.address().port;
  await new Promise((done) => listener.close(done));
  return value;
}

// BB 0.52 event log fixture. Do not submit prompts or require a provider account.
function seed(data, projectId, hostId, path) {
  const db = new DatabaseSync(join(data, "bb.db"), { timeout: 5000 });
  try {
    db.exec("BEGIN IMMEDIATE");
    const thread = db.prepare(`INSERT INTO threads
      (id,project_id,environment_id,provider_id,title,status,created_by_user_id,latest_attention_at,created_at,updated_at)
      VALUES (?, ?, (SELECT id FROM environments WHERE project_id=?), 'codex', ?, 'idle', (SELECT id FROM users), ?, ?, ?)`);
    const event = db.prepare(`INSERT INTO events
      (id,thread_id,scope_kind,turn_id,provider_thread_id,sequence,type,item_id,item_kind,data,created_at)
      VALUES (?, ?, 'turn', ?, ?, ?, ?, ?, ?, ?, ?)`);
    const now = Date.now();
    db.prepare(
      `INSERT INTO environments (id,project_id,host_id,path,status,created_at,updated_at) VALUES ('env_0000000000',?,?,?,'ready',?,?)`,
    ).run(projectId, hostId, path, now, now);
    const ids = Array.from(
      { length: 112 },
      (_, i) => "thr_" + String(i).padStart(10, "0"),
    );
    for (const [i, id] of ids.entries()) {
      const end = now - i * 1000;
      thread.run(
        id,
        projectId,
        projectId,
        "Benchmark " + i,
        end,
        end - 600000,
        end,
      );
      if (i >= 2) continue;
      const providerThreadId = "fixture-" + i;
      let sequence = 0;
      for (let t = 0; t < 160; t++) {
        const turnId = id + "-" + t;
        function append(type, fields) {
          sequence++;
          event.run(
            "evt_" + id + "_" + sequence,
            id,
            turnId,
            providerThreadId,
            sequence,
            type,
            fields.item?.id ?? null,
            fields.item?.type ?? null,
            JSON.stringify({ providerThreadId, ...fields }),
            end - 600000 + sequence * 1000,
          );
        }
        append("turn/started", {});
        append("item/completed", {
          item: {
            type: "agentMessage",
            id: "reply-" + turnId,
            text:
              `BENCH${i} reply ${t}\n\n` +
              "Sample paragraph with **emphasis** and `inline code`. ".repeat(
                6,
              ),
          },
        });
        append("turn/completed", { status: "completed" });
      }
    }
    db.exec("COMMIT");
    return ids;
  } finally {
    db.close();
  }
}

export async function withFixture(
  runtimeDir,
  measure,
  {
    provider = "thread-list-extras/thread-list",
    builtin = false,
    pagination = true,
  } = {},
) {
  const runtime = resolve(runtimeDir);
  const { version, tag, source } = JSON.parse(
    await readFile(join(runtime, "release.json"), "utf8"),
  );
  assert.match(version, /^0\.52\./);
  const directory = await mkdtemp(join(tmpdir(), "bb-browser-"));
  const processes = [];
  try {
    const data = join(directory, "data");
    await mkdir(data);
    const serverPort = await port();
    const origin = "http://127.0.0.1:" + serverPort;
    const env = {
      HOME: directory,
      PATH: join(runtime, "bin") + ":" + process.env.PATH,
      BB_TELEMETRY: "false",
      BB_SKIP_ONBOARDING: "true",
      BB_DATA_DIR: data,
      BB_SERVER_URL: origin,
    };
    const node = join(runtime, "bin/node");
    const entry = (name) =>
      join(runtime, "node_modules/bb-app/dist", name + ".js");
    function launch(name, args, extra = {}) {
      const child = spawn(node, [entry(name), ...args], {
        env: { ...env, ...extra },
        cwd: directory,
        detached: true,
        stdio: "ignore",
      });
      processes.push(child);
    }
    async function cli(...args) {
      const { stdout } = await promisify(execFile)(
        node,
        [entry("bb"), ...args, "--json"],
        { cwd: directory, env, timeout: 90000 },
      );
      const result = JSON.parse(stdout);
      assert.notEqual(result.ok, false);
      return result;
    }
    async function request(path, body) {
      const response = await fetch(origin + path, {
        ...(body && {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        signal: AbortSignal.timeout(5000),
      });
      assert.ok(response.ok, path + " " + response.status);
      return response.json();
    }
    async function until(check) {
      for (let i = 0; i < 180; i++) {
        if (processes.some((p) => p.exitCode !== null || p.signalCode))
          throw Error("Fixture exited early");
        if (await check()) return;
        await delay(250);
      }
      throw Error("Fixture startup timed out");
    }
    launch("bb-server", [
      "--data-dir",
      data,
      "--server-bind-host",
      "127.0.0.1",
      "--server-port",
      String(serverPort),
    ]);
    await until(() =>
      fetch(origin + "/health")
        .then((r) => r.ok)
        .catch(() => false),
    );
    const { hostId, enrollKey } = await request(
      "/internal/hosts/enroll-key",
      {},
    );
    launch("bb-host-daemon", [], {
      BB_HOST_ID: hostId,
      BB_HOST_ENROLL_KEY: enrollKey,
      BB_HOST_DAEMON_PORT: String(await port()),
    });
    await until(async () =>
      (await request("/api/v1/hosts")).some(
        (h) => h.id === hostId && h.status === "connected",
      ),
    );
    for (const name of ["thread-list", "composer-tools"]) {
      const from = resolve(import.meta.dirname, "../plugins", name);
      const to = join(directory, name);
      await cp(from, to, {
        recursive: true,
        filter: (path) =>
          ![join(from, "node_modules"), join(from, "dist")].includes(path),
      });
      await symlink(join(from, "node_modules"), join(to, "node_modules"));
      await cli("plugin", "install", "path:" + to, "--yes");
    }
    const plugins = (await cli("plugin", "list")).plugins;
    const threadList = plugins.find((p) => p.id === "thread-list");
    assert(threadList, "Missing built-in thread-list");
    if (threadList.enabled !== builtin)
      await cli("plugin", builtin ? "enable" : "disable", "thread-list");
    await cli("settings", "ui", "set", "sidebar.threadListProvider", provider);
    await cli(
      "settings",
      "experiment",
      "sidebarPagination",
      String(pagination),
    );
    const path = join(directory, "project");
    await mkdir(path);
    const { id: projectId } = await request("/api/v1/projects", {
      name: "Benchmark",
      source: { type: "local_path", hostId, path },
    });
    const threadIds = seed(data, projectId, hostId, path);
    return await measure({
      cli,
      origin,
      projectId,
      threadIds,
      release: { version, tag, source },
    });
  } finally {
    for (const child of processes.reverse()) {
      if (!child.pid) continue;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {}
      for (
        let i = 0;
        i < 40 && child.exitCode === null && !child.signalCode;
        i++
      )
        await delay(100);
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}
