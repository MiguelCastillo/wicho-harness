// !! PRINCIPLE (see AGENTS.md, "THE SERVER DECIDES WHAT A PLAN CARD CAN DO") !!
// The server decides what a plan card, the edit controls, the approval prompt
// (Approve, Deny, Approve all) and the send box can do; the page only draws what the server lists, and draws nothing until it has
// answered. Do NOT add page-side rules or local patches (such as hiding one
// button for one case). Unknown is never "nobody": a missing or unreadable run
// record, or an owner that can't be told, removes every action, it never adds
// one. A page may take an action away for a reason only it knows (no model
// chosen removes 'send'); it must never add one.
//
// The default is nothing. A new situation can only take actions away until
// someone adds them back here.
//
// Who holds the run: 'none' (no run), 'here' (this server runs it), 'elsewhere'
// (another server does) or 'unknown' (the record can't be read). Elsewhere, the
// only thing offered is Take over: this server must not touch what that one
// writes.

import { canMarkDone, pickUpAt } from "../../shared/harness/index.ts";
import type { ChatMessage, PlanStep } from "../../shared/types/index.ts";
import { holderOf, ownerOf, serverId, type RunRecord } from "./runRecord.ts";

export type Action =
  | "run" // start the plan that hasn't started
  | "continue" // go on with a plan that has; for a stopped step, only when it can be picked up where it stopped
  | "pause"
  | "discard"
  | "clone"
  | "edit" // change the plan's steps
  | "markStepDone" // the user overrides the check for the next open step (disputed or failed); only while nothing runs the chat
  | "rerunStep" // the user sends the next open step back to pending (disputed, failed, waiting, or stopped); only while nothing runs the chat
  | "resend" // send the failed message again
  | "send" // type and send a message
  | "approve" // answer an approval prompt: Approve, Deny, and both "Approve all ... in this session"
  | "changeEnvironment" // the user changes the model, connection, folders or approvals (only while nothing runs the chat)
  | "answerProposal" // accept or reject the model's proposed plan change (only while nothing runs the chat)
  | "takeOver";

export type Holder = "unknown" | "none" | "here" | "elsewhere";

// What a plan card needs to know about its steps.
export interface PlanState {
  finished: boolean; // every step is done: nothing in it runs again
  unfinished: boolean; // the next step is pending, failed or waiting: Run or Continue has something to do
  started: boolean; // a step has run, or was stopped with a note: the button says Continue
  running: boolean;
  next: PlanStep["status"] | null; // the status of the first step that isn't done; null when every step is done
  // The next step stopped partway: failed, or back to pending with a note or a
  // recorded stop. A pending step with neither (the plan goes on after a done
  // step) is not stopped.
  stopped: boolean;
  // The stopped step can be picked up where it stopped (pickUpAt): it has a
  // stop kind that can be read and something kept after its latest "Do step N"
  // message. Otherwise Continue would send what Rerun step does.
  pickUp: boolean;
}

// `messages` are the chat's messages, read to tell whether a stopped step can
// be picked up; without them it can't (unknown removes Continue, never adds it).
export function planState(steps: PlanStep[], running: boolean, messages: ChatMessage[] = []): PlanState {
  const next = steps.find((s) => s.status !== "done");
  const stopped = next?.status === "failed" || (next?.status === "pending" && (!!next.note || next.stopped !== undefined));
  return {
    next: next?.status ?? null,
    finished: steps.every((s) => s.status === "done"),
    unfinished: next?.status === "pending" || next?.status === "failed" || next?.status === "waiting",
    started: steps.some((s) => s.status !== "pending" || !!s.note || s.stopped !== undefined),
    running,
    stopped,
    pickUp: stopped && !!next && pickUpAt(messages, next) >= 0,
  };
}

