import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { homedir, hostname, tmpdir } from "node:os";
import { join } from "node:path";

const repo = "hxy91819/bb";
const tagPattern = /^fork-v\d+\.\d+\.\d+-\d{8}\.\d+$/;
const directory = join(homedir(), ".local/state/bb-perf-trend");
const metrics = [
  "visibleMs",
  "inputMs",
  "newRowMs",
  "longTasks",
  "blockingMs",
  "idleFrames",
  "idleStyles",
  "sidebarRequests",
  "sidebarBytes",
  "sideChatRequests",
  "sideChatBytes",
  "heapLowBytes",
];
export const schedule = ["C1", "C2", "C2", "C1", "C1", "C2", "A", "B", "B", "A", "A", "B"];

function validate(group) {
  assert.equal(group.length, 3, "Incomplete launch group");
  for (const sample of group) validateSample(sample);
}

function validateSample(sample) {
  for (const key of metrics) {
    const value = sample[key];
    assert(Number.isFinite(value) && value >= 0, "Missing or invalid " + key);
    if (!key.endsWith("Ms")) assert(Number.isSafeInteger(value), key);
    if (!["longTasks", "blockingMs", "idleFrames", "idleStyles"].includes(key))
      assert(value > 0, "No observations for " + key);
  }
}

function stats(group, key) {
  const [min, median, max] = group.map((s) => s[key]).sort((a, b) => a - b);
  return { min, median, max };
}

export function compare(c1, c2, a, b, control) {
  for (const group of [c1, c2, a, b]) validate(group);
  const report = { alerts: [], metrics: {} };
  for (const key of metrics) {
    const pairs = (left, right) => right.map((s, i) => s[key] - left[i][key]);
    const aa = pairs(c1, c2);
    const noise = Math.max(...aa.map(Math.abs));
    const A = stats(a, key),
      B = stats(b, key);
    const delta = B.median - A.median;
    const percent = A.median === 0 ? null : (100 * delta) / A.median;
    report.metrics[key] = {
      C1: stats(c1, key),
      C2: stats(c2, key),
      aa,
      noise,
      A,
      B,
      paired: pairs(a, b),
      delta,
      percent,
    };
    if (
      !control &&
      key.endsWith("Ms") &&
      delta > 20 &&
      percent !== null &&
      percent > 15 &&
      delta > noise
    )
      report.alerts.push(key);
  }
  return report;
}

