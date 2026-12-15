import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "safari-"));
const write = (file, source) => writeFileSync(join(root, file), source);
const run = () =>
  spawnSync(process.execPath, [import.meta.dirname + "/lint.mjs"], {
    cwd: root,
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
  const red = run();
  assert.equal(red.status, 1, red.stderr);
  for (const api of [
    "Element.checkVisibility",
    "URL.canParse",
    "Promise.withResolvers",
    "Error.isError",
    "MediaStreamTrackHandle",
  ])
    assert.ok((red.stdout + red.stderr).includes(api), red.stdout + red.stderr);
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
  write("plugins/demo/app.tsx", 'if (!("canParse" in URL)) URL.canParse(raw);');
  assert.equal(run().status, 1);
  write("plugins/demo/app.tsx", "fallback(raw) ?? URL.canParse?.(raw)");
  assert.equal(run().status, 1);
  console.log("Safari 16.4 regressions passed");
} finally {
  rmSync(root, { recursive: true });
}
