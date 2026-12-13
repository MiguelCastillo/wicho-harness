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
// One fetch on first use, no timer and no re-ask: what a page that stays
// open for a long time hears without reloading is a later layer's job — the
// server's `update` event on the app-wide stream (GET /api/events, published
// by backend/sessions/buildFreshness.ts) is the attachment point.

// Whether this page is stale, as of the last check. False until a check says
// otherwise: unknown is never stale.
let stale = false;
const listeners = new Set<(stale: boolean) => void>();
// Whether a check has answered, and the check in flight (so a page that
// subscribes while the first check runs does not fetch twice).
let checked = false;
let checking: Promise<void> | null = null;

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

// Calls fn with whether this page is stale, right away once the (single)
// check has answered; later listeners get the answer at once. Returns the
// way to stop listening.
export function subscribeBundleStale(fn: (stale: boolean) => void): () => void {
  listeners.add(fn);
  if (checked) {
    fn(stale);
  } else if (!checking) {
    checking = check().then(() => {
      for (const listener of [...listeners]) listener(stale);
    });
  }
  return () => listeners.delete(fn);
}

// Whether this page is stale as of the last check; false before one answers.
export const getBundleStale = (): boolean => stale;

// For tests: forgets the answer, the check in flight and the listeners.
export function resetBundleStale() {
  stale = false;
  checked = false;
  checking = null;
  listeners.clear();
}