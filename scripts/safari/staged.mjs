import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const stagedPaths = execFileSync(
  "git",
  ["diff", "--cached", "--name-only", "-z"],
  { maxBuffer: 16 * 1024 * 1024, encoding: "utf8" },
)
  .split("\0")
  .filter(Boolean);

const needsRunnerTest = stagedPaths.some(
  (file) => file === ".bb/plugins.json" || file.startsWith("scripts/"),
);
if (needsRunnerTest && existsSync("package.json")) {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  if (pkg.scripts?.["test:runner"]) {
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
    );
    const runner = spawnSync("npm", ["run", "test:runner"], {
      stdio: "inherit",
      env: cleanEnv,
    });
    if ((runner.status ?? 1) !== 0) {
      process.exit(runner.status ?? 1);
    }
  }
}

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
