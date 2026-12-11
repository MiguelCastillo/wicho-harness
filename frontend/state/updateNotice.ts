// The page's view of the server's update state (backend/sessions/buildFreshness.ts).
// The page only draws what the server's event says (AGENTS.md: the server
// decides): the app-wide event stream (GET /api/events) carries an `update`
// event — whether the built client on disk is newer than the running server —
// right after every snapshot and whenever the answer moves. This module keeps
// the last one, so a page that connects after a build was already made is
// told at once. Nothing here works the state out from anything else: no timer,
// no fetch, no local file knowledge. Without an event the state stays null
// and nothing is drawn.

import { openAppEvents } from "./appEvents";

// What the server last said about the built client. Null until an event says
// something (nothing drawn before that).
export interface UpdateNotice {
  // True when a build newer than the running server exists, so the server
  // needs a restart to pick up the frontend changes.
  updateAvailable: boolean;
  // When the newest build file was written (the server's own number).
  builtAt: number;
}

let last: UpdateNotice | null = null;
const listeners = new Set<(notice: UpdateNotice | null) => void>();
let opened: { source: EventSource; release: () => void } | null = null;

function set(notice: UpdateNotice | null) {
  last = notice;
  for (const fn of [...listeners]) fn(notice);
}

// What the server last said; null until then.
export const getUpdateNotice = (): UpdateNotice | null => last;

// Calls fn with the last told state after every `update` event (including the
// one that opens the stream, right after its snapshot). Returns the way to
// stop listening. The stream opens for the first listener and stays open.
export function subscribeUpdate(fn: (notice: UpdateNotice | null) => void): () => void {
  listeners.add(fn);
  if (!opened) {
    const events = openAppEvents();
    if (!events) return () => listeners.delete(fn);
    opened = events;
    events.source.addEventListener("update", (e) => {
      let data: any;
      try {
        data = JSON.parse((e as MessageEvent).data);
      } catch {
        return;
      }
      // Only what the server says: a missing answer is "no update", never a guess.
      set({ updateAvailable: data.updateAvailable === true, builtAt: data.builtAt ?? 0 });
    });
  }
  fn(last); // what this page was last told, at once
  return () => {
    listeners.delete(fn);
    if (!listeners.size && opened) {
      opened.release();
      opened = null;
    }
  };
}

// For tests: forgets the last told state and the stream.
export function resetUpdateNotice() {
  opened?.release();
  opened = null;
  last = null;
  listeners.clear();
}