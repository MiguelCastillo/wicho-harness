// Quick test run after an edit: the unit tests whose files changed since they
// last ran, then the guard tests that read the repo as text (scripts/guardTests.ts).
//
//   npm run test:affected
//
// The first run (or one after `vitest run --clearCache`) runs every unit test and
// records what each loaded; later runs pick only what an edit touched. It is not
// the full check: run `npx vitest run` once before finishing or merging, since
// records can't see a file no test loaded or a file time set in the past.
import { spawnSync } from "node:child_process";
import { guardTests } from "./guardTests.ts";

const vitest = (args: string[]) =>
  spawnSync("node_modules/.bin/vitest", ["run", ...args], { stdio: "inherit" }).status ?? 1;

console.log("test:affected: tests changed since their last run");
const affected = vitest(["--since-last-run"]);
console.log(`test:affected: the ${guardTests.length} guard tests that read files as text`);
const guards = vitest(guardTests);
process.exit(affected || guards);
