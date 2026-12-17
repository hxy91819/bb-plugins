import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createFakePluginHost,
  experimental_scanPublicSdkOnly,
} from "@get-bb/plugin-sdk/testing";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import plugin from "./server.js";
import type { TodoRevision, TodoSnapshot } from "./contract.js";

const pluginDir = dirname(fileURLToPath(import.meta.url));

test("plugin only imports public SDK surfaces", async () => {
  const result = await experimental_scanPublicSdkOnly(pluginDir, {
    allow: [/^react$/, /^zod$/, /^jsdom$/, /^@testing-library\/react$/],
  });
  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.privateDependencies, []);
});

test("bb todo and panel RPC share notes, order and bulk actions across reload", async () => {
  let { bb, harness } = createFakePluginHost({ pluginId: "todo" });
  try {
    plugin(bb);
    for (const title of ["One", "Two", "Three"]) {
      const result = await harness.behavior.runCli([
        "add",
        title,
        "--notes",
        "Keep me",
        "--json",
      ]);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const ids = ["T-3", "T-2"];
    await harness.behavior.callRpc("reorder", { ids, beforeId: "T-1" });
    ({ harness } = await harness.lifecycle.reload(plugin));
    const snap = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.deepEqual(
      snap.buckets.focus.map((item) => ({ id: item.id, notes: item.notes })),
      [
        { id: "T-3", notes: "Keep me" },
        { id: "T-2", notes: "Keep me" },
        { id: "T-1", notes: "Keep me" },
      ],
    );
    const result = await harness.behavior.runCli([
      "batch",
      "complete",
      ...ids,
      "--json",
    ]);
    assert.equal(result.exitCode, 0, result.stderr);
    const after = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.deepEqual(
      after.buckets.focus.map((item) => item.id),
      ["T-1"],
    );
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("a list-scoped acceptance leaves unrelated proposals pending", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "todo" });
  try {
    plugin(bb);
    for (const list of ["Alpha", "Beta"]) {
      const result = await harness.behavior.runCli([
        "propose",
        "Ship",
        "--list",
        list,
        "--reason",
        "Review",
        "--json",
      ]);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const accepted = (await harness.behavior.callRpc("acceptAllSuggestions", {
      listFilter: "Alpha",
    })) as { accepted: Array<{ id: string }> };
    assert.deepEqual(
      accepted.accepted.map((entry) => entry.id),
      ["T-1"],
    );
    const snap = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.deepEqual(
      snap.buckets.inbox.map((item) => item.id),
      ["T-2"],
    );
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("bulk acceptance matches the current list and the proposed destination", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "todo" });
  try {
    plugin(bb);
    for (const [title, listName] of [
      ["Move", "Beta"],
      ["Edit", "Alpha"],
    ]) {
      await harness.behavior.callRpc("quickAdd", { title, listName });
    }
    for (const [id, flag, value] of [
      ["1", "--list", "Alpha"],
      ["2", "--title", "Updated"],
    ]) {
      const result = await harness.behavior.runCli([
        "suggest",
        id,
        flag,
        value,
        "--reason",
        "Review",
        "--no-link",
        "--json",
      ]);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const none = (await harness.behavior.callRpc("acceptAllSuggestions", {
      listFilter: "Gamma",
    })) as { accepted: Array<{ id: string }> };
    assert.deepEqual(none.accepted, []);
    const accepted = (await harness.behavior.callRpc("acceptAllSuggestions", {
      listFilter: "Alpha",
    })) as { accepted: Array<{ id: string }> };
    assert.deepEqual(
      accepted.accepted.map((entry) => entry.id),
      ["S-2", "S-1"],
    );
    const snap = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.equal(snap.suggestions.length, 0);
    assert.deepEqual(
      snap.buckets.focus.map((item) => ({
        title: item.title,
        listName: item.listName,
      })),
      [
        { title: "Move", listName: "Alpha" },
        { title: "Updated", listName: "Alpha" },
      ],
    );
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("undo cannot overwrite a later change if its affected items cannot be decoded", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "todo" });
  try {
    plugin(bb);
    await harness.behavior.callRpc("quickAdd", { title: "First" });
    const db = bb.storage.database();
    db.prepare(
      "INSERT INTO todo_revisions(item_seq,action,actor,summary,before_snapshot,created_at) VALUES (2,'update','cli','Legacy batch',?,'2026-01-01')",
    ).run(JSON.stringify({ item: { seq: 99 }, threads: [], logs: [] }));
    const result = await harness.behavior.runCli(["undo", "1", "--json"]);
    assert.equal(result.exitCode, 1);
    const snap = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.equal(snap.buckets.focus[0]?.title, "First");
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("inbox proposals can be updated in place without bypassing bucket triage", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "todo" });
  try {
    plugin(bb);
    const proposed = await harness.behavior.runCli([
      "propose",
      "Draft",
      "--list",
      "Alpha",
      "--reason",
      "From meeting 1",
      "--json",
    ]);
    assert.equal(proposed.exitCode, 0, proposed.stderr);

    const updated = await harness.behavior.runCli([
      "update",
      "T-1",
      "--title",
      "Refined",
      "--notes",
      "More context",
      "--list",
      "Beta",
      "--section",
      "Launch",
      "--reason",
      "Updated in meeting 2",
      "--json",
    ]);
    assert.equal(updated.exitCode, 0, updated.stderr);
    const snap = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.equal(snap.buckets.inbox.length, 1);
    assert.equal(snap.buckets.inbox[0]?.title, "Refined");
    assert.equal(snap.buckets.inbox[0]?.notes, "More context");
    assert.equal(snap.buckets.inbox[0]?.listName, "Beta");
    assert.equal(snap.buckets.inbox[0]?.sectionName, "Launch");
    assert.equal(snap.buckets.inbox[0]?.proposalReason, "Updated in meeting 2");

    const bucketBlocked = await harness.behavior.runCli([
      "update",
      "T-1",
      "--bucket",
      "focus",
      "--json",
    ]);
    assert.equal(bucketBlocked.exitCode, 1);
    assert.equal(
      (
        JSON.parse(bucketBlocked.stdout ?? "null") as {
          error?: { code?: string };
        }
      ).error?.code,
      "not_editable",
    );

    await harness.behavior.callRpc("quickAdd", { title: "Formal" });
    const formalReason = await harness.behavior.runCli([
      "update",
      "T-2",
      "--reason",
      "Not inbox",
      "--json",
    ]);
    assert.equal(formalReason.exitCode, 1);
    assert.equal(
      (
        JSON.parse(formalReason.stdout ?? "null") as {
          error?: { code?: string };
        }
      ).error?.code,
      "not_inbox",
    );

    const undone = await harness.behavior.runCli(["undo", "2", "--json"]);
    assert.equal(undone.exitCode, 0, undone.stderr);
    const afterUndo = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.equal(afterUndo.buckets.inbox[0]?.title, "Draft");
    assert.equal(afterUndo.buckets.inbox[0]?.listName, "Alpha");
    assert.equal(afterUndo.buckets.inbox[0]?.proposalReason, "From meeting 1");
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("inbox proposals can be completed directly, reopened, undone, and dismissed with a reason", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "todo" });
  try {
    plugin(bb);
    const proposed = await harness.behavior.runCli([
      "propose",
      "Upgrade Shanghai instances",
      "--reason",
      "Mentioned in standup",
      "--json",
    ]);
    assert.equal(proposed.exitCode, 0, proposed.stderr);

    const completed = await harness.behavior.runCli([
      "done",
      "T-1",
      "--note",
      "Finished on Dec 2",
      "--json",
    ]);
    assert.equal(completed.exitCode, 0, completed.stderr);
    const afterDone = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.equal(afterDone.buckets.inbox.length, 0);
    assert.equal(afterDone.counts.inbox, 0);
    assert.equal(afterDone.counts.done, 1);
    assert.equal(afterDone.done[0]?.id, "T-1");
    assert.equal(afterDone.done[0]?.logs[0]?.text, "Finished on Dec 2");

    const triageCompleted = await harness.behavior.runCli([
      "triage",
      "T-1",
      "--action",
      "accept",
      "--json",
    ]);
    assert.equal(triageCompleted.exitCode, 1);
    assert.equal(
      (
        JSON.parse(triageCompleted.stdout ?? "null") as {
          error?: { code?: string };
        }
      ).error?.code,
      "already_completed",
    );

    const reopened = await harness.behavior.runCli(["reopen", "T-1", "--json"]);
    assert.equal(reopened.exitCode, 0, reopened.stderr);
    const afterReopen = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.equal(afterReopen.buckets.inbox.length, 1);
    assert.equal(afterReopen.done.length, 0);

    assert.equal(
      (
        await harness.behavior.runCli([
          "done",
          "T-1",
          "--note",
          "Confirmed done",
          "--json",
        ])
      ).exitCode,
      0,
    );
    assert.equal(
      (await harness.behavior.runCli(["undo", "--json"])).exitCode,
      0,
    );
    const afterUndo = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.equal(afterUndo.buckets.inbox.length, 1);
    assert.equal(afterUndo.buckets.inbox[0]?.logs.length, 1);
    assert.equal(
      afterUndo.buckets.inbox[0]?.logs[0]?.text,
      "Finished on Dec 2",
    );

    const dismissed = await harness.behavior.runCli([
      "triage",
      "T-1",
      "--action",
      "dismiss",
      "--reason",
      "Cancelled in standup",
      "--json",
    ]);
    assert.equal(dismissed.exitCode, 0, dismissed.stderr);
    const history = (await harness.behavior.callRpc("listRevisions", {
      limit: 5,
    })) as { revisions: TodoRevision[] };
    assert.equal(history.revisions[0]?.action, "triage_dismiss");
    assert.match(history.revisions[0]?.summary ?? "", /Cancelled in standup/);

    assert.equal(
      (await harness.behavior.runCli(["undo", "--json"])).exitCode,
      0,
    );
    const restored = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.equal(restored.buckets.inbox.length, 1);
    assert.equal(
      restored.buckets.inbox[0]?.logs.some((log) =>
        log.text.includes("Dismissed:"),
      ),
      false,
    );
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("completing a todo or satisfying an update patch clears stale update suggestions", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "todo" });
  try {
    plugin(bb);
    for (const title of ["First", "Second", "Third"]) {
      await harness.behavior.callRpc("quickAdd", { title, bucket: "later" });
    }
    for (const args of [
      [
        "suggest",
        "T-1",
        "--bucket",
        "focus",
        "--reason",
        "Active",
        "--no-link",
        "--json",
      ],
      [
        "suggest",
        "T-2",
        "--bucket",
        "focus",
        "--reason",
        "Active",
        "--no-link",
        "--json",
      ],
      [
        "suggest",
        "T-2",
        "--done",
        "--reason",
        "Shipped",
        "--no-link",
        "--json",
      ],
      [
        "suggest",
        "T-3",
        "--bucket",
        "focus",
        "--reason",
        "Active",
        "--no-link",
        "--json",
      ],
    ]) {
      const res = await harness.behavior.runCli(args);
      assert.equal(res.exitCode, 0, res.stderr);
    }

    assert.equal(
      (await harness.behavior.runCli(["done", "T-1", "--json"])).exitCode,
      0,
    );
    const afterDone = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.equal(
      afterDone.suggestions.some((suggestion) => suggestion.itemId === "T-1"),
      false,
    );

    const suggestOnDone = await harness.behavior.runCli([
      "suggest",
      "T-1",
      "--title",
      "Rename",
      "--reason",
      "Too late",
      "--no-link",
      "--json",
    ]);
    assert.equal(suggestOnDone.exitCode, 1);
    assert.equal(
      (
        JSON.parse(suggestOnDone.stdout ?? "null") as {
          error?: { code?: string };
        }
      ).error?.code,
      "already_completed",
    );

    const accepted = (await harness.behavior.callRpc("acceptAllSuggestions", {
      ids: ["S-3", "S-2"],
    })) as { accepted: Array<{ id: string; kind: string }> };
    assert.deepEqual(accepted.accepted, [{ id: "S-3", kind: "suggestion" }]);
    const afterAccept = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.equal(
      afterAccept.done.some((item) => item.id === "T-2"),
      true,
    );
    assert.deepEqual(
      afterAccept.suggestions.map((suggestion) => suggestion.id),
      ["S-4"],
    );

    assert.equal(
      (
        await harness.behavior.runCli([
          "update",
          "T-3",
          "--bucket",
          "focus",
          "--json",
        ])
      ).exitCode,
      0,
    );
    const afterSatisfied = (await harness.behavior.callRpc(
      "listSnapshot",
      {},
    )) as TodoSnapshot;
    assert.equal(afterSatisfied.suggestions.length, 0);
    assert.equal(afterSatisfied.counts.suggestions, 0);
  } finally {
    await harness.lifecycle.dispose();
  }
});
