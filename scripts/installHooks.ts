// Points this repo's git at the tracked hooks in .githooks (see AGENTS.md,
// "Working here"). Run by `npm install` (prepare) or `npm run hooks:install`.
//
// It never fails an install: no git, no repo (a source download) or a git error
// just prints a line and exits 0.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

try {
  const run = spawnSync("git", ["config", "core.hooksPath", ".githooks"], { cwd: root, encoding: "utf8" });
  if (run.status === 0) console.log("hooks: git will now run the hooks in .githooks");
  else console.log(`hooks: not installed (${run.error?.message || run.stderr.trim() || "git failed"})`);
} catch (error) {
  console.log(`hooks: not installed (${error instanceof Error ? error.message : String(error)})`);
}
