import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { withFixture } from "./browser-fixture.mjs";

const require = createRequire(
  new URL("../plugins/composer-tools/package.json", import.meta.url),
);
const { chromium, webkit } = require("playwright-core");
const [runtime, engine = "both", repeat = "1"] = process.argv.slice(2);
assert(
  runtime &&
    ["both", "webkit", "chromium"].includes(engine) &&
    Number.isSafeInteger(+repeat) &&
    +repeat > 0,
  "Usage: node scripts/browser-benchmark.mjs RUNTIME_DIR [both|chromium|webkit] [rounds]",
);
const viewport = { width: 1194, height: 834 };
const report = {
  schema: 1,
  collection: execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim(),
  fixture: { threads: 112, longThreads: 2, turnsPerLongThread: 160 },
  platform: process.platform,
  arch: process.arch,
  playwright: require("playwright-core/package.json").version,
  profile: {
    viewport,
    dpr: 2,
    touch: true,
    keyboard: "viewport resize",
    background: "synthetic visibilitychange and focus",
    physicalDevice: false,
  },
  browsers: [],
};

// Installed before app startup, including on warm navigation.
function instrument() {
  // Prevent BB's local daemon discovery from probing the operator's host.
  // Playwright routing would also disable the HTTP cache for the warm run.
  const fetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : input,
      location.href,
    );
    if (url.origin !== location.origin)
      return Promise.reject(new TypeError("Outside fixture"));
    return fetch(input, init);
  };
  Object.defineProperties(navigator, {
    platform: { value: "MacIntel" },
    maxTouchPoints: { value: 5 },
  });
  const tasks = PerformanceObserver.supportedEntryTypes.includes("longtask")
    ? []
    : null;
  const observer =
    tasks &&
    new PerformanceObserver((list) => tasks.push(...list.getEntries()));
  observer?.observe({ type: "longtask", buffered: true });
  let start = 0,
    last = 0,
    gaps = [],
    focus = 0;
  document.addEventListener(
    "focusin",
    (e) => {
      if (e.target.closest("[data-app-composer]")) focus++;
    },
    true,
  );
  let tap, route, previous;
  document.addEventListener(
    "pointerdown",
    () => {
      tap = performance.now();
      previous = location.pathname;
    },
    true,
  );
  function frame() {
    const now = performance.now();
    if (tap && previous !== location.pathname) route ??= now - tap;
    if (last) gaps.push(now - last);
    last = now;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  window.beginSample = () => {
    start = performance.now();
    tap = route = undefined;
    last = start;
    gaps = [];
    focus = 0;
  };
  window.finishSample = () => {
    const elapsedMs = performance.now() - start;
    tasks?.push(...observer.takeRecords());
    const longs = tasks?.filter((t) => t.startTime >= start);
    gaps.sort((a, b) => a - b);
    return {
      elapsedMs,
      ...(route != null && {
        tapToRouteMs: route,
        tapToReadyMs: start + elapsedMs - tap,
      }),
      frames: gaps.length,
      maxGapMs: gaps.at(-1) ?? null,
      p95GapMs: gaps[Math.ceil(gaps.length * 0.95) - 1] ?? null,
      longTasks: longs?.length ?? null,
      longTaskMs: longs?.reduce((sum, t) => sum + t.duration, 0) ?? null,
      nodes: document.querySelectorAll("*").length,
      columns: document.querySelectorAll("[data-message-column]").length,
      composerFocusEvents: focus,
      scrollY: window.scrollY,
    };
  };
}

