import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createFakePluginHost,
  makeThreadResponse,
  type CreateFakePluginHostOptions,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";

const BOOTSTRAP_ADMIN_TOKEN = "bootstrap-admin-secret-token-for-tests";

async function createFixture(options: {
  settings?: CreateFakePluginHostOptions["settings"];
  sdk?: CreateFakePluginHostOptions["sdk"];
} = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "bb-remote-bridge-test-"));
  const host = createFakePluginHost({
    pluginId: "remote-bridge",
    dataDir,
    settings: {
      adminToken: BOOTSTRAP_ADMIN_TOKEN,
      ...options.settings,
    },
    sdk: options.sdk,
  });
  await plugin(host.bb);
  return {
    ...host,
    dataDir,
    async cleanup() {
      await host.harness.lifecycle.dispose();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

test("enforces header-only auth, rejects query tokens, manages scoped tokens across reload and CLI", async () => {
  const fixture = await createFixture();
  try {
    let { harness } = fixture;

    // Unauthenticated request rejected
    const noAuth = await harness.behavior.fetchHttp("GET", "/v1/health");
    assert.equal(noAuth.status, 401);

    // Query-string token explicitly rejected even when header token is valid
    const queryLeak = await harness.behavior.fetchHttp(
      "GET",
      `/v1/health?token=${BOOTSTRAP_ADMIN_TOKEN}`,
      { headers: bearer(BOOTSTRAP_ADMIN_TOKEN) },
    );
    assert.equal(queryLeak.status, 401);

    // Bootstrap admin token works via Authorization Bearer header
    const health = await harness.behavior.fetchHttp("GET", "/v1/health", {
      headers: bearer(BOOTSTRAP_ADMIN_TOKEN),
    });
    assert.equal(health.status, 200);
    const healthBody = (await health.json()) as {
      ok: boolean;
      plugin: string;
      scopes: string[];
      latestCursor: number;
    };
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.plugin, "remote-bridge");
    assert.ok(healthBody.scopes.includes("admin"));
    assert.equal(healthBody.latestCursor, 0);

    // Create a read-only scoped token via admin HTTP API
    const createdRes = await harness.behavior.fetchHttp("POST", "/v1/tokens", {
      headers: {
        ...bearer(BOOTSTRAP_ADMIN_TOKEN),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "reader-agent",
        scopes: ["threads:read", "events:read"],
      }),
    });
    assert.equal(createdRes.status, 201);
    const created = (await createdRes.json()) as {
      id: string;
      name: string;
      token: string;
      scopes: string[];
    };
    assert.match(created.token, /^bbrb_/);
    assert.deepEqual(created.scopes, ["threads:read", "events:read"]);

    // Token listing never reveals raw secret
    const listRes = await harness.behavior.fetchHttp("GET", "/v1/tokens", {
      headers: bearer(BOOTSTRAP_ADMIN_TOKEN),
    });
    assert.equal(listRes.status, 200);
    const listText = await listRes.text();
    assert.ok(!listText.includes(created.token));
    assert.ok(listText.includes("reader-agent"));

    // Read-only token can call health but is forbidden on admin route
    const readerHealth = await harness.behavior.fetchHttp("GET", "/v1/health", {
      headers: bearer(created.token),
    });
    assert.equal(readerHealth.status, 200);
    const readerAdmin = await harness.behavior.fetchHttp("GET", "/v1/tokens", {
      headers: bearer(created.token),
    });
    assert.equal(readerAdmin.status, 403);

    // Token without threads:read is forbidden on /v1/health
    const filesOnlyRes = await harness.behavior.fetchHttp("POST", "/v1/tokens", {
      headers: {
        ...bearer(BOOTSTRAP_ADMIN_TOKEN),
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "uploader", scopes: ["files:write"] }),
    });
    const filesOnlyToken = (
      (await filesOnlyRes.json()) as { token: string }
    ).token;
    assert.equal(
      (
        await harness.behavior.fetchHttp("GET", "/v1/health", {
          headers: bearer(filesOnlyToken),
        })
      ).status,
      403,
    );

    // Rotate token via HTTP: old token invalidated immediately, new token keeps scopes
    const rotateRes = await harness.behavior.fetchHttp(
      "POST",
      "/v1/tokens/rotate",
      {
        headers: {
          ...bearer(BOOTSTRAP_ADMIN_TOKEN),
          "content-type": "application/json",
        },
        body: JSON.stringify({ id: created.id }),
      },
    );
    assert.equal(rotateRes.status, 200);
    const rotated = (await rotateRes.json()) as {
      id: string;
      token: string;
      revokedId: string;
      scopes: string[];
    };
    assert.equal(rotated.revokedId, created.id);
    assert.deepEqual(rotated.scopes, ["threads:read", "events:read"]);
    assert.equal(
      (
        await harness.behavior.fetchHttp("GET", "/v1/health", {
          headers: bearer(created.token),
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await harness.behavior.fetchHttp("GET", "/v1/health", {
          headers: bearer(rotated.token),
        })
      ).status,
      200,
    );

    // Tokens survive plugin reload
    ({ harness } = await harness.lifecycle.reload(plugin));
    const afterReload = await harness.behavior.fetchHttp("GET", "/v1/health", {
      headers: bearer(rotated.token),
    });
    assert.equal(afterReload.status, 200);

    // Local BB CLI can create, list, rotate, and revoke tokens
    const cliCreate = await harness.behavior.runCli([
      "token",
      "create",
      "--name",
      "cli-agent",
      "--scopes",
      "threads:read,files:read",
      "--json",
    ]);
    assert.equal(cliCreate.exitCode, 0, cliCreate.stderr);
    const cliToken = JSON.parse(cliCreate.stdout) as {
      id: string;
      token: string;
      scopes: string[];
    };
    assert.match(cliToken.token, /^bbrb_/);
    const cliRotate = await harness.behavior.runCli([
      "token",
      "rotate",
      cliToken.id,
      "--json",
    ]);
    assert.equal(cliRotate.exitCode, 0, cliRotate.stderr);
    const cliRotated = JSON.parse(cliRotate.stdout) as {
      id: string;
      token: string;
    };
    assert.equal(
      (
        await harness.behavior.fetchHttp("GET", "/v1/health", {
          headers: bearer(cliToken.token),
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await harness.behavior.fetchHttp("GET", "/v1/health", {
          headers: bearer(cliRotated.token),
        })
      ).status,
      200,
    );

    // Revoking invalidates token immediately
    const revokeRes = await harness.behavior.fetchHttp(
      "POST",
      "/v1/tokens/revoke",
      {
        headers: {
          ...bearer(BOOTSTRAP_ADMIN_TOKEN),
          "content-type": "application/json",
        },
        body: JSON.stringify({ id: rotated.id }),
      },
    );
    assert.equal(revokeRes.status, 200);
    const afterRevoke = await harness.behavior.fetchHttp("GET", "/v1/health", {
      headers: bearer(rotated.token),
    });
    assert.equal(afterRevoke.status, 401);

    const cliRevoke = await harness.behavior.runCli([
      "token",
      "revoke",
      cliRotated.id,
      "--json",
    ]);
    assert.equal(cliRevoke.exitCode, 0, cliRevoke.stderr);
    const cliAfterRevoke = await harness.behavior.fetchHttp(
      "GET",
      "/v1/health",
      { headers: bearer(cliRotated.token) },
    );
    assert.equal(cliAfterRevoke.status, 401);
  } finally {
    await fixture.cleanup();
  }
});

test("lists projects and threads, dispatches spawn/send/stop/interactions, and enforces project allowlist", async () => {
  const allowedThread = makeThreadResponse({
    id: "thr_allowed_1",
    projectId: "proj_allowed",
    title: "Allowed task",
    status: "idle",
  });
  const blockedThread = makeThreadResponse({
    id: "thr_blocked_1",
    projectId: "proj_secret",
    title: "Secret task",
    status: "idle",
  });

  const fixture = await createFixture({
    settings: { allowedProjectIds: "proj_allowed" },
    sdk: {
      projects: {
        list: async () => [
          { id: "proj_allowed", name: "Allowed Project", kind: "standard" },
          { id: "proj_secret", name: "Secret Project", kind: "standard" },
        ],
      },
      threads: {
        list: async () => [allowedThread, blockedThread],
        get: async ({ threadId }) =>
          threadId === allowedThread.id ? allowedThread : blockedThread,
        timeline: async ({ threadId }) => ({
          threadId,
          events: [{ seq: 1, type: "message", text: "hello" }],
        }),
        output: async ({ threadId }) => ({
          threadId,
          status: "idle",
          output: "Final answer from BB",
        }),
        spawn: async (args) =>
          makeThreadResponse({
            id: "thr_spawned_1",
            projectId: args.projectId,
            title: args.title ?? "New task",
            status: "active",
          }),
        send: async ({ threadId }) => ({ ok: true, threadId }),
        stop: async ({ threadId }) => ({ ok: true, threadId }),
        interactions: {
          list: async ({ threadId }) => [
            { id: "int_1", threadId, kind: "question", status: "pending" },
          ],
          respond: async ({ threadId, interactionId, value }) => ({
            ok: true,
            threadId,
            interactionId,
            value,
          }),
        },
      },
    },
  });

  try {
    const { harness } = fixture;

    // Create a threads:read only token to verify write rejection
    const readTokRes = await harness.behavior.fetchHttp("POST", "/v1/tokens", {
      headers: {
        ...bearer(BOOTSTRAP_ADMIN_TOKEN),
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "ro", scopes: ["threads:read"] }),
    });
    const readToken = ((await readTokRes.json()) as { token: string }).token;

    // Projects filtered by allowedProjectIds
    const projectsRes = await harness.behavior.fetchHttp("GET", "/v1/projects", {
      headers: bearer(readToken),
    });
    assert.equal(projectsRes.status, 200);
    const projectsBody = (await projectsRes.json()) as {
      ok: boolean;
      projects: Array<{ id: string }>;
    };
    assert.deepEqual(
      projectsBody.projects.map((p) => p.id),
      ["proj_allowed"],
    );

    // Threads filtered by allowedProjectIds and supports includeArchived
    const threadsRes = await harness.behavior.fetchHttp(
      "GET",
      "/v1/threads?limit=10&includeArchived=1",
      { headers: bearer(readToken) },
    );
    assert.equal(threadsRes.status, 200);
    const threadsBody = (await threadsRes.json()) as {
      ok: boolean;
      threads: Array<{ id: string }>;
    };
    assert.deepEqual(
      threadsBody.threads.map((t) => t.id),
      ["thr_allowed_1"],
    );
    assert.equal(
      (harness.sdk.callsTo("threads.list")[0][0] as { archived?: boolean })
        .archived,
      true,
    );

    // Get allowed thread with timeline + output
    const getRes = await harness.behavior.fetchHttp(
      "GET",
      "/v1/thread?id=thr_allowed_1&includeTimeline=1&timelineLimit=5",
      { headers: bearer(readToken) },
    );
    assert.equal(getRes.status, 200);
    const getBody = (await getRes.json()) as {
      thread: { id: string };
      timeline: { events: unknown[] };
    };
    assert.equal(getBody.thread.id, "thr_allowed_1");
    assert.equal(getBody.timeline.events.length, 1);

    const outputRes = await harness.behavior.fetchHttp(
      "GET",
      "/v1/thread/output?id=thr_allowed_1",
      { headers: bearer(readToken) },
    );
    assert.equal(outputRes.status, 200);
    assert.equal(
      ((await outputRes.json()) as { output: { output: string } }).output.output,
      "Final answer from BB",
    );

    // Blocked thread rejected with 403
    const blockedGet = await harness.behavior.fetchHttp(
      "GET",
      "/v1/thread?id=thr_blocked_1",
      { headers: bearer(readToken) },
    );
    assert.equal(blockedGet.status, 403);

    // Read-only token cannot spawn
    const roSpawn = await harness.behavior.fetchHttp(
      "POST",
      "/v1/threads/spawn",
      {
        headers: { ...bearer(readToken), "content-type": "application/json" },
        body: JSON.stringify({ projectId: "proj_allowed", prompt: "Hi" }),
      },
    );
    assert.equal(roSpawn.status, 403);

    // Admin/write token cannot spawn into disallowed project
    const blockedSpawn = await harness.behavior.fetchHttp(
      "POST",
      "/v1/threads/spawn",
      {
        headers: {
          ...bearer(BOOTSTRAP_ADMIN_TOKEN),
          "content-type": "application/json",
        },
        body: JSON.stringify({ projectId: "proj_secret", prompt: "Hi" }),
      },
    );
    assert.equal(blockedSpawn.status, 403);

    // Allowed spawn succeeds and forwards prompt/title/environmentId/originTag
    const spawnRes = await harness.behavior.fetchHttp(
      "POST",
      "/v1/threads/spawn",
      {
        headers: {
          ...bearer(BOOTSTRAP_ADMIN_TOKEN),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          projectId: "proj_allowed",
          prompt: "Summarize PR #12",
          title: "PR #12 Review",
          environmentId: "env_custom_1",
          originTag: "external-agent",
        }),
      },
    );
    assert.equal(spawnRes.status, 201);
    const spawned = (await spawnRes.json()) as { thread: { id: string } };
    assert.equal(spawned.thread.id, "thr_spawned_1");
    assert.equal(harness.sdk.callsTo("threads.spawn").length, 1);
    assert.deepEqual(
      (
        harness.sdk.callsTo("threads.spawn")[0][0] as {
          environment: unknown;
        }
      ).environment,
      { type: "reuse", environmentId: "env_custom_1" },
    );

    // originTag from spawn propagates into emitted events
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({
        id: "thr_spawned_1",
        projectId: "proj_allowed",
      }),
      lastAssistantText: "Done",
    });
    const originPoll = await harness.behavior.fetchHttp(
      "GET",
      "/v1/events/poll?threadId=thr_spawned_1",
      { headers: bearer(BOOTSTRAP_ADMIN_TOKEN) },
    );
    const originEvents = (
      (await originPoll.json()) as {
        events: Array<{ originTag: string | null }>;
      }
    ).events;
    assert.equal(originEvents[0]?.originTag, "external-agent");

    // Follow-up send, stop, interactions list & respond
    const sendRes = await harness.behavior.fetchHttp("POST", "/v1/thread/send", {
      headers: {
        ...bearer(BOOTSTRAP_ADMIN_TOKEN),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        threadId: "thr_allowed_1",
        message: "Continue please",
      }),
    });
    assert.equal(sendRes.status, 200);
    assert.equal(harness.sdk.callsTo("threads.send").length, 1);

    const stopRes = await harness.behavior.fetchHttp("POST", "/v1/thread/stop", {
      headers: {
        ...bearer(BOOTSTRAP_ADMIN_TOKEN),
        "content-type": "application/json",
      },
      body: JSON.stringify({ threadId: "thr_allowed_1" }),
    });
    assert.equal(stopRes.status, 200);
    assert.equal(harness.sdk.callsTo("threads.stop").length, 1);

    const intList = await harness.behavior.fetchHttp(
      "GET",
      "/v1/thread/interactions?threadId=thr_allowed_1",
      { headers: bearer(readToken) },
    );
    assert.equal(intList.status, 200);
    assert.equal(
      ((await intList.json()) as { interactions: unknown[] }).interactions.length,
      1,
    );

    const intResp = await harness.behavior.fetchHttp(
      "POST",
      "/v1/interaction/respond",
      {
        headers: {
          ...bearer(BOOTSTRAP_ADMIN_TOKEN),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          threadId: "thr_allowed_1",
          interactionId: "int_1",
          value: { approved: true },
        }),
      },
    );
    assert.equal(intResp.status, 200);
    assert.equal(harness.sdk.callsTo("threads.interactions.respond").length, 1);
  } finally {
    await fixture.cleanup();
  }
});

