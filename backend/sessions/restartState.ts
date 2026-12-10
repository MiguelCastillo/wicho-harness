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
// carries on both of its streams (the state, the number of live runs, and
// nothing about any chat), and right after a stream's snapshot, so a page
// that connects mid-restart is told at once.
//
// What a pending restart does about open LLM requests (draining them
// instead of cutting them off) is the next layer; the state it will live
// beside is what begins here.

import * as hub from "./runHub.ts";

export type RestartState = "idle" | "pending";

let asked = false; // a restart was asked for and this server has not gone down

// The runs this process owns that still have a request in flight. Plain data
// the state is measured from: the page is never asked to work this out.
export function openRequests(): string[] {
  return hub.liveRuns().filter((r) => r.run.streaming === true).map((r) => r.id);
}

export function state(): RestartState {
  return asked ? "pending" : "idle";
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
// may be; nothing here names a session or carries any chat text.
function announce() {
  announced = asked ? "pending" : "idle";
  hub.publish({ type: "restart", id: "", data: { state: announced, open: openRequests().length, live: hub.liveRuns().length } });
}

// A restart was asked for (the loopback restart route, which only the
// computer's own restart manager can call). Said once: a second ask while
// already pending is not announced again.
export function begin() {
  if (asked) return;
  asked = true;
  announce();
}

// The server has gone down (the shutdown path): the last word of the state.
// It dies with the process, so nothing of it is stored; a fresh start begins
// idle, which is what a page connecting to the server that comes back is
// told with the next snapshot.
export function end() {
  if (!asked) return;
  asked = false;
  announce();
}