async function run(page, { origin, projectId, threadIds }, group, cdp) {
  const rows = [];
  const url = (i) =>
    origin + "/projects/" + projectId + "/threads/" + threadIds[i];
  const row = (i) =>
    page
      .locator('[data-sidebar-thread-id="' + threadIds[i] + '"]:visible')
      .first();
  const ready = async (i) => {
    await page.waitForFunction(
      ({ target, marker }) =>
        location.href === target &&
        Array.from(document.querySelectorAll("[data-message-column]")).some(
          (el) => el.textContent.includes(marker) && el.getClientRects().length,
        ),
      { target: url(i), marker: "BENCH" + i },
    );
    await row(i).waitFor();
  };
  const metrics = async () =>
    cdp
      ? Object.fromEntries(
          (await cdp.send("Performance.getMetrics")).metrics.map((m) => [
            m.name,
            m.value,
          ]),
        )
      : null;
  let requests = 0,
    failed = 0,
    errors = 0;
  const count = () => requests++;
  const response = (r) => {
    if (r.status() >= 400) {
      failed++;
    }
  };
  const error = () => {
    errors++;
  };
  page.on("request", count).on("response", response).on("pageerror", error);
  async function sample(scenario, action) {
    requests = failed = errors = 0;
    const before = await metrics();
    if (scenario !== "load") await page.evaluate(() => window.beginSample());
    const extra = await action();
    const values = await page.evaluate(async () => {
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      return window.finishSample();
    });
    const after = await metrics();
    const delta = (key) =>
      Number.isFinite(after?.[key] - before?.[key])
        ? (after[key] - before[key]) * 1000
        : null;
    rows.push({
      group,
      scenario,
      ...extra,
      ...values,
      requests,
      httpErrors: failed,
      pageErrors: errors,
      scriptMs: delta("ScriptDuration"),
      layoutMs: delta("LayoutDuration"),
      styleMs: delta("RecalcStyleDuration"),
      heapBytes: after?.JSHeapUsedSize ?? null,
    });
  }
  await sample("load", async () => {
    await page.goto(url(0), { waitUntil: "domcontentloaded" });
    await ready(0);
    return page.evaluate(() => ({
      fcpMs:
        performance.getEntriesByName("first-contentful-paint")[0]?.startTime ??
        null,
      userAgent: navigator.userAgent,
    }));
  });
  for (const target of [1, 0, 1, 0]) {
    await row(target).scrollIntoViewIfNeeded();
    await sample("switch", async () => {
      await row(target).tap();
      await ready(target);
      return { target };
    });
  }
  await sample("read", () => page.waitForTimeout(6500));
  await sample("scroll", async () =>
    page.evaluate(async () => {
      const el = [...document.querySelectorAll("[data-thread-window] *")].find(
        (e) =>
          e.querySelector("[data-message-column]") &&
          e.scrollHeight > e.clientHeight + 100 &&
          /^(auto|scroll)$/.test(getComputedStyle(e).overflowY),
      );
      if (!el) throw Error("Missing scrollable transcript");
      let distancePx = 0;
      const first =
        el.scrollTop > (el.scrollHeight - el.clientHeight) / 2 ? -1 : 1;
      for (const sign of [first, -first])
        for (let i = 0; i < 30; i++) {
          const y = el.scrollTop;
          el.dispatchEvent(
            new WheelEvent("wheel", { bubbles: true, deltaY: sign * 120 }),
          );
          el.scrollBy({ top: sign * 120, behavior: "instant" });
          await new Promise(requestAnimationFrame);
          distancePx += Math.abs(el.scrollTop - y);
        }
      if (!distancePx) throw Error("Transcript did not move");
      return { distancePx };
    }),
  );
  const editor = page
    .locator(
      "[data-app-composer] [data-promptbox-editor-scroll] [role=textbox][contenteditable=true]:visible",
    )
    .first();
  for (let i = 0; i < 3; i++) {
    await sample("keyboard-open", async () => {
      await editor.tap();
      await page.waitForFunction(() =>
        document.activeElement?.matches(
          "[data-app-composer] [contenteditable=true]",
        ),
      );
      await page.setViewportSize({ ...viewport, height: 514 });
      await page.waitForTimeout(300);
      return { height: await page.evaluate(() => visualViewport.height) };
    });
    await sample("keyboard-close", async () => {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(300);
      return { height: await page.evaluate(() => visualViewport.height) };
    });
  }
  async function visibility(hidden) {
    await page.evaluate((hidden) => {
      Object.defineProperties(document, {
        hidden: { configurable: true, value: hidden },
        visibilityState: {
          configurable: true,
          value: hidden ? "hidden" : "visible",
        },
      });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event(hidden ? "blur" : "focus"));
    }, hidden);
  }
  await sample("background", async () => {
    await visibility(true);
    await page.waitForTimeout(6500);
  });
  await sample("resume", async () => {
    await visibility(false);
    await ready(0);
    await page.waitForTimeout(1500);
  });
  if (group === "warm") {
    await sample("pagination", async () => {
      const more = page.getByRole("button", { name: "Load more threads" });
      const next = page.waitForResponse((r) =>
        new URL(r.url()).pathname.endsWith("/threads/sidebar-page"),
      );
      const [response] = await Promise.all([next, more.tap()]);
      assert(response.ok());
      const { threads } = await response.json();
      assert(threads.length > 0);
      return { pageRows: threads.length };
    });
  }
  page.off("request", count).off("response", response).off("pageerror", error);
  return rows;
}

await withFixture(runtime, async (fixture) => {
  report.runtime = fixture.release;
  for (const [name, type] of Object.entries({ chromium, webkit })) {
    if (engine !== "both" && engine !== name) continue;
    const browser = await type.launch();
    try {
      const result = { name, version: browser.version(), rounds: [] };
      for (let i = 0; i < +repeat; i++) {
        const context = await browser.newContext({
          viewport,
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true,
          serviceWorkers: "block",
        });
        const navigation = { compact: 0, full: 0, pages: 0 };
        context.on("request", (r) => {
          const url = new URL(r.url());
          if (url.pathname.endsWith("/sidebar-bootstrap"))
            navigation[
              url.searchParams.get("view") === "compact" ? "compact" : "full"
            ]++;
          if (url.pathname.endsWith("/threads/sidebar-page"))
            navigation.pages++;
        });
        await context.addInitScript(instrument);
        const samples = [];
        for (const group of ["cold", "warm"]) {
          console.error(name, i + 1, group);
          // Close the previous document before collecting this group's errors.
          // WebKit reports aborted in-flight polls during navigation.
          const page = await context.newPage();
          const cdp =
            name === "chromium" ? await context.newCDPSession(page) : null;
          await cdp?.send("Performance.enable");
          samples.push(...(await run(page, fixture, group, cdp)));
          await page.close();
        }
        assert(
          navigation.compact > 0 &&
            navigation.full === 0 &&
            navigation.pages === 1,
          JSON.stringify(navigation),
        );
        result.rounds.push({ navigation, samples });
        await context.close();
      }
      result.unavailable = Object.keys(result.rounds[0].samples[0]).filter(
        (k) =>
          result.rounds
            .flatMap((round) => round.samples)
            .every((s) => s[k] == null),
      );
      report.browsers.push(result);
    } finally {
      await browser.close();
    }
  }
});
console.log(JSON.stringify(report, null, 2));