test("transfers files safely with sha256, size cap, TTL, attachment headers, spawn attachments, and traversal protection", async () => {
  const thread = makeThreadResponse({
    id: "thr_files_1",
    projectId: "proj_files",
  });
  const htmlBytes = Buffer.from("<html><script>alert(1)</script></html>", "utf8");
  const expectedHtmlSha = createHash("sha256").update(htmlBytes).digest("hex");
  const pdfBytes = Buffer.from("%PDF-1.7\nhello-binary-\x00\xff", "latin1");
  const expectedPdfSha = createHash("sha256").update(pdfBytes).digest("hex");

  const fixture = await createFixture({
    settings: { maxUploadBytes: 2048, fileTtlSeconds: 60 },
    sdk: {
      projects: {
        attachments: {
          upload: async ({ filename, mimeType, clientFile }) => {
            const bytes =
              clientFile instanceof Uint8Array
                ? clientFile
                : new Uint8Array(await (clientFile as Blob).arrayBuffer());
            return {
              type: mimeType?.startsWith("image/") ? "localImage" : "localFile",
              name: filename ?? "attachment.bin",
              path: `/attachments/${filename ?? "attachment.bin"}`,
              sizeBytes: bytes.byteLength,
              mimeType,
            };
          },
        },
      },
      threads: {
        get: async () => thread,
        spawn: async () =>
          makeThreadResponse({ id: "thr_with_file", projectId: "proj_files" }),
        storageFiles: async () => ({
          files: [{ path: "reports/summary.html", sizeBytes: htmlBytes.length }],
        }),
        storageLocation: async () => ({
          hostId: "host_local",
          storageRootPath: "/var/bb/thread-storage/thr_files_1",
        }),
      },
      files: {
        read: async ({ path }) => ({
          path,
          content: htmlBytes.toString("base64"),
          contentEncoding: "base64",
          mimeType: "text/html",
          sizeBytes: htmlBytes.length,
        }),
      },
    },
  });

  try {
    const { harness } = fixture;

    // Multipart upload returns fileId + sha256
    const form = new FormData();
    form.append(
      "file",
      new Blob([htmlBytes], { type: "text/html" }),
      "report.html",
    );
    const uploadRes = await harness.behavior.fetchHttp(
      "POST",
      "/v1/files/upload",
      {
        headers: bearer(BOOTSTRAP_ADMIN_TOKEN),
        body: form,
      },
    );
    assert.equal(uploadRes.status, 201);
    const uploaded = (await uploadRes.json()) as {
      fileId: string;
      filename: string;
      size: number;
      sha256: string;
    };
    assert.equal(uploaded.filename, "report.html");
    assert.equal(uploaded.size, htmlBytes.length);
    assert.equal(uploaded.sha256, expectedHtmlSha);

    // Download returns exact bytes with attachment + nosniff headers
    const downloadRes = await harness.behavior.fetchHttp(
      "GET",
      `/v1/files/download?id=${uploaded.fileId}`,
      { headers: bearer(BOOTSTRAP_ADMIN_TOKEN) },
    );
    assert.equal(downloadRes.status, 200);
    assert.match(
      downloadRes.headers.get("content-disposition") ?? "",
      /^attachment;/,
    );
    assert.equal(downloadRes.headers.get("x-content-type-options"), "nosniff");
    const downloadedBytes = Buffer.from(await downloadRes.arrayBuffer());
    assert.deepEqual(downloadedBytes, htmlBytes);

    // Raw binary upload with X-Filename works too
    const rawUpload = await harness.behavior.fetchHttp(
      "POST",
      "/v1/files/upload",
      {
        headers: {
          ...bearer(BOOTSTRAP_ADMIN_TOKEN),
          "content-type": "application/pdf",
          "x-filename": "spec.pdf",
        },
        body: pdfBytes,
      },
    );
    assert.equal(rawUpload.status, 201);
    const rawUploaded = (await rawUpload.json()) as {
      fileId: string;
      sha256: string;
    };
    assert.equal(rawUploaded.sha256, expectedPdfSha);

    // Oversized upload rejected with 413
    const tooBig = await harness.behavior.fetchHttp("POST", "/v1/files/upload", {
      headers: {
        ...bearer(BOOTSTRAP_ADMIN_TOKEN),
        "content-type": "application/octet-stream",
        "x-filename": "huge.bin",
      },
      body: Buffer.alloc(4096, 1),
    });
    assert.equal(tooBig.status, 413);

    // Spawn with fileIds attaches staged files via projects.attachments.upload
    const spawnWithFile = await harness.behavior.fetchHttp(
      "POST",
      "/v1/threads/spawn",
      {
        headers: {
          ...bearer(BOOTSTRAP_ADMIN_TOKEN),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          projectId: "proj_files",
          prompt: "Inspect these files",
          fileIds: [uploaded.fileId, rawUploaded.fileId],
        }),
      },
    );
    assert.equal(spawnWithFile.status, 201);
    assert.equal(harness.sdk.callsTo("projects.attachments.upload").length, 2);
    const spawnArgs = harness.sdk.callsTo("threads.spawn")[0][0] as {
      input: Array<{ type: string; path?: string }>;
    };
    assert.equal(spawnArgs.input.length, 3);
    assert.equal(spawnArgs.input[1].type, "localFile");

    // Thread artifact list and safe download
    const listRes = await harness.behavior.fetchHttp(
      "GET",
      "/v1/files/thread-list?threadId=thr_files_1",
      { headers: bearer(BOOTSTRAP_ADMIN_TOKEN) },
    );
    assert.equal(listRes.status, 200);

    const artifactRes = await harness.behavior.fetchHttp(
      "GET",
      "/v1/files/thread-download?threadId=thr_files_1&path=reports/summary.html",
      { headers: bearer(BOOTSTRAP_ADMIN_TOKEN) },
    );
    assert.equal(artifactRes.status, 200);
    assert.match(
      artifactRes.headers.get("content-disposition") ?? "",
      /^attachment;/,
    );
    assert.equal(artifactRes.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await artifactRes.arrayBuffer()), htmlBytes);

    // Expired TTL file returns 404 on download
    const expiringForm = new FormData();
    expiringForm.append("file", new Blob([Buffer.from("temp")], { type: "text/plain" }), "temp.txt");
    expiringForm.append("ttlSeconds", "0.05");
    const expiringRes = await harness.behavior.fetchHttp("POST", "/v1/files/upload", {
      headers: bearer(BOOTSTRAP_ADMIN_TOKEN),
      body: expiringForm,
    });
    assert.equal(expiringRes.status, 201);
    const expiringId = ((await expiringRes.json()) as { fileId: string }).fileId;
    await new Promise((resolve) => setTimeout(resolve, 90));
    const afterExpiry = await harness.behavior.fetchHttp(
      "GET",
      `/v1/files/download?id=${expiringId}`,
      { headers: bearer(BOOTSTRAP_ADMIN_TOKEN) },
    );
    assert.equal(afterExpiry.status, 404);

    // Path traversal attempts rejected with 400
    for (const badPath of [
      "../etc/passwd",
      "/etc/passwd",
      "reports/../../secret.txt",
      "foo\\..\\bar",
    ]) {
      const badRes = await harness.behavior.fetchHttp(
        "GET",
        `/v1/files/thread-download?threadId=thr_files_1&path=${encodeURIComponent(badPath)}`,
        { headers: bearer(BOOTSTRAP_ADMIN_TOKEN) },
      );
      assert.equal(badRes.status, 400, `Expected 400 for path ${badPath}`);
    }
  } finally {
    await fixture.cleanup();
  }
});

