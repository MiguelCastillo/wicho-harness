// Runs once around the whole test run (vite.config.ts, test.globalSetup).
//
// Before any test starts it notes the state of the real settings, keys and
// secret-key files, then points HOME and USERPROFILE at a fresh temporary
// folder. Every test worker is started after this and inherits that, so
// os.homedir() inside a test is the temporary folder and not the real home.
// When the run ends the temporary folder is deleted and the real files are
// looked at again; if any of them was created, changed or deleted, the run
// fails with a message naming each one.
//
// The real home is remembered in WICHO_TEST_REAL_HOME. If that is already set
// when the run starts, it is used as the "real home" instead, which lets the
// guard itself be tried against a scratch folder without touching the real one.

import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { compareSnapshots, snapshotHome } from "./realHomeGuard.ts";

export const REAL_HOME_ENV = "WICHO_TEST_REAL_HOME";

export default function setup(): () => void {
  // Read the real home before HOME is changed below.
  const realHome = process.env[REAL_HOME_ENV] || os.homedir();
  process.env[REAL_HOME_ENV] = realHome;
  const before = snapshotHome(realHome);

  const tempHome = mkdtempSync(path.join(os.tmpdir(), "wicho-test-home-"));
  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;
  // A run started under the restart manager inherits its restart time; tests expect a fresh server.
  delete process.env.WICHO_RESTART_ASKED_AT;

  return function teardown(): void {
    rmSync(tempHome, { recursive: true, force: true });
    const differences = compareSnapshots(before, snapshotHome(realHome));
    if (differences.length) {
      throw new Error(
        `A test touched the real settings or keys files under ${realHome}. The tests run with a temporary home folder, so this should not happen; find the test that writes there.\n` +
          differences.map((d) => `  - ${d}`).join("\n"),
      );
    }
  };
}
