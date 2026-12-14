// Which built client is on disk, and telling the pages when it changes.
//
// The version identity is the SET OF FILE NAMES under the build folder,
// including its assets subfolder: the build names every file by a content
// hash, so any change to what the frontend can load — a rewritten file, an
// added or dropped chunk, a lazily fetched one — changes the set, and a set
// that changed is a new version. The server decides (AGENTS.md: the server
// decides, the page only draws what it says): when the set changes, an
// `update` event goes out once on the app-wide stream (see api/events.ts),
// carrying the new main script name and the build's version label so a page
// can compare the name against the bundle it loaded; open pages re-check
// (GET /api/update-check, see api/updateRoutes.ts) and show their banner.
//
// The watch is portable to Windows, macOS and Linux alike:
//  - plain, non-recursive fs.watch on the build folder and on the assets
//    subfolder — never the recursive option (unsupported on Linux);
//  - watch events carry no meaning, they only say "look again": the look is
//    a full folder re-read, so the bursts and odd renames Windows fires are
//    absorbed by the debounce (DEBOUNCE_MS of quiet) and one comparison;
//  - modification times are never compared (coarse granularity on some
//    Windows file systems) — only the file-name set.
// The 30 s poll (CHECK_MS) stays as a safety net for environments where the
// OS watch silently fails (a network drive, a folder replaced under the
// watcher), and the answer is also re-checked on demand.
//
// Reads only: the check never writes anything (not the build folder, not any
// state file). No build or unreadable folder means no announce — never an
// error on the page.
//
// Which folder is watched is decided once, by the server that serves (see
// api/main.ts and api/plugin.ts); until it says, nothing is watched and the
// answer is "no update".

import { watch, type FSWatcher } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { readStampedVersion } from "../platform/buildStamp.ts";
import * as hub from "./runHub.ts";

// How often the server re-checks on its own, so a build that lands while no
// watch event comes (an OS watch that silently failed, a network drive) is
// still found. Slow by design: the check is a folder read, and the notice is
// not urgent (the user reloads whenever they like).
export const CHECK_MS = 30_000;

// How long the folder must be quiet before a watch event is acted on: after
// the last event, wait this long, then re-read the folder once and compare
// the name set. A burst (Windows fires many events for one build) becomes
// one look, and one comparison.
export const DEBOUNCE_MS = 1_000;

// The answer as the page hears it: which build is on disk, named by the
// built page's main script, and the version label that build stamped into
// the folder.
export interface UpdateStatus {
  // The filename of the built page's main script (e.g. "index-abc123.js"),
  // read from the built index.html on disk: the page reads its own identity
  // from the src of its script tag, and this is the identity of the page as
  // built. Null when this server does not serve the built client (the dev and
  // preview servers serve source) or when there is no build to read.
  bundle: string | null;
  // The version label the build stamped into the folder (version.json, see
  // platform/buildStamp.ts): `<YYYYMMDD>-<8-char-git-hash>`, a label of how
  // old the build is — never what decides staleness (the file-name set
  // decides that, above). Null for the same servers and reasons as `bundle`,
  // and also when the folder holds no stamp: unknown, never invented.
  version: string | null;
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

// The version identity of the build: every file name under `dir`, sorted —
// the folder's own entries plus the names inside its assets subfolder (the
// built page is flat with an assets folder, so one level is the whole
// build). Content-hashed names mean any change to what the frontend can
// load changes this list. Null when the folder cannot be read or holds no
// files: no build is no version, and no version is never announced.
export async function buildFileSet(dir: string): Promise<string[] | null> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return null;
  }
  const names: string[] = [];
  for (const name of entries) {
    names.push(name);
    if (name === "assets") {
      try {
        for (const inName of await readdir(path.join(dir, "assets"))) names.push(`assets/${inName}`);
      } catch {
        // one unreadable folder must not hide the rest
      }
    }
  }
  return names.length ? names.sort() : null;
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

// What the server would answer right now: the bundle on disk, named by the
// built page's main script, and the version label the build stamped into the
// folder. Null when this server serves source or there is no build to read.
export async function statusOf(dir: string): Promise<UpdateStatus> {
  const bundle = servesBuiltPage ? await bundleScriptName(dir) : null;
  // The same gate as the bundle: a server that serves source answers no
  // build, so it answers no label for one either (see setServesBuiltPage).
  const version = servesBuiltPage ? await readStampedVersion(dir) : null;
  return { bundle, version };
}

