import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  compare,
  schedule,
  save,
  readBaseline,
  latestPair,
  verifyRelease,
} from "./browser-trend.mjs";

const a = "fork-v0.52.0-20261215.3",
  b = "fork-v0.52.0-20261215.4";
const sample = (visibleMs) => ({
  visibleMs,
  inputMs: 180,
  newRowMs: 200,
  longTasks: 0,
  blockingMs: 0,
  idleFrames: 0,
  idleStyles: 0,
  sidebarRequests: 2,
  sidebarBytes: 300,
  sideChatRequests: 1,
  sideChatBytes: 2,
  heapLowBytes: 2000,
});
const group = (...values) => values.map(sample);
const aa = group(100, 100, 100);

test("calibration comes first, then three independently paired launches per arm", () => {
  assert.deepEqual(schedule.map((k) => k[0]).join(""), "CCCCCCABBAAB");
  for (const key of ["C1", "C2", "A", "B"])
    assert.equal(schedule.filter((k) => k === key).length, 3);
});

test("alert requires all three strict thresholds and excludes same-tag controls", () => {
  const run = (start, end, noise = 0, control = false) =>
    compare(
      aa,
      group(100 + noise, 100, 100),
      group(start, start + 1, start - 1),
      group(end + 5, end, end - 1),
      control,
    );
  assert.deepEqual(run(100, 120).alerts, []);
  assert.deepEqual(run(200, 230).alerts, []);
  assert.deepEqual(run(100, 130, 30).alerts, []);
  assert.deepEqual(run(100, 131, 30, true).alerts, []);
  const result = run(100, 131, 30);
  assert.deepEqual(result.alerts, ["visibleMs"]);
  assert.deepEqual(result.metrics.visibleMs.paired, [36, 30, 31]);
  assert.deepEqual(result.metrics.visibleMs.B, { median: 131, min: 130, max: 136 });
  assert.equal(result.metrics.blockingMs.percent, null);
});

test("incomplete data cannot report a clean comparison", () => {
  for (const bad of [
    [],
    aa.slice(1),
    group(1, null, 2),
    group(1, NaN, 2),
    [...aa.slice(1), { ...sample(1), idleFrames: null }],
    [{ ...sample(1), sideChatBytes: 0 }, ...aa.slice(1)],
  ])
    assert.throws(() => compare(aa, aa, aa, bad, false));
});

