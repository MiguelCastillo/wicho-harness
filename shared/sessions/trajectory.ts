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
// whole run; a total with nothing saved in it is null, never 0.
//
// Times, each kept apart because each means something else:
//   model `timeMs`      that one turn's own time (`turnMs`), never the reply's.
//   model `replyMs`     the whole reply's time (`took.ms`), on its last message
//                       only. It is never a turn's duration: it belongs to the
//                       reply, so it also adds into the step's group
//                       (`replyMs`) and the run's `totals.replyMs`.
//   model `thinkingMs`  the turn's thinking (`stats.ms`), a part of the turn.
//   tool `timeMs`       the call's whole time (`callMs`), approval waits included;
//                       for an older result with no `callMs`, its run time
//                       (`stats.ms`), marked `timeFrom: "run"`.
//   tool `runMs`        the tool's own run (`stats.ms`), restarted at the user's
//                       answer, so a wait for an approval is left out of it.
// Messages saved before `turnMs` or `callMs` existed have no turn or call
// time of their own. Two stand-ins fill `timeMs` for them, each marked by
// `timeFrom` so a view can say so, and each losing to a saved value:
//   - a model message with no `turnMs` whose `replyLog.requestId` has a time
//     in the server log's requests the caller may pass in (`logRequests`, by
//     request id, read by backend/sessions/logTurnTimes.ts) gets that time,
//     the same span `turnMs` measures: `timeFrom: "serverLog"`.
//   - a tool result with no `callMs` but a saved `stats.ms` gets that run
//     time: `timeFrom: "run"`. It leaves out any wait for an approval, so it
//     can be shorter than the call was; it is never made longer or guessed.
// Nothing else fills a time; a turn's `stats.ms` (its thinking) and a reply's
// `took.ms` never stand in for a turn's.
//
// Tokens: a model event's `tokens` are what its request sent fresh, sent
// reused (read from the cache) and wrote, from the same server log line
// (`logRequests`: input, cacheRead, output), for every turn, old or new, since
// a saved message keeps only its output tokens (`outputTokens`). When the log
// has no counts for the request, `written` falls back to the saved
// `outputTokens` (marked `writtenFrom: "saved"`) and fresh and reused stay
// missing; with neither, `tokens` is missing. Reused is never folded into
// fresh: a cached token costs and means something else.
// Each step's group and the run's totals add these up (`TokenSums`): fresh,
// reused, written and their total, each null when nothing went into it, and
// `turnsWithoutCounts`, the turns the log had no counts for, so a view can
// say the sums leave them out. Nothing is estimated.

import type { PlanStep, Session } from "../types/index.ts";

// One request's token counts as its server log line wrote them: sent fresh
// (`input`), sent and read from the cache (`cacheRead`) and written
// (`output`).
export interface RequestTokens {
  input: number;
  cacheRead: number;
  output: number;
}

// What the server log kept about one request (its `upstream.end` line), each
// part only where the line had it: its time and its token counts.
export interface ServerLogRequest {
  ms?: number;
  tokens?: RequestTokens;
}

// One turn's tokens, each only where known: sent fresh and sent reused (from
// the cache) from the server log, written from the log or else from the
// saved message (`writtenFrom: "saved"`).
export interface TurnTokens {
  fresh?: number;
  reused?: number;
  written?: number;
  writtenFrom?: "saved";
}

// Tokens added up over a step's or the run's model turns. Each sum is null
// when no turn had that count, never 0; `total` is fresh + reused + written
// over what is known, null when all three are. `turnsWithoutCounts` counts
// the turns whose request the server log had no counts for: their fresh and
// reused tokens are not in the sums (their written ones are, where saved).
export interface TokenSums {
  fresh: number | null;
  reused: number | null;
  written: number | null;
  total: number | null;
  turnsWithoutCounts: number;
}

function emptyTokenSums(): TokenSums {
  return { fresh: null, reused: null, written: null, total: null, turnsWithoutCounts: 0 };
}

// Adds one model turn into `sums`.
function addTurnTokens(sums: TokenSums, e: ModelEvent): void {
  const t = e.tokens;
  if (t?.fresh === undefined) sums.turnsWithoutCounts++;
  for (const key of ["fresh", "reused", "written"] as const) {
    const n = t?.[key];
    if (typeof n !== "number") continue;
    sums[key] = (sums[key] ?? 0) + n;
    sums.total = (sums.total ?? 0) + n;
  }
}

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
  // How long this one turn took (`turnMs`): from sending its request to its
  // stream ending. On a message saved before it was recorded, the server
  // log's time for its request when the caller passed one in, else missing.
  timeMs?: number;
  // Set when `timeMs` came from the server log, not from the saved message.
  timeFrom?: "serverLog";
  // This turn's tokens: fresh, reused and written from its request's server
  // log counts when the caller passed them in; with no log counts, written
  // from the saved `outputTokens` (`writtenFrom: "saved"`). Missing when
  // neither is known.
  tokens?: TurnTokens;
  // How long the whole reply took, on the reply's last message only
  // (`took.ms`), with the two speeds saved with it. Never this turn's
  // duration: a view draws it on the step or reply, not as a turn.
  replyMs?: number;
  clientTps?: number;
  serverTps?: number;
  // How long this turn's thinking took (`stats.ms`); a part of the turn,
  // never used as its duration and never added into a total.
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
  // The call's whole time, approval waits included, where the result saved
  // it (`callMs`). On a result saved before it was recorded, the tool's own
  // run (`stats.ms`) when saved, marked by `timeFrom`, else missing.
  timeMs?: number;
  // Set when `timeMs` is the run time (`stats.ms`) of a result with no
  // `callMs`: it leaves out a wait for an approval.
  timeFrom?: "run";
  // The tool's own run, where the result saved it (`stats.ms`): restarted
  // at the user's answer, so it leaves out a wait for an approval.
  runMs?: number;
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
  // The step's replies' whole times (`took.ms`) added up; missing when none
  // of them saved one. The step's own `ms` above is what the plan measured.
  replyMs?: number;
  // The step's model turns' tokens added up (see `TokenSums`).
  tokens: TokenSums;
  events: TrajectoryEvent[];
}

