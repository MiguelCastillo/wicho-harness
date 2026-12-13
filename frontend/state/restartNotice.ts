// The page's view of the server's restart state (backend/sessions/restartState.ts).
// The page only draws what the server's event says (AGENTS.md: the server
// decides): the app-wide event stream (GET /api/events) carries a `restart`
// event — the state, when the restart was asked for, the number of open
// requests and the number of live runs, plus a `kind` of "pending" or "done"
// when there is a restart to talk about — right after every snapshot and on
// every change. This module keeps the last one, so a page that connects
// mid-restart is told at once, and the "done" news is passed on to the
// listeners once — but only to a page that saw the restart go pending: the
// message is for clients connected for the restart. The server sends the
// event and that's the end; a page whose stream merely dropped and
// reconnected to the same server is never told the restart is done.
// The restart state itself is only ever the server's word: no timer, no
// fetch, no comparison of the server's numbers. Without an event the state
// stays null and nothing is drawn.

import { openAppEvents } from "./appEvents";

// What the server last said about its restart state. Null until an event says
// something (nothing drawn before that).
export interface RestartNotice {
  state: "idle" | "pending";
  // When the server asked for the restart, in epoch milliseconds. The page
  // may use it for a difference (an elapsed counter, in the page's clock);
  // it never formats it as a time of day locally. Null when the server says
  // nothing — a missing time is never guessed.
  askedAt: number | null;
  // How many of the server's runs still have a request in flight, and how
  // many runs are live. The server counts them; the page never does.
  open: number;
  live: number;
}

// The last told notice, and whether the page last saw a pending restart: a
// "done" event is only news when this page was told a restart was going.
let last: RestartNotice | null = null;
let wasPending = false;
const listeners = new Set<(notice: RestartNotice | null) => void>();
const doneListeners = new Set<() => void>();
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
      // Only what the server says: a missing count is 0, never a guess. The
      // `kind` is the server's word on the event; the page never works it out.
      const pending = data.state === "pending";
      wasPending = wasPending || pending;
      set({
        state: pending ? "pending" : "idle",
        askedAt: typeof data.askedAt === "number" ? data.askedAt : null,
        open: data.open ?? 0,
        live: data.live ?? 0,
      });
      // "done" is the new server's word that the restart is over, and it is
      // news only for a page that was here for the restart: one that saw it
      // go pending. A page that merely opened against a restart-started
      // server — or whose stream dropped and reconnected to the same server —
      // is not told: the server sends the event and that's the end.
      if (data.kind === "done" && wasPending) {
        wasPending = false;
        for (const fn of [...doneListeners]) fn();
      }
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

// Calls fn once when the server's event says a restart this page saw go
// pending is done (its `kind: "done"`, from the server that came back).
// Nothing is said for an idle event with no kind (a fresh server or a plain
// stop is not a restart finished), nor to a page that merely opened against
// a restarted server or whose stream dropped and reconnected. Returns the
// way to stop listening.
export function subscribeRestartDone(fn: () => void): () => void {
  doneListeners.add(fn);
  return () => doneListeners.delete(fn);
}

// For tests: forgets the last told state and the stream.
export function resetRestartNotice() {
  opened?.release();
  opened = null;
  last = null;
  wasPending = false;
  listeners.clear();
  doneListeners.clear();
}