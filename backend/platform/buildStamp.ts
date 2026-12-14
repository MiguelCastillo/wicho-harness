// The version label a build stamps into the page bundle: `<YYYYMMDD>-<8-char-git-hash>`
// (shared/lib/buildVersion.ts). It is read once when the build config loads — at
// build time (`vite build`) or when the dev server starts — and vite.config.ts
// injects it into the bundle as one tiny generated module, and writes it into
// the build folder as a small file beside the bundles (VERSION_FILE below), so
// the server can also answer the version the page SHOULD run from the folder
// it serves. The label only says how old a build is: staleness is still
// decided by the bundle's file-name set (backend/sessions/buildFreshness.ts),
// and this never feeds it.
//
// The git read goes through runGit (backend/io/git.ts), the one wrapper tests
// fake, and asks exactly HEAD_HASH_ARGS. No git, no repo, no usable hash:
// null — a label is never invented.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildVersion, HEAD_HASH_ARGS, isBuildVersion } from "../../shared/lib/buildVersion.ts";
import { runGit } from "../io/git.ts";

// The file the build writes into the build folder beside the bundles, naming
// the version that build stamped. The writer is vite.config.ts (a build step,
// not app code); the reader below is what the server uses to learn the
// version of the folder it serves, independently of its own running version.
export const VERSION_FILE = "version.json";

// The exact text the build writes into the version file: one JSON object with
// a single `version` key, the stamp or null. The writer and the reader share
// this, so the file has one shape.
export function versionFileContents(version: string | null): string {
  return `${JSON.stringify({ version })}\n`;
}

// The version stamped into the build folder in `dir`, or null when there is
// none to say: no file, unreadable folder, text that is not JSON, JSON that
// is not an object, or a `version` that is not a well-shaped label. A missing
// or corrupt file is always unknown, never an error, and never a fallback to
// any other version source.
export async function readStampedVersion(dir: string): Promise<string | null> {
  try {
    const data: unknown = JSON.parse(await readFile(path.join(dir, VERSION_FILE), "utf8"));
    const version = typeof data === "object" && data !== null ? (data as { version?: unknown }).version : undefined;
    return typeof version === "string" && isBuildVersion(version) ? version : null;
  } catch {
    return null;
  }
}

// The version of the build in `repoDir` (this repo when not given), or null
// when there is no version to say. `now` is the build's clock for the date
// half; tests pass a fixed day.
export async function buildStamp(repoDir: string = process.cwd(), now: Date = new Date()): Promise<string | null> {
  return buildVersion({
    repoDir,
    now,
    readHeadHash: async (dir) => {
      try {
        return await runGit(dir, [...HEAD_HASH_ARGS], { why: "build.stamp", timeout: 5_000 });
      } catch {
        return null;
      }
    },
  });
}