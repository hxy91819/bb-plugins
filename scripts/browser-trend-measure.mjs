import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "../plugins/composer-tools/node_modules/playwright-core/index.mjs";
import { withFixture } from "./browser-fixture.mjs";

function instrument() {
  const fetchLocal = window.fetch;
  window.fetch = (input, init) =>
    new URL(input.url ?? input, location.href).origin === location.origin
      ? fetchLocal(input, init)
      : Promise.reject(new TypeError("Outside fixture"));
  window.hit = (node) => {
    if (!node) return false;
    const { x, y, width, height } = node.getBoundingClientRect();
    return (
      width > 0 &&
      height > 0 &&
      node.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    );
  };
  window.tasks = [];
  if (!PerformanceObserver.supportedEntryTypes.includes("longtask"))
    throw Error("Missing long task observer");
  new PerformanceObserver((list) => {
    for (const { startTime, duration } of list.getEntries()) tasks.push({ startTime, duration });
  }).observe({ type: "longtask" });
}

async function switchTo(page, id, index) {
  const link = page.locator('a[data-sidebar-thread-id="' + id + '"]:visible');
  await link.evaluate(
    (element, { id, index }) => {
      element.addEventListener(
        "click",
        (event) => {
          if (!event.isTrusted) return;
          const start = performance.now();
          const sample = (window.switchSample = { id, start });
          const root = '[data-thread-window="' + id + '"]';
          function observe() {
            const panel = document.querySelector(root);
            if (panel && location.pathname.includes(id)) {
              const last = Array.from(panel.querySelectorAll("[data-message-column] p")).find(
                (p) => p.textContent === "BENCH" + index + " reply 159",
              );
              if (hit(last)) sample.visibleMs ??= performance.now() - start;
              const editor = panel.querySelector("[contenteditable=true][role=textbox]");
              if (!sample.ready && hit(editor)) {
                sample.ready = true;
                editor.addEventListener(
                  "input",
                  (e) => {
                    if (e.isTrusted && e.data === "x") sample.inputMs = performance.now() - start;
                  },
                  { once: true },
                );
                editor.focus();
              }
            }
            if (!sample.ready || sample.visibleMs === undefined) requestAnimationFrame(observe);
          }
          requestAnimationFrame(observe);
        },
        { capture: true, once: true },
      );
    },
    { id, index },
  );
  await link.click();
  await page.waitForFunction((id) => window.switchSample?.id === id && switchSample.ready, id);
  await page.keyboard.press("x");
  await page.waitForFunction(
    () => Number.isFinite(switchSample.inputMs) && Number.isFinite(switchSample.visibleMs),
  );
  const editor = page
    .locator('[data-thread-window="' + id + '"] [contenteditable=true][role=textbox]:visible')
    .first();
  assert.equal(await editor.textContent(), "x");
  await page.keyboard.press("Backspace");
  assert.equal(await editor.textContent(), "");
  await page.waitForTimeout(400);
  return page.evaluate(() => window.switchSample);
}

async function newRow(page, projectId) {
  return page.evaluate(async (projectId) => {
    const body = JSON.stringify({
      projectId,
      origin: "sdk",
      title: "Trend row",
      providerId: "codex",
      model: "gpt-5",
      environment: { type: "reuse", environmentId: "env_0000000000" },
      input: [{ type: "text", text: "Trend row" }],
      sendAt: Date.now() + 86400000,
    });
    const start = performance.now();
    const response = await fetch("/api/v1/threads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error("Create failed: " + response.status);
    const result = await response.json();
    const { id } = result.thread ?? result;
    while (performance.now() - start < 10000) {
      await new Promise(requestAnimationFrame);
      const row = document.querySelector('a[data-sidebar-thread-id="' + id + '"]');
      if (
        hit(row) &&
        row.parentElement.querySelector(".bb-thread-title")?.innerText.includes("Trend row")
      )
        return performance.now() - start;
    }
    throw Error("New row missing");
  }, projectId);
}

async function idle(page, cdp) {
  const events = [];
  cdp.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value)
      if (["BeginMainThreadFrame", "trend-start", "trend-end"].includes(event.name))
        events.push(event);
  });
  await cdp.send("Tracing.start", {
    categories: "devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline.frame",
  });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const styles = async () => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    const count = metrics.find((m) => m.name === "RecalcStyleCount")?.value;
    assert(Number.isInteger(count), "Missing RecalcStyleCount");
    return count;
  };
  const before = await styles();
  await page.evaluate(async () => {
    performance.mark("trend-start");
    await new Promise((done) => setTimeout(done, 10000));
    performance.mark("trend-end");
  });
  const idleStyles = (await styles()) - before;
  const complete = once(cdp, "Tracing.tracingComplete", { signal: AbortSignal.timeout(10000) });
  await cdp.send("Tracing.end");
  const [result] = await complete;
  assert(!result.dataLossOccurred);
  const start = events.find((e) => e.name === "trend-start");
  const end = events.find((e) => e.name === "trend-end");
  assert(start && end && end.ts - start.ts >= 9999000, "Missing idle interval");
  const frames = events.filter(
    (e) => e.name === "BeginMainThreadFrame" && e.pid === start.pid && e.tid === start.tid,
  );
  assert(
    frames.some((e) => e.ts <= start.ts),
    "Missing frame positive control",
  );
  return { idleFrames: frames.filter((e) => e.ts > start.ts && e.ts < end.ts).length, idleStyles };
}

