import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const files = execFileSync(
  "git",
  ["ls-files", "-z", "apps/app/src", "plugins", "packages"],
  { maxBuffer: 16 * 1024 * 1024, encoding: "utf8" },
)
  .split("\0")
  .filter((file) => /\.[cm]?[jt]sx?$|\/(package|tsconfig)\.json$/.test(file));
const root = mkdtempSync(join(tmpdir(), "safari-index-"));
try {
  execFileSync(
    "git",
    ["checkout-index", "--prefix=" + root + "/", "-z", "--stdin"],
    { input: files.join("\0") + "\0" },
  );
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "lint.mjs")],
    { cwd: root, stdio: "inherit" },
  );
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(root, { recursive: true });
}
