// The trajectory reader: one saved chat as an ordered list of events, for the
// trajectory view (a debugging tool, reached like the wire recordings viewer).
// Pure: it reads only what the chat saved, ignores fields it doesn't know, and
// never guesses what wasn't saved — a missing time stays missing, never zero.
//
// Events, in the chat's own order:
//   user    a message the user wrote.
//   model   one assistant message (one round): its text, the thinking length,
//           why the reply ended, tokens and time where saved.
//   tool    one tool call of an assistant message, with its result where saved
//           and `ok` where the result says: a result starting "Error:" failed,
//           the convention shared/harness/progress.ts already reads. A call
//           whose result was never saved has no `ok`.
//   marker  something the app wrote or decided, in place of a user message:
//           stepStart and stepEnd (a plan step's runs and how it ended, with
//           its saved status), checkIn, retry, verification (the fix the
//           verification asked for) and compaction (its request).
//
// When the chat has plans — the current one and the past ones — every step
// gets a group with the step's saved fields and its events (including that
// step's stepStart/stepEnd markers). Events keep their `stepId` either way,
// so a view can group without the reader doing it twice. `totals` covers the
// whole run: durations add up only times saved on the reply's last message
// (`took`), so parts of a reply are never counted twice; a total with nothing
// saved in it is null, never 0.

import type { PlanStep, Session } from "../types/index.ts";

// Where an event sits in the saved chat and what it belongs to.
export interface TrajectoryEventBase {
  // Position in the session's `messages` list.
  index: number;
  // The plan step this event is part of (the message's `planStep`). Missing
  // outside a plan step.
  stepId?: string;
  // A side question's message (the message's `aside`).
  aside?: boolean;
}

export interface UserEvent extends TrajectoryEventBase {
  kind: "user";
  text: string;
  // How many images the message referenced, when it referenced any.
  images?: number;
}

export interface ModelEvent extends TrajectoryEventBase {
  kind: "model";
  text: string;
  // The model that wrote the message, where saved.
  model?: string;
  // Length of the thinking text, where there was any.
  reasoningLength?: number;
  // Why the reply ended, as the wire said it (`replyLog.stopReason`), and the
  // reply's output tokens and request id, each where saved.
  stopReason?: string;
  outputTokens?: number;
  requestId?: string;
  // How long the whole reply took, on its last message (`took.ms`); the two
  // speeds it saved with it. Missing where no time was saved.
  timeMs?: number;
  clientTps?: number;
  serverTps?: number;
  // How long this round's thinking took (`stats.ms`); a part of the reply's
  // time, never added into `totals.timeMs`.
  thinkingMs?: number;
  // Kept marks, each only when saved: the round ended with no text and no
  // call, the app stopped mid-reply, this is the compaction's summary reply,
  // or this is the closing message carrying the plan's notes.
  endedEmpty?: true;
  cutOff?: true;
  compaction?: true;
  planNotes?: true;
  // What verification said about this reply, where it saved a verdict.
  verification?: { verdict: string; rounds: number; ms: number; kind?: string };
}

export interface ToolEvent extends TrajectoryEventBase {
  kind: "tool";
  callId: string;
  name: string;
  // The JSON text the model wrote, as saved.
  arguments: string;
  // The call was approved and about to run, where that was recorded.
  started?: boolean;
  // The result's text and where it sits, when a result was saved.
  result?: string;
  resultIndex?: number;
  // False when the result starts "Error:"; undefined while no result is saved.
  ok?: boolean;
  // How long the tool ran, where the result saved it (`stats.ms`).
  timeMs?: number;
}

export type MarkerKind = "stepStart" | "stepEnd" | "checkIn" | "retry" | "verification" | "compaction";

export interface MarkerEvent extends TrajectoryEventBase {
  kind: "marker";
  marker: MarkerKind;
  // What the app wrote (the check-in, the retry note, the verification fix,
  // the compaction request), for a view that shows or searches it. stepStart
  // and stepEnd carry no text: the group has the step's own.
  text?: string;
  // stepEnd: how the step ended, as the chat saved it.
  status?: PlanStep["status"];
  // verification: what verification decided, with its rounds and time.
  verdict?: string;
  rounds?: number;
  ms?: number;
}

export type TrajectoryEvent = UserEvent | ModelEvent | ToolEvent | MarkerEvent;

