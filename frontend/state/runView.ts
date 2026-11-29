// What the page knows of a plan's run, and the two small pure helpers that read
// it. The run itself is on the server (backend/sessions/runners.ts); frontend/state/runClient.ts
// keeps these views current from its events. No React in this file.

import type { AutoKind, Session } from "../../shared/types/index";
import type { Answer, Ask } from "../../shared/harness/index";

export type RunnerStatus = "running" | "waiting" | "stopped";

// What a listener sees. A new object after every change.
export interface RunnerView {
  sessionId: string;
  // A plan, or "turn": one chat reply that the server is streaming (a message
  // sent to a session with no plan running). A turn has no steps, no Pause and
  // takes no messages until it is over.
  kind: "plan" | "turn";
  // The run's session as the server has it now, or null for a run the page
  // only knows of from the list (nobody has its session open, or the first
  // snapshot hasn't come yet). Final once the status is "stopped".
  session: Session | null;
  status: RunnerStatus;
  // The pending ask and the way to answer it (a command to the server). The
  // same object while it is the same ask.
  // `always` also approves that kind of thing for the rest of the session.
  ask: { ask: Ask; decide: (answer: Answer) => void; always: (kind: AutoKind) => void } | null;
  error: string | null;
  // A request is in flight (a step's reply or its check).
  streaming: boolean;
  // Stop was pressed and the run is finishing what is in flight (a tool call
  // that is running); Stop everything cuts that short.
  stopping?: boolean;
  // A side question is being answered beside the plan (Stop in the message box
  // ends only it, see stopAside in runClient.ts).
  aside: boolean;
  startedAt: number;
  // Messages the user sent to the run that no step has seen yet, and the step
  // (counting from 1) that will see each. Once a step starts they are in the
  // chat, marked "Seen by step N".
  notes: { id: string; text: string; step: number }[];
  // Set only while another server holds the floor of this session (it is
  // running there): its port. Null when no one does, or this server does.
  heldElsewhere?: { port: number } | null;
  // The server's list of what the chat may offer, from the last event that
  // carried one. Missing: this event had none, so the page keeps the list it has.
  actions?: string[];
}

// A run is in progress from when it starts until it ends: running and waiting
// on an ask both count. The server owns the session for that whole time (it
// refuses to delete it, among other things).
export function isLive(view: RunnerView | undefined | null): boolean {
  return !!view && view.status !== "stopped";
}

// A runner needs the user when it waits on an ask, or stopped with a step
// that asked a question (a waiting step).
export function needsYou(view: RunnerView | undefined | null): boolean {
  if (!view) return false;
  if (view.ask) return true;
  return view.status === "stopped" && !!view.session?.plan?.some((st) => st.status === "waiting");
}