export async function save(dir, time, tag, report) {
  await mkdir(dir, { recursive: true });
  const path = join(dir, time + "-" + tag + ".json");
  const staging = await mkdtemp(join(dir, ".saving-"));
  try {
    const file = join(staging, "report");
    await writeFile(file, JSON.stringify(report, null, 2) + "\n");
    await link(file, path);
    return path;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function readBaseline(path, context) {
  const previous = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(previous.context, context, "Baseline measurement conditions differ");
  assert(["ok", "趋势告警"].includes(previous.status), "Invalid baseline status");
  assert.match(previous.candidate.tag, tagPattern);
  validate(previous.samples.B);
  return previous;
}

export function latestPair(releases) {
  const tags = releases
    .filter((r) => !r.isDraft && !r.isPrerelease && tagPattern.test(r.tagName))
    .map((r) => r.tagName);
  tags.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  assert(tags.length >= 2, "Need two published releases");
  return tags.slice(-2);
}

function command(name, ...args) {
  return execFileSync(name, args, { encoding: "utf8", timeout: 180000 }).trim();
}

export function verifyRelease(release, tag, source) {
  assert.equal(release.tag, tag);
  assert.match(source, /^[0-9a-f]{40}$/);
  assert.equal(release.source, source);
}

async function download(dir, tag) {
  const archive = "bb-" + tag + "-linux-x64.tar.gz";
  const source = command("gh", "api", "repos/" + repo + "/commits/" + tag, "--jq", ".sha");
  command(
    "gh",
    "release",
    "download",
    tag,
    "-R",
    repo,
    "-D",
    dir,
    "-p",
    archive,
    "-p",
    archive + ".sha256",
  );
  const expected = (await readFile(join(dir, archive + ".sha256"), "utf8")).trim().split(/\s+/);
  const hash = command("sha256sum", join(dir, archive)).split(" ")[0];
  assert.deepEqual(expected, [hash, archive], "Release checksum mismatch");
  const runtime = join(dir, tag);
  await mkdir(runtime);
  command("tar", "xzf", join(dir, archive), "-C", runtime, "--strip-components=1");
  const release = JSON.parse(await readFile(join(runtime, "release.json"), "utf8"));
  verifyRelease(release, tag, source);
  return { tag, source, sha256: hash };
}

export async function history(report, baseline, dir = directory) {
  const { context, samples, previous, candidate } = report;
  const files = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
  const compatible = [];
  report.skippedHistory = [];
  for (const name of files) {
    const path = join(dir, name);
    const data = await readFile(path, "utf8");
    try {
      const entry = JSON.parse(data);
      if (entry?.status !== "ok" || !isDeepStrictEqual(entry.context, context)) continue;
      assert.match(entry.candidate?.tag, tagPattern);
      validate(entry.samples?.B);
      compatible.push({ path, tag: entry.candidate.tag });
    } catch {
      report.skippedHistory.push(name);
    }
  }
  const last = compatible.findLast((entry) => entry.tag === previous.tag) ?? compatible.at(-1);
  const paths = new Set([baseline ?? last?.path, compatible[0]?.path]);
  report.history = [];
  for (const path of paths) {
    if (!path) continue;
    const prior = await readBaseline(path, context);
    const comparison = compare(
      samples.C1,
      samples.C2,
      prior.samples.B,
      samples.B,
      previous.tag === candidate.tag || prior.candidate.tag === candidate.tag,
    );
    report.history.push({ path, reference: prior.candidate, ...comparison });
  }
}

export function checkout(root) {
  const git = (...args) => command("git", "-C", root, ...args);
  const inputs = [
    "plugins/thread-list",
    "plugins/composer-tools",
    "scripts/browser-fixture.mjs",
    "scripts/browser-trend-measure.mjs",
  ];
  const collection = git("rev-parse", "HEAD");
  const fixture = git("ls-tree", collection, ...inputs);
  function verify() {
    assert.equal(
      git("status", "--porcelain", "--", ...inputs, "scripts/browser-trend.mjs"),
      "",
      "Uncommitted measurement changes",
    );
    assert.equal(git("rev-parse", "HEAD"), collection, "Collection changed during measurement");
  }
  verify();
  return { collection, fixture, verify };
}

export function recordSample(context, sample) {
  validateSample(sample);
  assert.match(sample.browser, /^\d/);
  context.browser ??= sample.browser;
  assert.equal(sample.browser, context.browser);
}

async function run(report, args) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    args,
    options: { weekly: { type: "boolean" }, baseline: { type: "string" } },
  });
  assert.equal(
    positionals.length,
    values.weekly ? 0 : 2,
    "Use PREVIOUS CURRENT [--baseline FILE] or --weekly",
  );
  const [a, b] = values.weekly
    ? latestPair(
        JSON.parse(
          command(
            "gh",
            "release",
            "list",
            "-R",
            repo,
            "-L",
            "100",
            "--json",
            "tagName,isDraft,isPrerelease",
          ),
        ),
      )
    : positionals;
  for (const tag of [a, b]) assert.match(tag, tagPattern);
  report.tags = [a, b];
  report.replay = "npm run --silent benchmark:trend -- " + a + " " + b;
  const check = checkout(join(import.meta.dirname, ".."));
  report.collection = check.collection;
  report.context = { version: 1, host: hostname(), node: process.version, fixture: check.fixture };
  const { measure } = await import("./browser-trend-measure.mjs");
  const dir = await mkdtemp(join(tmpdir(), "bb-trend-"));
  try {
    report.previous = await download(dir, a);
    report.candidate = a === b ? report.previous : await download(dir, b);
    const samples = (report.samples = { C1: [], C2: [], A: [], B: [] });
    report.schedule = schedule;
    for (const arm of schedule) {
      const tag = arm === "B" ? b : a;
      console.error(new Date().toISOString(), arm, tag);
      const sample = await measure(join(dir, tag));
      recordSample(report.context, sample);
      samples[arm].push(sample);
    }
    check.verify();
    report.comparison = compare(samples.C1, samples.C2, samples.A, samples.B, a === b);
    await history(report, values.baseline);
    report.status = [report.comparison, ...report.history].some((c) => c.alerts.length)
      ? "趋势告警"
      : "ok";
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function summary(report) {
  const lines = [
    "## #33 周期趋势 · " + report.status,
    "",
    report.tags.join(" → ") +
      " · Chromium " +
      report.context.browser +
      " · 集合 " +
      report.collection,
    "",
    "每组 3 次独立冷启动。单位见指标名，括号为范围。",
    "",
    "|指标|A|B|A/A 最大配对绝对差|",
    "|---|---:|---:|---:|",
  ];
  const fmt = (n) => Number(n.toFixed(2));
  const cell = (s) => fmt(s.median) + " (" + fmt(s.min) + "–" + fmt(s.max) + ")";
  for (const [key, { A, B, noise }] of Object.entries(report.comparison.metrics))
    lines.push("|" + [key, cell(A), cell(B), fmt(noise)].join("|") + "|");
  for (const c of [report.comparison, ...report.history]) {
    if (c.alerts.length)
      lines.push(
        "",
        "趋势告警 · 对比 " +
          (c.reference ?? report.previous).tag +
          " · " +
          c.alerts.map((key) => key + " +" + fmt(c.metrics[key].delta) + " ms").join("、"),
      );
  }
  lines.push("", "复跑 `" + report.replay + "`", "", "> AGENT GENERATED");
  return lines.join("\n");
}

if (import.meta.main) {
  const started = new Date().toISOString();
  const report = { started };
  await mkdir(directory, { recursive: true });
  try {
    await run(report, process.argv.slice(2));
  } catch (error) {
    report.status = "基础设施失败";
    report.error = error.message;
    console.error(report.status, report.error);
    process.exitCode = 1;
  }
  const path = await save(
    directory,
    started.replaceAll(":", "-"),
    report.tags?.[1] ?? "unknown",
    report,
  );
  console.log(report.status, path);
  if (report.status === "趋势告警" && process.argv.includes("--weekly"))
    command("gh", "issue", "comment", "33", "-R", repo, "--body", summary(report));
}
