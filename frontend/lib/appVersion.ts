// The version label of the build this page runs: `<YYYYMMDD>-<8-char-git-hash>`,
// or null when no build stamped one (no git, no repo, a test run). The stamp
// arrives as one tiny generated module (vite.config.ts, virtual
// "wicho-build-version"): a build stamps it, the dev server computes the same
// value at startup. The label only says how old a build is; staleness is
// decided by the bundle's file names alone (state/bundleStale.ts), and an
// unknown version is never stale.

import { BUILD_VERSION } from "virtual:wicho-build-version";
import { isBuildVersion } from "../../shared/lib/buildVersion";

// The version of any value, or null when the value is not a version: a
// mis-shaped stamp is unknown, never shown.
export function asAppVersion(value: unknown): string | null {
  return typeof value === "string" && isBuildVersion(value) ? value : null;
}

// The version of the build this page runs, or null when unknown.
export function appVersion(): string | null {
  return asAppVersion(BUILD_VERSION);
}