// One plan step: the step's saved fields, and the events under it. `plan`
// says which plan the step belongs to: "current", or "past:<n>" for the n-th
// entry of the session's past plans.
export interface TrajectoryGroup {
  plan: string;
  stepId: string;
  text: string;
  summary?: string;
  status: PlanStep["status"];
  outcome?: PlanStep["outcome"];
  note?: string;
  ms?: number;
  stopped?: PlanStep["stopped"];
  stale?: boolean;
  answer?: string;
  asked?: string;
  events: TrajectoryEvent[];
}

// The whole run. `outputTokens` and `timeMs` add up only what was saved;
// null when nothing was, so a view can say "not recorded" instead of zero.
export interface TrajectoryTotals {
  userMessages: number;
  modelTurns: number;
  toolCalls: number;
  failedToolCalls: number;
  markers: number;
  outputTokens: number | null;
  timeMs: number | null;
}

export interface Trajectory {
  // Every event of the chat, in order.
  events: TrajectoryEvent[];
  // One group per plan step, past plans first (they ran first), then the
  // current plan. Empty when the chat has no plans.
  groups: TrajectoryGroup[];
  totals: TrajectoryTotals;
}

// A step's group with the step's saved fields copied over, nothing guessed.
function makeGroup(step: PlanStep, plan: string): TrajectoryGroup {
  const group: TrajectoryGroup = {
    plan,
    stepId: step.id,
    text: typeof step.text === "string" ? step.text : "",
    status: step.status,
    events: [],
  };
  if (typeof step.summary === "string") group.summary = step.summary;
  if (typeof step.note === "string") group.note = step.note;
  if (step.outcome) group.outcome = step.outcome;
  if (typeof step.ms === "number") group.ms = step.ms;
  if (step.stopped) group.stopped = step.stopped;
  if (step.stale) group.stale = true;
  if (typeof step.answer === "string") group.answer = step.answer;
  if (typeof step.asked === "string") group.asked = step.asked;
  return group;
}

// The groups for the session's plans: past plans in order, then the current.
// A step id saved in two plans (a rare pathological chat) lands in its first
// group, the older plan's.
function stepGroups(session: Session): TrajectoryGroup[] {
  const groups: TrajectoryGroup[] = [];
  const past = Array.isArray(session.pastPlans) ? session.pastPlans : [];
  past.forEach((plan, i) => {
    for (const step of Array.isArray(plan?.steps) ? plan.steps : []) {
      if (step && typeof step.id === "string") groups.push(makeGroup(step, `past:${i}`));
    }
  });
  for (const step of Array.isArray(session.plan) ? session.plan : []) {
    if (step && typeof step.id === "string") groups.push(makeGroup(step, "current"));
  }
  return groups;
}

// A status is a step's end when nothing user-facing can change it further:
// done or failed. A running, pending, disputed or waiting step has no end
// marker; its group's status says where it stands.
const ENDED: ReadonlySet<PlanStep["status"]> = new Set(["done", "failed"]);

