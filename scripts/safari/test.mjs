import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  readFileSync,
  copyFileSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = mkdtempSync(join(tmpdir(), "safari-"));
const write = (file, source) => writeFileSync(join(root, file), source);
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);
const run = (script = "lint.mjs") =>
  spawnSync(process.execPath, [resolve(import.meta.dirname, script)], {
    cwd: root,
    env,
    encoding: "utf8",
  });
try {
  mkdirSync(join(root, "plugins/demo"), { recursive: true });
  write(
    "plugins/demo/package.json",
    JSON.stringify({ bb: { app: "./app.tsx", server: "./server.ts" } }),
  );
  write(
    "plugins/demo/app.tsx",
    'import type { Server } from "./server"; import "./sidebarThreadShortcuts"; import "@/BrowserTabDeck";',
  );
  const bad =
    'URL.canParse(raw); el.checkVisibility(); process.getBuiltinModule("fs");';
  write("plugins/demo/server.ts", bad);
  write("plugins/demo/app.test.ts", bad);
  write(
    "plugins/demo/sidebarThreadShortcuts.ts",
    "row.checkVisibility({visibilityProperty:true})",
  );
  write("plugins/demo/BrowserTabDeck.tsx", "URL.canParse(raw)");
  write(
    "plugins/demo/tsconfig.json",
    JSON.stringify({ compilerOptions: { paths: { "@/*": ["./*"] } } }),
  );
  mkdirSync(join(root, "apps/app/src"), { recursive: true });
  mkdirSync(join(root, "packages/demo/src"), { recursive: true });
  write("apps/app/src/app.ts", 'import "@bb/demo"');
  write("apps/app/src/app.test.ts", bad);
  write(
    "packages/demo/package.json",
    JSON.stringify({
      name: "@bb/demo",
      exports: {
        ".": { source: "./src/node.ts", browser: "./dist/browser.js" },
        "./browser": { source: "./src/browser.ts" },
      },
    }),
  );
  write("packages/demo/src/node.ts", bad);
  write(
    "packages/demo/src/browser.ts",
    "Promise.withResolvers();Error.isError(value);new MediaStreamTrackHandle()",
  );
  execFileSync("git", ["init", "-q"], { cwd: root, env });
  execFileSync("git", ["add", "-f", "."], { cwd: root, env });
  const red = run();
  assert.equal(red.status, 1, red.stderr);
  for (const api of [
    "Element.checkVisibility",
    "URL.canParse",
    "Promise.withResolvers",
    "Error.isError",
    "MediaStreamTrackHandle",
  ])
    assert.ok(
      (red.stdout + red.stderr).includes(api + " is unavailable"),
      red.stdout + red.stderr,
    );
  write(
    "plugins/demo/sidebarThreadShortcuts.ts",
    'typeof row.checkVisibility === "function" ? row.checkVisibility() : row.getClientRects().length',
  );
  write(
    "plugins/demo/BrowserTabDeck.tsx",
    '"canParse" in URL ? URL.canParse(raw) : fallback(raw)',
  );
  write(
    "plugins/demo/app.tsx",
    readFileSync(join(root, "plugins/demo/app.tsx"), "utf8") +
      'function test(){if(typeof Highlight==="undefined")return;new Highlight()}',
  );
  write(
    "packages/demo/src/browser.ts",
    "Promise.resolve(); URL.canParse?.(raw) ?? fallback(raw)",
  );
  const green = run();
  assert.equal(green.status, 0, green.stdout + green.stderr);
  const staged = run("staged.mjs");
  assert.equal(staged.status, 1, staged.stdout + staged.stderr);
  assert.match(staged.stdout + staged.stderr, /URL\.canParse is unavailable/);
  write("plugins/demo/app.tsx", 'if (!("canParse" in URL)) URL.canParse(raw);');
  assert.equal(run().status, 1);
  write("plugins/demo/app.tsx", "fallback(raw) ?? URL.canParse?.(raw)");
  assert.equal(run().status, 1);
  const fixture = join(root, "scripts/safari");
  mkdirSync(fixture, { recursive: true });
  symlinkSync(
    join(import.meta.dirname, "../../node_modules"),
    join(root, "node_modules"),
    "junction",
  );
  for (const file of ["rule.mjs", "oxlint.json", "lint.mjs"]) {
    copyFileSync(join(import.meta.dirname, file), join(fixture, file));
  }
  const file = "plugins/demo/app.tsx";
  write(
    "scripts/safari/baseline.json",
    JSON.stringify([
      {
        file,
        call: "AbortSignal.any(signals)",
        reason: "fixture",
        sha256: "0".repeat(64),
      },
    ]),
  );
  const scan = () => run(join(fixture, "lint.mjs"));
  write(file, "AbortSignal.any(signals)");
  const changed = scan();
  assert.equal(changed.status, 1, changed.stderr);
  assert.match(
    changed.stdout + changed.stderr,
    /AbortSignal.any is unavailable/,
  );
  write(file, "fallback(signals)");
  const fixed = scan();
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.match(fixed.stderr, /Inactive Safari waiver: plugins\/demo\/app.tsx/);
  console.log("Safari 16.4 regressions passed");
} finally {
  rmSync(root, { recursive: true });
}