function observeRequests(page) {
  let phase = "load";
  const requests = [];
  function record(request) {
    const url = new URL(request.url());
    const kind =
      url.pathname.endsWith("/sidebar-bootstrap") || url.pathname.endsWith("/sidebar-page")
        ? "sidebar"
        : url.pathname === "/api/v1/threads" &&
            url.searchParams.get("originPluginId") === "side-chat"
          ? "sideChat"
          : null;
    if (kind) requests.push({ kind, request, phase });
  }
  page.on("request", record);
  async function finish() {
    page.off("request", record);
    const counts = { sidebarRequests: 0, sidebarBytes: 0, sideChatRequests: 0, sideChatBytes: 0 };
    const responses = [];
    for (const { kind, request, phase } of requests) {
      const response = await request.response();
      assert(response?.ok(), kind + " response missing or failed");
      const bytes = (await response.body()).length;
      assert(bytes > 0, kind + " empty response");
      counts[kind + "Requests"]++;
      counts[kind + "Bytes"] += bytes;
      responses.push({ phase, kind, view: new URL(request.url()).searchParams.get("view"), bytes });
    }
    return { ...counts, responses };
  }
  return {
    finish,
    begin(name) {
      phase = name;
    },
  };
}

export async function measure(runtime) {
  return withFixture(
    runtime,
    async ({ origin, projectId, threadIds }) => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({
          viewport: { width: 1400, height: 890 },
          deviceScaleFactor: 2,
          serviceWorkers: "block",
        });
        page.setDefaultTimeout(10000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.addInitScript(instrument);
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Performance.enable");
        const network = observeRequests(page);
        await page.goto(origin + "/projects/" + projectId, { waitUntil: "domcontentloaded" });
        await page.getByRole("button", { name: "Load more threads" }).waitFor();
        const click = (i) => switchTo(page, threadIds[i], i);
        for (const i of [0, 1, 0]) await click(i);
        network.begin("idle");
        const quiet = await idle(page, cdp);
        network.begin("switch");
        const switches = [],
          heaps = [];
        for (let round = 0; round < 3; round++) {
          switches.push(await click(1), await click(0));
          await cdp.send("HeapProfiler.collectGarbage");
          heaps.push((await cdp.send("Runtime.getHeapUsage")).usedSize);
        }
        network.begin("create");
        const newRowMs = await newRow(page, projectId);
        await page.waitForTimeout(3000);
        const tasks = await page.evaluate(() => window.tasks);
        const measured = tasks.filter((t) => t.startTime >= switches[0].start);
        const requests = await network.finish();
        assert.deepEqual(errors, []);
        const mean = (key) => {
          assert(
            switches.every((s) => Number.isFinite(s[key]) && s[key] > 0),
            key,
          );
          return switches.reduce((sum, s) => sum + s[key], 0) / switches.length;
        };
        assert(heaps.every((value) => Number.isFinite(value) && value > 0));
        return {
          browser: browser.version(),
          switches,
          heaps,
          tasks: measured,
          visibleMs: mean("visibleMs"),
          inputMs: mean("inputMs"),
          newRowMs,
          longTasks: measured.length,
          blockingMs: measured.reduce((sum, t) => sum + Math.max(0, t.duration - 50), 0),
          heapLowBytes: Math.min(...heaps),
          ...quiet,
          ...requests,
        };
      } finally {
        await browser.close();
      }
    },
    { builtin: true },
  );
}