// Says a changed build on the app-wide stream, once: the current status,
// with the bundle name the page compares against its own loaded script and
// the version label the arriving build stamped (a label only — the page's
// staleness stays the bundle comparison's, see frontend/state/bundleStale.ts).
function announce(status: UpdateStatus) {
  hub.publish({ type: "update", id: "", data: { bundle: status.bundle, version: status.version } });
}

// The name set the pages were last told about (joined for a cheap compare),
// and whether the first look has happened: the first look only records the
// set, it announces nothing — a set that has not changed is not news.
let lastSet: string | null = null;
let baselined = false;

// Re-reads the folder and, if the name set moved, says so on the hub —
// exactly once per change. A folder that cannot be read (or holds no files)
// is no version: nothing is announced and the last set is kept, so a build
// that lands after the folder was cleaned is still compared against what
// was last told.
export async function recheck(): Promise<UpdateStatus> {
  if (!dist) return { bundle: null, version: null };
  const status = await statusOf(dist);
  const set = await buildFileSet(dist);
  const key = set ? set.join("\n") : null;
  ensureWatchers();
  if (!baselined) {
    baselined = true;
    lastSet = key;
    return status;
  }
  if (key !== null && key !== lastSet) {
    lastSet = key;
    announce(status);
  }
  return status;
}

// The plain, non-recursive watchers, by folder. Events carry no meaning:
// they only schedule a debounced look.
const watched = new Map<string, FSWatcher>();

// After the last event, wait DEBOUNCE_MS of quiet, then look once: a burst
// (Windows fires many events for one build) becomes one folder read and one
// comparison. The timer never keeps the process alive.
let debounce: ReturnType<typeof setTimeout> | undefined;
function scheduleCheck() {
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    debounce = undefined;
    void recheck().catch(() => {});
  }, DEBOUNCE_MS);
  debounce.unref?.();
}

// Watches one folder if it is not watched yet. A folder that is not there
// (no assets subfolder before the first build, a build folder not written
// yet) is simply not watched: every check tries again. A watcher that
// errors (its folder went away) drops out, so the next check re-adds it.
function watchFolder(dir: string) {
  if (watched.has(dir)) return;
  try {
    const w = watch(dir, () => scheduleCheck());
    w.on("error", () => watched.delete(dir));
    // Older Node builds have no unref on the watcher: called when it exists.
    (w as unknown as { unref?: () => void }).unref?.();
    watched.set(dir, w);
  } catch {
    // not there (yet): the next check tries again
  }
}

// Makes sure both folders of the build are watched: the folder itself and
// its assets subfolder. Plain fs.watch, never the recursive option (it is
// unsupported on Linux); the assets subfolder may appear with the first
// build, and the next check picks it up.
function ensureWatchers() {
  if (!dist) return;
  watchFolder(dist);
  watchFolder(path.join(dist, "assets"));
}

// The timer that re-checks and announces changes, started once the server is
// serving (see api/plugin.ts whenServing). It is the safety net for an OS
// watch that silently failed, and it only announces a name set that has
// actually moved: the same set over and over is not said again.
let timer: ReturnType<typeof setInterval> | undefined;

// Starts the watch for `folder`: the plain fs.watch on the folder and its
// assets subfolder, the debounced look they schedule, and the slow
// safety-net poll. Called once per server at startup. The first check goes
// out right away, but it only records the set — a build that was already
// there is not news; a change from here on is announced once. The timers
// and watchers never keep the process alive.
export function startUpdateWatch(folder: string) {
  setDistFolder(folder);
  ensureWatchers();
  void recheck().catch(() => {});
  timer ??= setInterval(() => void recheck().catch(() => {}), CHECK_MS);
  timer.unref?.();
}

// Closes the watchers and the timers (the debounce and the poll). Tests use
// it to leave no handle behind; a server never calls it.
export function stopUpdateWatch(): void {
  if (timer) {
    clearInterval(timer);
    timer = undefined;
  }
  if (debounce) {
    clearTimeout(debounce);
    debounce = undefined;
  }
  for (const w of watched.values()) {
    try {
      w.close();
    } catch {
      // already closed
    }
  }
  watched.clear();
}