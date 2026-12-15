import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { withFixture } from "./browser-fixture.mjs";

const fixtureOptions = {
  provider: "thread-list-extras/thread-list",
  pagination: true,
  builtin: false,
};
const cases = [
  { id: "extras", builtin: false },
  { id: "coexistence", builtin: true },
  { id: "different-sort", builtin: true },
  { id: "disabled-again", builtin: false },
  { id: "explicit-full", builtin: false },
];
function counts() {
  return { compact: 0, full: 0 };
}

const viewport = { width: 1400, height: 890 };

export function checkResults(results) {
  assert.deepEqual(
    results.map((row) => row.id),
    cases.map((row) => row.id),
  );
  for (const { id, initial, switching, renamed, ui } of results) {
    const full = id === "explicit-full";
    for (const [phase, counts] of Object.entries({
      initial,
      switching,
      renamed,
    })) {
      const label = id + " " + phase;
      for (const key of ["compact", "full"])
        assert(
          Number.isSafeInteger(counts[key]) && counts[key] >= 0,
          label + " missing " + key,
        );
      if (!full) assert.equal(counts.full, 0, label + " unexpected full");
      const expected = full ? "full" : "compact";
      if (phase !== "switching")
        assert(counts[expected] > 0, label + " missing " + expected);
    }
    assert.equal(ui.title, "Open Renamed " + id + " in Benchmark");
    assert.deepEqual(ui.opened, [0, 1, 0]);
    assert.equal(ui.loadMore, !full);
    if (id === "coexistence") {
      assert.deepEqual(ui.rows, [50, 50, 100, 112]);
      assert.equal(ui.destination, "Review");
    }
  }
}

async function checkPages(page, more, threadIds) {
  await page.setViewportSize({ width: viewport.width, height: 5000 });
  const rows = [];
  async function verify(size) {
    await page.waitForFunction(
      (count) =>
        document.querySelectorAll("a[data-sidebar-thread-id]").length === count,
      size,
    );
    const ids = await page
      .locator("a[data-sidebar-thread-id]")
      .evaluateAll((links) =>
        links.map((link) => link.dataset.sidebarThreadId).sort(),
      );
    assert.deepEqual(ids, threadIds.slice(0, size));
    rows.push(ids.length);
  }
  await verify(50);
  let requests = 0;
  let fail = true;
  await page.route("**/threads/sidebar-page?*", (route) => {
    requests++;
    return fail ? route.fulfill({ status: 503 }) : route.continue();
  });
  await more.click();
  await more.filter({ hasText: "Retry loading" }).waitFor();
  await verify(50);
  fail = false;
  for (const size of [100, 112]) {
    const before = requests;
    await more.click();
    await verify(size);
    assert.equal(requests - before, 1);
  }
  await more.waitFor({ state: "hidden" });
  return rows;
}

