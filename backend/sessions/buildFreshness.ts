// Whether the built client on disk is newer than this server process. The
// prod server loads its own code once at start and serves the built page from
// genfiles/dist on every request: a `npm run build:frontend` while the server
// runs writes new files into that folder, but the running page is the one the
// server started with. The server decides this (AGENTS.md: the server decides,
// the page only draws what it says): a build file newer than the process's
// start time means the server needs a restart to pick up the frontend
// changes. The page is never the one that works this out — it is told by the
// `update` event on the app-wide stream (see api/events.ts) and by
// GET /api/update-check (see api/updateRoutes.ts).
//
// Reads only: the check never writes anything (not the build folder, not any
// state file). The answer is re-checked on demand and by a slow timer, so a
// build made minutes after the last check is found without a page reload.
//
// Which folder is watched is decided once, by the server that serves (see
// api/main.ts and api/plugin.ts); until it says, nothing is watched and the
// answer is "no update".

import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import * as hub from "./runHub.ts";

// How often the server re-checks on its own, so a build that lands while no
// page asks is still announced. Slow by design: the check is a folder walk,
// and the notice is not urgent (the user acts on it through the restart
// manager whenever they like).
export const CHECK_MS = 30_000;

// The answer as the page hears it: whether the server needs a restart to pick
// up frontend changes, and when the newest build file was written (0 when
// nothing is newer than the start, or the folder cannot be read).
export interface UpdateStatus {
  updateAvailable: boolean;
  builtAt: number;
  // The filename of the built page's main script (e.g. "index-abc123.js"),
  // read from the built index.html on disk: the page reads its own identity
  // from the src of its script tag, and this is the identity of the page as
  // built. Null when this server does not serve the built client (the dev and
  // preview servers serve source) or when there is no build to read.
  bundle: string | null;
}

// Whether this server serves the built client from disk on every request (the
// prod server does; the dev and preview servers serve from source and only
// watch the folder for changes). Only when it does, the answer names the
// bundle on disk: a dev server whose folder happens to hold an old build must
// still answer bundle null, or a dev page would compare itself against a
// build it never loads.
let servesBuiltPage = false;
export function setServesBuiltPage(yes: boolean): void {
  servesBuiltPage = yes;
}

// Where the built client lives for this server. Set once at startup by the
// server that serves (main.ts passes its own dist; the Vite plugin passes
// genfiles/dist, the same folder it serves). Null until then.
let dist: string | null = null;

// The folder the check looks at, or null when the server has not said yet.
export function distFolder(): string | null {
  return dist;
}

// Says where the built client is. Called once by each serving server at
// startup; a second call replaces the first.
export function setDistFolder(folder: string): void {
  dist = folder;
}

// What this process started at. Set by the server at startup (main.ts passes
// its start time); until it is set there is nothing to compare against, and
// the answer is no.
let startedAt = 0;
export function setStartedAt(ms: number): void {
  startedAt = ms;
}

// The newest write time of every file under `dir` (one level of folders is
// walked; the built page is flat with an assets folder, so a recursive walk
// is not needed), or 0 when the folder cannot be read. A read never throws:
// an unreadable folder is "no newer build", never an error on the page.
export async function newestBuildFile(dir: string): Promise<number> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return 0;
  }
  let newest = 0;
  for (const name of entries) {
    const full = path.join(dir, name);
    try {
      const s = await stat(full);
      if (s.isDirectory()) {
        const inner = await readdir(full);
        for (const inName of inner) {
          try {
            const t = (await stat(path.join(full, inName))).mtimeMs;
            if (t > newest) newest = t;
          } catch {
            // one unreadable file must not hide the rest
          }
        }
      } else if (s.mtimeMs > newest) {
        newest = s.mtimeMs;
      }
    } catch {
      // one unreadable file must not hide the rest
    }
  }
  return newest;
}

// The filename of the main script the built index.html loads (the src of its
// first script tag, reduced to the file's own name), or null when there is no
// build to read: a missing or unreadable index.html, or one that names no
// script. A read never throws: "no bundle", never an error on the page.
export async function bundleScriptName(dir: string): Promise<string | null> {
  let html: string;
  try {
    html = await readFile(path.join(dir, "index.html"), "utf8");
  } catch {
    return null;
  }
  const match = html.match(/<script\b[^>]*\bsrc\s*=\s*"([^"]+)"/i);
  return match ? path.basename(match[1]) : null;
}

// What the server would answer right now: a newer build exists when some file
// of the built client was written after this process started.
export async function statusOf(dir: string): Promise<UpdateStatus> {
  const builtAt = await newestBuildFile(dir);
  const bundle = servesBuiltPage ? await bundleScriptName(dir) : null;
  return { updateAvailable: startedAt > 0 && builtAt > startedAt, builtAt, bundle };
}

// The timer that re-checks and announces changes, started once the server is
// serving (see api/plugin.ts whenServing). It never announces a state that
// has not moved: the same "update available" over and over is not said again.
let timer: ReturnType<typeof setInterval> | undefined;
let announced: boolean | null = null; // what the pages were last told

function announce(status: UpdateStatus) {
  hub.publish({ type: "update", id: "", data: { updateAvailable: status.updateAvailable, builtAt: status.builtAt } });
}

// Re-checks the folder and, if the answer moved, says so on the hub.
export async function recheck(): Promise<UpdateStatus> {
  if (!dist) return { updateAvailable: false, builtAt: 0, bundle: null };
  const status = await statusOf(dist);
  if (announced !== status.updateAvailable) {
    announced = status.updateAvailable;
    announce(status);
  }
  return status;
}

// Starts the slow re-check for `folder`. Called once per server at startup;
// the folder is also what the streams and the route read (distFolder). The
// first check goes out right away, so a page that opens after a build was
// already made is told at once; the interval only catches what changes while
// the page is open. The timer is unref'd: the check never keeps the process
// alive.
export function startUpdateWatch(folder: string) {
  setDistFolder(folder);
  void recheck();
  timer ??= setInterval(() => void recheck().catch(() => {}), CHECK_MS);
  timer.unref?.();
}