export function readTrajectory(session: Session): Trajectory {
  const messages = Array.isArray(session?.messages) ? session.messages : [];

  // The first tool message answering each call, so a call finds its result
  // without a scan per call.
  const results = new Map<string, { index: number; text: string; timeMs?: number }>();
  messages.forEach((m, i) => {
    if (m?.role === "tool" && typeof m.toolCallId === "string" && !results.has(m.toolCallId)) {
      results.set(m.toolCallId, { index: i, text: typeof m.content === "string" ? m.content : "", timeMs: m.stats?.ms });
    }
  });

  const groups = stepGroups(session);
  const events: TrajectoryEvent[] = [];
  // Each step's last event so far, to place its stepEnd marker after it.
  const lastOfStep = new Map<string, number>();
  const push = (event: TrajectoryEvent) => {
    events.push(event);
    if (event.stepId) lastOfStep.set(event.stepId, events.length - 1);
  };

  messages.forEach((m, index) => {
    if (!m) return;
    const stepId = typeof m.planStep === "string" ? m.planStep : undefined;
    const aside = m.aside === true ? true : undefined;
    const text = typeof m.content === "string" ? m.content : "";

    if (m.role === "user") {
      // The app's own messages become markers, not user events: their text is
      // a prompt the loop wrote, not something the user typed.
      if (m.opensStep === true) {
        push({ kind: "marker", marker: "stepStart", index, stepId, aside });
      } else if (m.checkIn === true) {
        push({ kind: "marker", marker: "checkIn", index, stepId, aside, text });
      } else if (m.retryNote === true) {
        push({ kind: "marker", marker: "retry", index, stepId, aside, text });
      } else if (m.answerCheck) {
        push({
          kind: "marker", marker: "verification", index, stepId, aside, text,
          verdict: m.answerCheck.verdict, rounds: m.answerCheck.rounds, ms: m.answerCheck.ms,
        });
      } else if (m.compaction === true) {
        push({ kind: "marker", marker: "compaction", index, stepId, aside, text });
      } else {
        const event: UserEvent = { kind: "user", index, stepId, aside, text };
        if (Array.isArray(m.images) && m.images.length > 0) event.images = m.images.length;
        push(event);
      }
      return;
    }

    if (m.role === "assistant") {
      const event: ModelEvent = { kind: "model", index, stepId, aside, text };
      if (typeof m.model === "string") event.model = m.model;
      if (typeof m.reasoning === "string") event.reasoningLength = m.reasoning.length;
      if (typeof m.replyLog?.stopReason === "string") event.stopReason = m.replyLog.stopReason;
      if (typeof m.replyLog?.outputTokens === "number") event.outputTokens = m.replyLog.outputTokens;
      if (typeof m.replyLog?.requestId === "string") event.requestId = m.replyLog.requestId;
      if (typeof m.took?.ms === "number") event.timeMs = m.took.ms;
      if (typeof m.took?.clientTps === "number") event.clientTps = m.took.clientTps;
      if (typeof m.took?.serverTps === "number") event.serverTps = m.took.serverTps;
      if (typeof m.stats?.ms === "number") event.thinkingMs = m.stats.ms;
      if (m.endedEmpty === true) event.endedEmpty = true;
      if (m.cutOff === true) event.cutOff = true;
      if (m.compaction === true) event.compaction = true;
      if (m.planNotes === true) event.planNotes = true;
      if (m.answerCheck) {
        event.verification = {
          verdict: m.answerCheck.verdict,
          rounds: m.answerCheck.rounds,
          ms: m.answerCheck.ms,
          ...(typeof m.answerCheck.kind === "string" ? { kind: m.answerCheck.kind } : {}),
        };
      }
      push(event);
      for (const call of Array.isArray(m.toolCalls) ? m.toolCalls : []) {
        if (!call) continue;
        const tool: ToolEvent = {
          kind: "tool",
          index,
          stepId,
          aside,
          callId: typeof call.id === "string" ? call.id : "",
          name: typeof call.name === "string" ? call.name : "",
          arguments: typeof call.arguments === "string" ? call.arguments : "",
        };
        if (call.started === true) tool.started = true;
        const result = results.get(tool.callId);
        if (result) {
          tool.result = result.text;
          tool.resultIndex = result.index;
          tool.ok = !result.text.startsWith("Error:");
          if (typeof result.timeMs === "number") tool.timeMs = result.timeMs;
        }
        push(tool);
      }
      return;
    }

    // Tool messages are attached to their call above; a system message or
    // anything else the chat may hold is not an event of its own.
  });

  // stepEnd markers, after each ended step's last event. Inserted from the
  // back so earlier positions stay valid.
  const ends: { at: number; event: MarkerEvent }[] = [];
  for (const group of groups) {
    if (!ENDED.has(group.status)) continue;
    const at = lastOfStep.get(group.stepId);
    if (at === undefined) continue;
    ends.push({
      at,
      event: { kind: "marker", marker: "stepEnd", index: events[at].index, stepId: group.stepId, status: group.status },
    });
  }
  ends.sort((a, b) => b.at - a.at);
  for (const { at, event } of ends) events.splice(at + 1, 0, event);

  for (const group of groups) group.events = events.filter((e) => e.stepId === group.stepId);

  const totals: TrajectoryTotals = {
    userMessages: 0,
    modelTurns: 0,
    toolCalls: 0,
    failedToolCalls: 0,
    markers: 0,
    outputTokens: null,
    timeMs: null,
  };
  for (const e of events) {
    if (e.kind === "user") totals.userMessages++;
    else if (e.kind === "model") {
      totals.modelTurns++;
      if (typeof e.outputTokens === "number") totals.outputTokens = (totals.outputTokens ?? 0) + e.outputTokens;
      if (typeof e.timeMs === "number") totals.timeMs = (totals.timeMs ?? 0) + e.timeMs;
    } else if (e.kind === "tool") {
      totals.toolCalls++;
      if (e.ok === false) totals.failedToolCalls++;
    } else totals.markers++;
  }

  return { events, groups, totals };
}