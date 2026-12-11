// The server's restart state: whether a restart has been asked for, and how
// far the server is with it. Decided here and only here — the page is told
// what the state is and never works it out itself (AGENTS.md: the server
// decides). Two states:
//
//   idle     no restart has been asked for;
//   pending  a restart was asked for (the manager, through the loopback
//            restart route) and this server has not gone down yet.
//
// The state belongs to this process and nothing of it is stored: it is not
// written to a run record or a session.json, and a fresh start begins idle.
// A page is told it by a `restart` event on the hub, which the event stream
// carries on both of its streams (the state, when the restart was asked for,
// the number of live runs, and nothing about any chat), and right after a
// stream's snapshot, so a page that connects mid-restart is told at once.
//
// What a pending restart does: new runs are refused (409, reason
// "restarting") and a chat message sent meanwhile waits in its session's
// queue; the drain (the loopback drain route and the shutdown path) waits
// with NO TIMEOUT for every open LLM request of the process to close on its
// own — a wedged request is cleared only by Stop or a take-over, never by a
// timer. Only when no request is open any more does the clean shutdown save
// every run's last state and go down.
//
// The "restart is done" word is the new server's: this process begins idle
// (and says so in its first snapshot's `restart` event), and the event stream
// (events.ts) compares the event's `askedAt` against the process start — an
// event that names an ask from before this process started is the new
// server's word that the restart is done. The page never works that out
// itself; it is told which it is.

import * as hub from "./runHub.ts";

export type RestartState = "idle" | "pending";

let asked = false; // a restart was asked for and this server has not gone down

// Set once the drain has waited until no run is working any more: from then
// on the clean shutdown may go ahead (the drain route is the wait's one
// place, and the shutdown reads this before it saves and exits).
let waited = false;

// The runs this process owns that still have a request in flight. Plain data
// the state is measured from: the page is never asked to work this out.
// A run parked at a question is not counted: it waits on the user, not on the
// model, so a parked question never keeps a drain waiting (Miguel's design).
export function openRequests(): string[] {
  return hub.liveRuns().filter((r) => r.run.streaming === true && !r.run.ask).map((r) => r.id);
}

// The runs the drain must still wait for: every live run that is not parked
// at a question. This is the run itself, not its request flag: the record's
// flag is pushed to the hub a beat behind the harness (one queued file write
// per round), so a run can be flagged quiet while it is between two requests
// — or while its very next request is opening. The flag alone let the drain
// answer in that gap and the server go down with the reply still working (the
// cut of 2026-12-11). A run parked at a question waits on the user, not on a
// model request, so it never keeps the wait going (Miguel's design).
export function workingRuns(): string[] {
  return hub.liveRuns().filter((r) => !r.run.ask).map((r) => r.id);
}

// The drain has waited and no request of this process is open any more.
export function waitedOut(): boolean {
  return waited;
}

// The drain's wait ended (the drain route, once the last request closed):
// the clean shutdown may now save every run's last state and go down.
export function markWaited(): void {
  waited = true;
}

export function state(): RestartState {
  return asked ? "pending" : "idle";
}

// When this process was told a restart was asked for (a Date now, so it is a
// plain number in the event and never a new format). Null when no restart is
// pending. The page reads it only to decide whether a `restart` event it has
// already told means "the restart started" or "the restart is done" (the
// server's own distinction, never the page's); it never works the state out
// from it.
//
// The time can also be set from outside (setAskedAt): the restart manager,
// which outlives both app processes, tells the app that comes back the time
// of the ask that began the restart, so the new server's first event can say
// the restart is done. A plain start names nothing and begins idle.
let askedAt: number | null = null;

export function askedAtTime(): number | null {
  return askedAt;
}

// Sets the ask's time from outside (the manager's tell to the app that comes
// back, see beginAskFrom). Only ever an older time: a restart in progress is
// never rewritten by it.
export function setAskedAt(at: number): void {
  if (asked === false && (askedAt === null || at < askedAt)) askedAt = at;
}

// True once a restart has been asked for: the shutdown path reads this to
// tell a planned restart from a stop, and the drain (a later layer) will too.
export function isAsked(): boolean {
  return asked;
}

// What a page was last told. The hub is the only door the event goes through,
// so the last event is the last told, and a state that does not move is not
// announced again.
let announced: RestartState = "idle";

// Says the state as it is now: what it is and how many runs are live. The
// counts go with every event, so a page never has to guess how long the wait
// may be; nothing here names a session or carries any chat text. `askedAt`
// names when the restart was asked for (null when idle): it is the server's
// own time, and the page uses it only to tell "the restart started" from
// "the restart is done" (see events.ts), never to work the state out.
function announce() {
  announced = asked ? "pending" : "idle";
  hub.publish({ type: "restart", id: "", data: { state: announced, askedAt, open: openRequests().length, live: hub.liveRuns().length } });
}

// A restart was asked for (the loopback restart route, which only the
// computer's own restart manager can call). Said once: a second ask while
// already pending is not announced again. A fresh ask clears the wait flag:
// the drain must wait again for whatever is open now.
export function begin() {
  if (asked) return;
  asked = true;
  waited = false;
  askedAt = Date.now();
  announce();
}

// The server has gone down (the shutdown path): the last word of the state.
// It dies with the process, so nothing of it is stored; a fresh start begins
// idle, which is what a page connecting to the server that comes back is
// told with the next snapshot. The told ask time goes with it: a server that
// goes down without a restart forgets any tell it had.
export function end() {
  waited = false;
  askedAt = null;
  if (!asked) return;
  asked = false;
  announce();
}