test("prior results are immutable and only comparable under the same measurement conditions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "trend-test-"));
  try {
    const context = { browser: "123", fixture: "abc" };
    const report = { context, status: "ok", candidate: { tag: b }, samples: { B: aa } };
    const path = await save(dir, "time", b, report);
    await assert.rejects(save(dir, "time", b, { ...report, status: "failed" }));
    assert.deepEqual((await readBaseline(path, context)).samples.B, aa);
    await assert.rejects(readBaseline(path, { ...context, browser: "124" }));
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), report);
    for (const bad of [
      { ...report, status: "基础设施失败" },
      { ...report, samples: { B: group(null, 100, 110) } },
    ]) {
      await assert.rejects(readBaseline(await save(dir, bad.status, b, bad), context));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("weekly selection skips drafts, channels and prereleases, provenance rejects a different source", () => {
  const release = (tagName) => ({ tagName, isDraft: false, isPrerelease: false });
  assert.deepEqual(
    latestPair([
      release(b),
      release("fork-desktop-latest"),
      { ...release(b + "1"), isDraft: true },
      { ...release(b + "2"), isPrerelease: true },
      release(a),
    ]),
    [a, b],
  );
  assert.throws(() => latestPair([release(b)]));
  const source = "a".repeat(40);
  assert.throws(() => verifyRelease({ tag: a, source }, b, source));
  assert.throws(() => verifyRelease({ tag: a, source }, a, "b".repeat(40)));
});

test("invalid runtime tags fail before download and leave a diagnostic, not a baseline", async () => {
  const home = await mkdtemp(join(tmpdir(), "trend-home-"));
  try {
    const { spawnSync } = await import("node:child_process");
    const { readdir } = await import("node:fs/promises");
    const result = spawnSync(process.execPath, ["scripts/browser-trend.mjs", a, "bad"], {
      env: { ...process.env, HOME: home },
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    const dir = join(home, ".local/state/bb-perf-trend");
    const [path] = await readdir(dir);
    const report = JSON.parse(await readFile(join(dir, path), "utf8"));
    assert.equal(report.status, "基础设施失败");
    assert.match(report.error, /bad/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("the fixed comment reports the degraded metric and the matching reference", async () => {
  const { summary } = await import("./browser-trend.mjs");
  const report = {
    tags: [a, b],
    previous: { tag: a },
    context: { browser: "123" },
    collection: "sha",
    status: "趋势告警",
    comparison: compare(aa, aa, aa, group(151, 130, 131), false),
    history: [],
    replay: "replay",
  };
  const comment = summary(report);
  assert(comment.includes("趋势告警 · 对比 " + a + " · visibleMs +31 ms"));
  assert(comment.endsWith("> AGENT GENERATED"));
});

test("history compares the latest matching A and fixed first success despite interrupted saves", async () => {
  const { history } = await import("./browser-trend.mjs");
  const { writeFile } = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "trend-history-"));
  try {
    const context = { browser: "123", fixture: "abc" };
    const candidate = { tag: b };
    const previous = { tag: a };
    const report = {
      context,
      previous,
      candidate,
      samples: { C1: aa, C2: aa, A: aa, B: group(150, 150, 150) },
    };
    const prior = { status: "ok", context, samples: { B: aa }, candidate };
    const first = await save(dir, "01", b, prior);
    await save(dir, "02", a, { ...prior, candidate: previous });
    const last = await save(dir, "03", a, { ...prior, candidate: previous });
    const recent = await save(dir, "04", b, prior);
    await save(dir, "05", a, { ...prior, candidate: previous, status: "趋势告警" });
    await save(dir, "06", b, { ...prior, context: { browser: "124" } });
    await save(dir, "07", a, { ...prior, candidate: previous, samples: { B: [] } });
    const broken = join(dir, "08.json");
    await writeFile(broken, "{");
    await history(report, undefined, dir);
    assert.deepEqual(
      report.history.map((c) => c.path),
      [last, first],
    );
    assert.deepEqual(
      report.history.map((c) => c.alerts),
      [["visibleMs"], []],
    );
    assert.equal(report.skippedHistory.length, 2);
    await history(report, recent, dir);
    assert.deepEqual(
      report.history.map((c) => c.path),
      [recent, first],
    );
    await assert.rejects(history(report, broken, dir));
    report.previous = { tag: "fork-v0.52.0-20261215.1" };
    await history(report, undefined, dir);
    assert.deepEqual(
      report.history.map((c) => c.path),
      [recent, first],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("dirty inputs, mid-run dependency updates and mixed engines invalidate a run", async () => {
  const { checkout, recordSample } = await import("./browser-trend.mjs");
  const { execFileSync } = await import("node:child_process");
  const { mkdir, writeFile } = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "trend-input-"));
  try {
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
    );
    const git = (...args) =>
      execFileSync("git", args, { cwd: dir, env: cleanEnv });
    git("init", "-q");
    git("config", "user.name", "Trend test");
    git("config", "user.email", "test@example.org");
    await mkdir(join(dir, "scripts"));
    const file = join(dir, "scripts/browser-trend.mjs");
    await writeFile(file, "first");
    const plugin = join(dir, "plugins/team");
    await mkdir(plugin, { recursive: true });
    await writeFile(join(plugin, "package-lock.json"), "first");
    git("add", ".");
    git("commit", "-qm", "fixture");
    const check = checkout(dir);
    assert.equal(check.collection, git("rev-parse", "HEAD").toString().trim());
    assert(check.fixture.includes(git("rev-parse", "HEAD:plugins/team/package-lock.json").toString().trim()));
    await writeFile(file, "changed");
    assert.throws(() => checkout(dir), /Uncommitted/);
    await writeFile(file, "first");
    await writeFile(join(plugin, "package-lock.json"), "second");
    git("commit", "-qam", "change");
    assert.throws(() => check.verify());
    assert.notEqual(checkout(dir).fixture, check.fixture);
    const context = {};
    recordSample(context, { ...sample(10), browser: "123" });
    assert.equal(context.browser, "123");
    assert.throws(() => recordSample(context, { ...sample(10), browser: "124" }));
    assert.throws(() => recordSample({}, { ...sample(10), browser: null }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
