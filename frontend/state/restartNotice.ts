// The page's view of the server's restart state (backend/sessions/restartState.ts).
// The page only draws what the server's event says (AGENTS.md: the server
// decides): the app-wide event stream (GET /api/events) carries a `restart`
// event — the state, the number of open requests and the number of live runs —
// right after every snapshot and on every change. This module keeps the last
// one, so a page that connects mid-restart is told at once and a page that
// reconnects to the server that comes back is told it is idle again by the new
// server's snapshot. Nothing here works the state out from anything else: no
// timer, no fetch, no local knowledge. Without an event the state stays null
// and nothing is drawn.

import { openAppEvents } from "./appEvents";

// What the server last said about its restart state. Null until an event says
// something (nothing drawn before that).
export interface RestartNotice {
  state: "idle" | "pending";
  // How many of the server's runs still have a request in flight, and how
  // many runs are live. The server counts them; the page never does.
  open: number;
  live: number;
}

let last: RestartNotice | null = null;
const listeners = new Set<(notice: RestartNotice | null) => void>();
let opened: { source: EventSource; release: () => void } | null = null;

function set(notice: RestartNotice | null) {
  last = notice;
  for (const fn of [...listeners]) fn(notice);
}

// What the server last said; null until then.
export const getRestartNotice = (): RestartNotice | null => last;

// Calls fn with the last told state after every `restart` event (including the
// one that opens the stream, right after its snapshot). Returns the way to
// stop listening. The stream opens for the first listener and stays open.
export function subscribeRestart(fn: (notice: RestartNotice | null) => void): () => void {
  listeners.add(fn);
  if (!opened) {
    const events = openAppEvents();
    if (!events) return () => listeners.delete(fn);
    opened = events;
    events.source.addEventListener("restart", (e) => {
      let data: any;
      try {
        data = JSON.parse((e as MessageEvent).data);
      } catch {
        return;
      }
      // Only what the server says: a missing count is 0, never a guess.
      set({ state: data.state === "pending" ? "pending" : "idle", open: data.open ?? 0, live: data.live ?? 0 });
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
export function resetRestartNotice() {
  opened?.release();
  opened = null;
  last = null;
  listeners.clear();
}