async function measure(
  browser,
  { cli, origin, projectId, threadIds },
  result,
  previous,
) {
  const { id, builtin } = result;
  const plugins = (await cli("plugin", "list")).plugins;
  const plugin = plugins.find((p) => p.id === "thread-list");
  assert.equal(plugin?.enabled, builtin);
  if (builtin) assert.equal(plugin.status, "running");
  const page = await browser.newPage({
    viewport,
    deviceScaleFactor: 2,
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(15000);
  try {
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort(),
    );
    let phase = "initial";
    const unexpectedViews = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (!url.pathname.endsWith("/sidebar-bootstrap")) return;
      const view = url.searchParams.get("view");
      if (view === null) result[phase].full++;
      else if (view === "compact") result[phase].compact++;
      else unexpectedViews.push(view);
    });
    const url = (i) =>
      origin + "/projects/" + projectId + "/threads/" + threadIds[i];
    const row = (i) =>
      page.locator('a[data-sidebar-thread-id="' + threadIds[i] + '"]:visible');
    const more = page.getByRole("button", { name: "Load more threads" });
    async function ready(i) {
      await page.waitForURL(url(i));
      await page
        .locator("[data-message-column]:visible")
        .getByText("BENCH" + i + " reply 159")
        .first()
        .waitFor();
      await row(i).waitFor();
      result.ui.opened.push(i);
    }
    const title = (name) =>
      row(1).and(
        page.getByRole("link", {
          name: "Open " + name + " in Benchmark",
          exact: true,
        }),
      );
    await page.goto(url(0), { waitUntil: "domcontentloaded" });
    await ready(0);
    await page.locator("[data-sidebar-thread-project-name]").first().waitFor();
    await title(previous).waitFor();
    if (id !== "explicit-full") await more.waitFor();
    phase = "switching";
    if (id === "coexistence") {
      await row(1).click({ button: "right" });
      const move = page.getByRole("menuitem", { name: "Move to section" });
      await move.first().hover();
      const destination = page.getByRole("menuitem", {
        name: "Review",
        exact: true,
      });
      await destination.waitFor();
      result.ui.destination = await destination.innerText();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
    }
    for (const i of [1, 0]) {
      await row(i).click();
      await ready(i);
    }
    phase = "renamed";
    const next = "Renamed " + id;
    await cli("thread", "update", threadIds[1], "--title", next);
    await title(next).waitFor();
    await page.waitForTimeout(3000);
    result.ui.title = await title(next).getAttribute("aria-label");
    result.ui.loadMore = await more.isVisible();
    if (id === "coexistence") {
      phase = "paging";
      result.paging = counts();
      result.ui.rows = await checkPages(page, more, threadIds);
      assert.equal(result.paging.full, 0);
    }
    if (id === "explicit-full") {
      await page.setViewportSize({ width: viewport.width, height: 5000 });
      await row(111).waitFor();
    }
    assert.deepEqual(unexpectedViews, []);
    return next;
  } finally {
    await page.close();
  }
}

async function run(runtime, report) {
  const require = createRequire(
    new URL("../plugins/composer-tools/package.json", import.meta.url),
  );
  const { chromium } = require("playwright-core");
  const browser = await chromium.launch();
  try {
    report.chromium = browser.version();
    await withFixture(
      runtime,
      async (fixture) => {
        report.runtime = { ...fixture.release };
        report.runtime.builtinAppSha256 = createHash("sha256")
          .update(
            await readFile(
              join(
                runtime,
                "node_modules/bb-app/server/dist/builtin-plugins/thread-list/dist/app.js",
              ),
            ),
          )
          .digest("hex");
        assert.match(report.runtime.source, /^[a-f0-9]{40}$/);
        await fixture.cli("thread", "section", "create", "Review");
        let previous = "Benchmark 1";
        for (const entry of cases) {
          const result = {
            ...entry,
            initial: counts(),
            switching: counts(),
            renamed: counts(),
            ui: { opened: [] },
          };
          report.results.push(result);
          const { cli } = fixture;
          if (entry.id === "coexistence")
            await cli("plugin", "enable", "thread-list");
          if (entry.id === "different-sort")
            await cli(
              "thread-list",
              "prefs",
              "set",
              "chronologicalSort",
              "created",
            );
          if (entry.id === "disabled-again")
            await cli("plugin", "disable", "thread-list");
          if (entry.id === "explicit-full")
            await cli(
              "thread-list-extras",
              "prefs",
              "set",
              "chronologicalSort",
              "created",
            );
          previous = await measure(browser, fixture, result, previous);
        }
      },
      fixtureOptions,
    );
    checkResults(report.results);
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const report = {
    scenario: "sidebar-coexistence",
    fixture: fixtureOptions,
    collection: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: import.meta.dirname,
      encoding: "utf8",
    }).trim(),
    replay: 'npm run --silent check:sidebar -- "$BB_052_DIR"',
    results: [],
  };
  try {
    await run(process.argv[2], report);
    report.passed = true;
  } catch (error) {
    report.passed = false;
    report.error = error.message;
    process.exitCode = 1;
  }
  console.log(JSON.stringify(report, null, 2));
}
