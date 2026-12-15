import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
if (
  !process.env.CI &&
  existsSync(".git") &&
  git("config", "--get", "core.hooksPath").status === 1
) {
  const hook = git("rev-parse", "--git-path", "hooks/pre-commit").stdout.trim();
  if (hook && !existsSync(hook)) {
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(
      hook,
      "#!/bin/sh\nif test -f scripts/safari/staged.mjs; then exec node scripts/safari/staged.mjs; fi\n",
      { mode: 0o755, flag: "wx" },
    );
  }
}