test("records durable cursor events across reload and delivers via poll, long-poll, SSE, and WebSocket", async () => {
  const fixture = await createFixture({
    settings: { allowedProjectIds: "proj_ev" },
  });
  try {
    let { harness } = fixture;
    const allowedThread = makeThreadResponse({
      id: "thr_ev_1",
      projectId: "proj_ev",
      title: "Build report",
      status: "idle",
    });
    const ignoredThread = makeThreadResponse({
      id: "thr_ev_blocked",
      projectId: "proj_other",
      title: "Hidden",
      status: "idle",
    });

    await harness.behavior.emitThreadEvent("thread.created", {
      thread: allowedThread,
    });
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: ignoredThread,
      lastAssistantText: "Should not leak",
    });
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: allowedThread,
      lastAssistantText: "Report ready!",
    });

    // Poll returns only allowed project's events with monotonic cursors
    const poll1 = await harness.behavior.fetchHttp(
      "GET",
      "/v1/events/poll?after=0&limit=10",
      { headers: bearer(BOOTSTRAP_ADMIN_TOKEN) },
    );
    assert.equal(poll1.status, 200);
    const poll1Body = (await poll1.json()) as {
      events: Array<{
        cursor: number;
        type: string;
        threadId: string | null;
        payload: { lastAssistantText?: string | null };
      }>;
      nextCursor: number;
      latestCursor: number;
    };
    assert.equal(poll1Body.events.length, 2);
    assert.equal(poll1Body.events[0].type, "thread.created");
    assert.equal(poll1Body.events[1].type, "thread.idle");
    assert.equal(poll1Body.events[1].payload.lastAssistantText, "Report ready!");
    assert.ok(poll1Body.events[1].cursor > poll1Body.events[0].cursor);

    // Events survive reload
    ({ harness } = await harness.lifecycle.reload(plugin));
    const afterReloadPoll = await harness.behavior.fetchHttp(
      "GET",
      `/v1/events/poll?after=${poll1Body.events[0].cursor}`,
      { headers: bearer(BOOTSTRAP_ADMIN_TOKEN) },
    );
    assert.equal(afterReloadPoll.status, 200);
    const afterReloadBody = (await afterReloadPoll.json()) as {
      events: Array<{ type: string }>;
    };
    assert.equal(afterReloadBody.events.length, 1);
    assert.equal(afterReloadBody.events[0].type, "thread.idle");

    // Long-poll wakes up immediately when a new event arrives
    const longPollPromise = harness.behavior.fetchHttp(
      "GET",
      `/v1/events/poll?after=${poll1Body.nextCursor}&wait=5`,
      { headers: bearer(BOOTSTRAP_ADMIN_TOKEN) },
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    await harness.behavior.emitThreadEvent("thread.failed", {
      thread: allowedThread,
      error: "Provider timed out",
    });
    const longPollRes = await longPollPromise;
    assert.equal(longPollRes.status, 200);
    const longPollBody = (await longPollRes.json()) as {
      events: Array<{ cursor: number; type: string }>;
    };
    assert.equal(longPollBody.events.length, 1);
    assert.equal(longPollBody.events[0].type, "thread.failed");

    // SSE replays missed events via Last-Event-ID and streams live events
    const abort = new AbortController();
    const sseRes = await harness.behavior.fetchHttp(
      "GET",
      "/v1/events/stream?types=thread.idle,thread.failed",
      {
        headers: {
          ...bearer(BOOTSTRAP_ADMIN_TOKEN),
          "last-event-id": String(poll1Body.events[0].cursor),
        },
        signal: abort.signal,
      },
    );
    assert.equal(sseRes.status, 200);
    assert.match(
      sseRes.headers.get("content-type") ?? "",
      /^text\/event-stream/,
    );
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseText = "";

    // Push a live event while stream is open
    setTimeout(() => {
      void harness.behavior.emitThreadEvent("thread.idle", {
        thread: allowedThread,
        lastAssistantText: "Live SSE update",
      });
    }, 30);

    const deadline = Date.now() + 2000;
    while (!sseText.includes("Live SSE update") && Date.now() < deadline) {
      const chunk = await reader.read();
      if (chunk.done) break;
      sseText += decoder.decode(chunk.value, { stream: true });
    }
    abort.abort();
    await reader.cancel().catch(() => undefined);
    assert.ok(sseText.includes("Report ready!"), sseText);
    assert.ok(sseText.includes("Provider timed out"), sseText);
    assert.ok(sseText.includes("Live SSE update"), sseText);

    // WebSocket replays missed events and streams live events
    const ws = await harness.behavior.experimental_openWebSocket(
      `/v1/events/ws?after=${poll1Body.events[0].cursor}`,
      { headers: bearer(BOOTSTRAP_ADMIN_TOKEN) },
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    await harness.behavior.emitThreadEvent("thread.active", {
      thread: allowedThread,
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const wsMessages = ws.sent.map((m) => String(m));
    assert.ok(
      wsMessages.some((m) => m.includes('"type":"connected"')),
      `WS sent: ${wsMessages.join("\n")}`,
    );
    assert.ok(
      wsMessages.some((m) => m.includes("Report ready!")),
      `WS sent: ${wsMessages.join("\n")}`,
    );
    assert.ok(
      wsMessages.some((m) => m.includes('"type":"thread.active"')),
      `WS sent: ${wsMessages.join("\n")}`,
    );
    await ws.close();
  } finally {
    await fixture.cleanup();
  }
});

test("enforces webhook allowlist and delivers signed idempotent webhooks with transient retry", async () => {
  const received: Array<{
    headers: Record<string, string | string[] | undefined>;
    body: string;
  }> = [];
  let attemptCount = 0;
  const receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      attemptCount += 1;
      received.push({
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      if (attemptCount === 1) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "temporary_unavailable" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  const { port } = receiver.address() as AddressInfo;
  const hookUrl = `http://127.0.0.1:${port}/hooks/wake`;

  const fixture = await createFixture({
    settings: { webhookAllowlist: `http://127.0.0.1:${port}` },
  });

  try {
    const { harness } = fixture;

    // Disallowed origin rejected (SSRF protection)
    const blockedSub = await harness.behavior.fetchHttp(
      "POST",
      "/v1/subscriptions",
      {
        headers: {
          ...bearer(BOOTSTRAP_ADMIN_TOKEN),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "ssrf-attempt",
          url: "http://169.254.169.254/latest/meta-data",
          events: ["thread.idle"],
          template: "generic",
        }),
      },
    );
    assert.equal(blockedSub.status, 403);

    // Allowed origin accepted using spec fields (secret, authHeaderName, authHeaderValue)
    const subSecret = "webhook-hmac-secret-test";
    const subRes = await harness.behavior.fetchHttp(
      "POST",
      "/v1/subscriptions",
      {
        headers: {
          ...bearer(BOOTSTRAP_ADMIN_TOKEN),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "openclaw-wake-sub",
          url: hookUrl,
          events: ["thread.idle"],
          template: "openclaw-wake",
          secret: subSecret,
          authHeaderName: "x-openclaw-token",
          authHeaderValue: "hook-secret-value",
        }),
      },
    );
    assert.equal(subRes.status, 201);
    const sub = (await subRes.json()) as { id: string };

    const thread = makeThreadResponse({
      id: "thr_hook_1",
      projectId: "proj_hook",
      title: "Nightly audit",
      status: "idle",
    });
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText: "Audit finished cleanly",
    });

    // Wait for initial 503 + automatic retry attempt 2
    const deadline = Date.now() + 3000;
    while (received.length < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.equal(received.length, 2);
    assert.equal(
      received[0].headers["idempotency-key"],
      received[1].headers["idempotency-key"],
    );
    const delivery = received[1];
    assert.equal(delivery.headers["x-openclaw-token"], "hook-secret-value");
    assert.match(
      String(delivery.headers["idempotency-key"] ?? ""),
      /^remote-bridge-\d+-/,
    );
    const expectedSig =
      "sha256=" +
      createHmac("sha256", subSecret).update(delivery.body).digest("hex");
    assert.equal(delivery.headers["x-bridge-signature-256"], expectedSig);
    const parsedBody = JSON.parse(delivery.body) as {
      text: string;
      mode: string;
    };
    assert.equal(parsedBody.mode, "now");
    assert.ok(parsedBody.text.includes("Audit finished cleanly"));

    // Delete subscription stops future deliveries
    const delRes = await harness.behavior.fetchHttp(
      "POST",
      "/v1/subscriptions/delete",
      {
        headers: {
          ...bearer(BOOTSTRAP_ADMIN_TOKEN),
          "content-type": "application/json",
        },
        body: JSON.stringify({ id: sub.id }),
      },
    );
    assert.equal(delRes.status, 200);
  } finally {
    await fixture.cleanup();
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
  }
});
