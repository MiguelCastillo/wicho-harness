// The version of the server PROCESS itself: `<YYYYMMDD>-<8-char-git-hash>`,
// the same label a build stamps (shared/lib/buildVersion.ts), computed the
// same way (buildStamp below) — once, when the process starts, so the label
// names the code this process loaded and never changes while it runs.
//
// It is the `serverVersion` the update check answers (api/updateRoutes.ts)
// beside the build folder's own `version`: the folder's label says what is
// ON DISK, this one says what is RUNNING. Like every version label, it is
// only a label — staleness stays decided by the bundle file-name set
// (sessions/buildFreshness.ts), and an unknown version here is unknown
// (null), never a fallback to any other source.
//
// Nothing is computed until a serving server starts one (plugin.ts
// whenServing, which all three servers pass through): a process that never
// serves answers null, and no git is started for it.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildStamp } from "./buildStamp.ts";

// The folder of the checkout this server's code was loaded from.
export const CHECKOUT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

let appVersionRead: string | null | undefined;

// The `version` in the checkout's package.json, read once; null when it can't
// be read or has none.
export function appVersion(): string | null {
  if (appVersionRead === undefined) {
    try {
      const version = JSON.parse(readFileSync(path.join(CHECKOUT_DIR, "package.json"), "utf8"))?.version;
      appVersionRead = typeof version === "string" && version ? version : null;
    } catch {
      appVersionRead = null;
    }
  }
  return appVersionRead;
}

// The git commit (short hash) in the running server's version label, or null
// when the label is unknown.
export async function serverCommit(): Promise<string | null> {
  const label = await serverVersion();
  return label ? label.slice(label.indexOf("-") + 1) : null;
}

// The started computation, or null when nothing started one. Started once:
// a second call keeps the first promise, so the label is the one made at
// this process's start, however many servers come and go.
let computed: Promise<string | null> | null = null;

// Starts the computation if it has not started yet, and hands back the
// promise. `compute` stands in for the default (buildStamp: this repo's HEAD
// plus today) so tests can pin the value without starting a program. The
// promise never rejects: a failed read answers null.
export function startServerVersion(compute: () => Promise<string | null> = () => buildStamp()): Promise<string | null> {
  computed ??= Promise.resolve().then(compute).catch(() => null);
  return computed;
}

// The running server's version, or null when nothing has computed one (a
// process that never started serving, or a build with no version to give).
export function serverVersion(): Promise<string | null> {
  return computed ?? Promise.resolve(null);
}

// For tests: forgets the computed promise, so the next start computes again.
export function resetServerVersion(): void {
  computed = null;
}