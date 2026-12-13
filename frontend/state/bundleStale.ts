// Whether this page runs a bundle older than the one the server has on disk.
// The server names the built page's main script in GET /api/update-check
// (`bundle`, null when it does not serve the built page or there is no
// build); this page compares that name against the script tag it loaded
// itself from. When the two differ, a build landed after this page loaded and
// the page is stale: the notice it draws says a new version exists and a
// reload is needed. The server owns the truth (AGENTS.md: the server
// decides): the comparison is only between the server's answer and the
// page's own loaded identity — never a guess from file times or anything
// else. Unknown on either side (a dev server, no build, a server that
// cannot be reached) means never stale, and an answer's fields this module
// does not know are ignored.
//
// One fetch on first use, and one more each time the server says a build
// landed: the app-wide event stream (GET /api/events, see state/appEvents.ts)
// carries an `update` event whenever the build's file-name set changes
// (published by backend/sessions/buildFreshness.ts). The event is only the
// news "look again" — the answer is always a fresh GET /api/update-check,
// never the event's own fields, and any other event on the stream is left
// alone. No timer: between news there is nothing to ask about.

import { openAppEvents } from "./appEvents";

// Whether this page is stale, as of the last check. False until a check says
// otherwise: unknown is never stale.
let stale = false;
const listeners = new Set<(stale: boolean) => void>();
// Whether a check has answered, and the check in flight (so a page that
// subscribes while the first check runs does not fetch twice).
let checked = false;
let checking: Promise<void> | null = null;
// The page's share of the app-wide stream, opened with the first listener and
// let go of with the last (the stream itself is shared, see state/appEvents.ts).
let opened: { source: EventSource; release: () => void } | null = null;

// The identity of the bundle this page loaded: the file's own name from the
// src of the page's first script tag (e.g. "index-abc123.js"), reduced the
// same way the server reduces the built index.html's first script. Null when
// the page names no script, or the name is empty — unknown, never stale.
function loadedBundle(): string | null {
  const src = document.querySelector("script[src]")?.getAttribute("src");
  if (!src) return null;
  const path = src.split(/[?#]/, 1)[0];
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name || null;
}

// Asks the server once and sets `stale`. A check never throws onto the page:
// a failed or refused answer, a missing build, and a field this module does
// not know all leave the page not stale.
async function check() {
  const mine = loadedBundle();
  try {
    const res = await fetch("/api/update-check");
    if (!res.ok) return;
    const data: any = await res.json();
    // Only the server's `bundle`, and only as a non-empty string: everything
    // else in the answer is another module's business.
    const theirs = typeof data?.bundle === "string" && data.bundle ? data.bundle : null;
    // Stale only when both identities are known strings and differ.
    stale = mine !== null && theirs !== null && mine !== theirs;
  } catch {
    // The server could not be reached: unknown, never stale.
  } finally {
    checked = true;
    checking = null;
  }
}

// Tells the listeners where this page stands after a check answered.
function notify() {
  for (const listener of [...listeners]) listener(stale);
}

// A check that always asks again, for when the server announces a build
// landed: each announcement queues one more ask, in order, and the listeners
// are told after it. A failed fetch leaves `stale` as it was (see check), and
// the queue is not `checking` (that one guards the first check alone): two
// announcements in quick succession simply mean two asks, each seeing the
// folder as it is when its own fetch lands.
let rechecking: Promise<void> = Promise.resolve();
function recheck() {
  rechecking = rechecking.then(() => check()).then(notify);
}

// Opens the page's share of the app-wide stream, once, and listens for the
// server's `update` event — the server saying the build's file-name set
// changed (see backend/sessions/buildFreshness.ts). The event's own fields
// are not read: the news only says "look again", and the answer is always a
// fresh GET /api/update-check. Every other event on the stream is left alone.
function ensureStream() {
  if (opened) return;
  const events = openAppEvents();
  if (!events) return; // no EventSource (a test, an old browser): no news
  opened = events;
  events.source.addEventListener("update", recheck);
}

// Calls fn with whether this page is stale, right away once the (single)
// check has answered; later listeners get the answer at once, and after
// every `update` event the server sends (each answered by a fresh check).
// Returns the way to stop listening; the last listener lets the stream go.
export function subscribeBundleStale(fn: (stale: boolean) => void): () => void {
  listeners.add(fn);
  ensureStream();
  if (checked) {
    fn(stale);
  } else if (!checking) {
    checking = check().then(notify);
  }
  return () => {
    listeners.delete(fn);
    if (!listeners.size && opened) {
      opened.release();
      opened = null;
    }
  };
}

// Whether this page is stale as of the last check; false before one answers.
export const getBundleStale = (): boolean => stale;

// For tests: forgets the answer, the check in flight, the stream and the
// listeners.
export function resetBundleStale() {
  stale = false;
  checked = false;
  checking = null;
  opened?.release();
  opened = null;
  listeners.clear();
}