export interface Situation {
  loaded: boolean; // the session has been read
  holder: Holder;
  plan: PlanState | null; // null: the chat has no plan
  canClone: boolean; // a finished plan can be started again from this chat
  // The server has no say on whether a model is chosen; it always lists 'send'
  // where sending is possible and the page may remove it. Tests may pass false.
  hasModel?: boolean;
  // The chat holds a plan change the model proposed and the user hasn't answered.
  proposal?: boolean;
}

export function allowedActions({ loaded, holder, plan, canClone, hasModel = true, proposal = false }: Situation): ReadonlySet<Action> {
  const allowed = new Set<Action>();
  if (!loaded || holder === "unknown") return allowed;
  if (holder === "elsewhere") return allowed.add("takeOver");

  if (hasModel || plan?.running) allowed.add("send");
  allowed.add("resend");
  allowed.add("approve");
  // Only when nobody runs the chat: a run uses the environment it started with.
  if (holder === "none") allowed.add("changeEnvironment");
  // A running plan never changes mid run: the proposal waits until no run (of
  // any kind) holds the chat, then the user decides.
  if (holder === "none" && proposal && !plan?.running) allowed.add("answerProposal");
  if (!plan) return allowed;

  // A stopped step gets Continue only when it would pick up where it stopped;
  // otherwise Continue and Rerun step would do the same, so only Rerun is listed.
  if (plan.unfinished && !plan.running) {
    if (!plan.started) allowed.add("run");
    else if (!plan.stopped || plan.pickUp) allowed.add("continue");
  }
  if (plan.running) allowed.add("pause");
  if (!plan.finished) allowed.add("edit"); // the step rows decide what is editable while it runs
  if (!plan.finished && !plan.running) allowed.add("discard");
  // Only when no run of any kind holds the chat ('edit' also shows during a turn, so it can't stand in).
  // A disputed next step has no Run or Continue: these two are its way out.
  // A stopped step always has Rerun step, the way to start it over.
  if (holder === "none" && !plan.running && !plan.finished && plan.next) {
    if (canMarkDone(plan.next)) allowed.add("markStepDone");
    if (canMarkDone(plan.next) || plan.next === "waiting" || plan.stopped) allowed.add("rerunStep");
  }
  if (plan.finished && canClone) allowed.add("clone");
  return allowed;
}

// Who holds the run, from its record. No record: nobody. A record whose owner
// is dead: nobody (it is settled as interrupted). A record with no readable
// owner at all can't be judged: unknown.
export function holderKind(run: RunRecord | null | undefined, now: number = Date.now(), me: string = serverId): Holder {
  if (run === null || run === undefined) return "none";
  if (typeof run !== "object" || !ownerOf(run)) return "unknown";
  const holder = holderOf(run, now, me);
  if (!holder) return "none";
  return holder.mine ? "here" : "elsewhere";
}

// The actions to list for a saved session and its run record (null if no run).
// The list is sorted so equal situations give equal lists. `now` and `me` are
// passed in so tests can stand in for another server or a fake clock.
export function sessionActions(
  session: { plan?: unknown; planProposal?: unknown; messages?: unknown } | null | undefined,
  run: RunRecord | null | undefined,
  now: number = Date.now(),
  me: string = serverId,
): Action[] {
  if (!session || typeof session !== "object") return [];
  const holder = holderKind(run, now, me);
  const steps = Array.isArray(session.plan) ? (session.plan as PlanStep[]).filter((s) => s && typeof s === "object") : null;
  const hasPlan = !!steps && steps.length > 0;
  const running = holder === "here" && !!run && run.kind !== "turn";
  const messages = Array.isArray(session.messages) ? (session.messages as ChatMessage[]).filter((m) => m && typeof m === "object") : [];
  const plan = hasPlan ? planState(steps!, running, messages) : null;
  const canClone = !!plan?.finished && holder === "none";
  const proposal = Array.isArray(session.planProposal) && session.planProposal.length > 0;
  return [...allowedActions({ loaded: true, holder, plan, canClone, proposal })].sort();
}