// The whole run. Each number adds up only what was saved; null when nothing
// was, so a view can say "not recorded" instead of zero. `replyMs` adds the
// replies' whole times (`took.ms`), `turnMs` the turns' times and `toolMs`
// the calls' times (each event's `timeMs`, stand-ins included: an older
// call's run time, an older turn's server-log time); turns and calls are
// parts of replies, so these are never added to each other. `toolRunTimes`
// counts the calls whose time in `toolMs` is a run time (`timeFrom: "run"`),
// so a view can say the sum leaves out their approval waits.
export interface TrajectoryTotals {
  userMessages: number;
  modelTurns: number;
  toolCalls: number;
  failedToolCalls: number;
  markers: number;
  outputTokens: number | null;
  replyMs: number | null;
  turnMs: number | null;
  toolMs: number | null;
  toolRunTimes: number;
  // Every model turn's tokens added up (see `TokenSums`).
  tokens: TokenSums;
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
    tokens: emptyTokenSums(),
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

// `logRequests`: what the server log kept about each request, by request id:
// its time, used for messages saved without a `turnMs`, and its token counts
// (see the header). Optional; the reader stays pure.
export function readTrajectory(session: Session, logRequests?: ReadonlyMap<string, ServerLogRequest>): Trajectory {
  const messages = Array.isArray(session?.messages) ? session.messages : [];

  // The first tool message answering each call, so a call finds its result
  // without a scan per call.
  const results = new Map<string, { index: number; text: string; callMs?: number; runMs?: number }>();
  messages.forEach((m, i) => {
    if (m?.role === "tool" && typeof m.toolCallId === "string" && !results.has(m.toolCallId)) {
      results.set(m.toolCallId, {
        index: i,
        text: typeof m.content === "string" ? m.content : "",
        callMs: m.callMs,
        runMs: m.stats?.ms,
      });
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
      const logged = event.requestId !== undefined ? logRequests?.get(event.requestId) : undefined;
      if (typeof m.turnMs === "number") event.timeMs = m.turnMs;
      else if (typeof logged?.ms === "number") {
        event.timeMs = logged.ms;
        event.timeFrom = "serverLog";
      }
      if (logged?.tokens) {
        event.tokens = { fresh: logged.tokens.input, reused: logged.tokens.cacheRead, written: logged.tokens.output };
      } else if (typeof event.outputTokens === "number") {
        event.tokens = { written: event.outputTokens, writtenFrom: "saved" };
      }
      if (typeof m.took?.ms === "number") event.replyMs = m.took.ms;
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
          if (typeof result.runMs === "number") tool.runMs = result.runMs;
          if (typeof result.callMs === "number") tool.timeMs = result.callMs;
          else if (typeof result.runMs === "number") {
            tool.timeMs = result.runMs;
            tool.timeFrom = "run";
          }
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

  for (const group of groups) {
    group.events = events.filter((e) => e.stepId === group.stepId);
    for (const e of group.events) {
      if (e.kind !== "model") continue;
      if (typeof e.replyMs === "number") group.replyMs = (group.replyMs ?? 0) + e.replyMs;
      addTurnTokens(group.tokens, e);
    }
  }

  const totals: TrajectoryTotals = {
    userMessages: 0,
    modelTurns: 0,
    toolCalls: 0,
    failedToolCalls: 0,
    markers: 0,
    outputTokens: null,
    replyMs: null,
    turnMs: null,
    toolMs: null,
    toolRunTimes: 0,
    tokens: emptyTokenSums(),
  };
  for (const e of events) {
    if (e.kind === "user") totals.userMessages++;
    else if (e.kind === "model") {
      totals.modelTurns++;
      if (typeof e.outputTokens === "number") totals.outputTokens = (totals.outputTokens ?? 0) + e.outputTokens;
      if (typeof e.replyMs === "number") totals.replyMs = (totals.replyMs ?? 0) + e.replyMs;
      if (typeof e.timeMs === "number") totals.turnMs = (totals.turnMs ?? 0) + e.timeMs;
      addTurnTokens(totals.tokens, e);
    } else if (e.kind === "tool") {
      totals.toolCalls++;
      if (e.ok === false) totals.failedToolCalls++;
      if (typeof e.timeMs === "number") totals.toolMs = (totals.toolMs ?? 0) + e.timeMs;
      if (e.timeFrom === "run") totals.toolRunTimes++;
    } else totals.markers++;
  }

  return { events, groups, totals };
}