// Turn-loop helpers extracted from Chat.tsx.

import type { Host } from "./host.ts";
import type { VerificationResult, Api, ModelOptions, Purpose, Kind, ChatMessage, ReplyLog, ToolCall, Usage, Todo, AccessRequest, Approval, Attachment, AttachmentTarget, Picked, Connector, Model, PlanStep, PlanProposalNote, StepCompactionFailure, ToolCallContext, StepAnswerReply } from "../types/index.ts";
import type { StepReport } from "./planReports.ts";
import { closeOpenToolCalls } from "./closeOpenToolCalls.ts";
import { chatHistory, COMPACT_CUT_AT_LIMIT, COMPACT_REFUSAL, compactReplyLimit, MAX_COMPACT_ROUNDS, MAX_COMPACT_TRIES, nextRequestFull, stepHistory, summaryOf } from "./compact.ts";
import { callKey, CHANGES_DISK, shareTokens, isEmptyReply, windowFullError } from "./helpers.ts";
import { ProgressWatch, resultUnusable } from "./progress.ts";
import { estimateIsFull, itemSizes, nextResultsWindow, oldResults, replyWindow, requestCount, thinkingItemChars, type CutItems, type ReplyWindow } from "./toolResults.ts";
import { applyTodoCall, openTodos } from "./todos.ts";
import { addNote, isNoteTool, noteFromCall, planNotesMessage } from "./replyNotes.ts";
import { NOTE_KEPT_FOR_PLAN_ANSWER } from "./replyNoteKinds.ts";
import { PLANNING_NOTE, planFromCall, PLAN_STEPS_TOOL, readPlanSteps, planOverNote, type PlanStepsAnswer } from "./plan.ts";
import { verificationCorrectionPrompt, chatSoFar } from "./verification.ts";
import { checkInPrompt, CHECKIN_REFUSAL, CHECKIN_RESUME } from "./checkIn.ts";
import { HANDOFF_REFUSAL, handoffContext, handoffFailedContext, isHandoff } from "./handoff.ts";

// After this many identical tool calls (same name + arguments) the repeat guard
// hands the model an error result and the reply goes on. It does not stop the
// reply; ProgressWatch (progress.ts) gives feedback by looking at what the calls did.
export const MAX_REPEATS = 2;

// Whether progress check-ins (checkIn.ts) are asked. On: a check-in only gives
// feedback and never stops a step. Set it false to switch them off; the notes
// on a repeat still go.
export const CHECK_INS = { on: true };

// Once the reply is stopped (out of rounds) the tools stay in the request, but
// every call is refused with the reason. The model gets this many rounds to
// answer; if it still calls tools after that, the reply ends.
export const STOPPED_ROUNDS = 2;

// A hard limit, and with the window-full guard the only thing that ends a
// reply that keeps calling tools: ProgressWatch (progress.ts) only gives
// feedback. Maximum number of tool-call rounds before the loop gives up.
export const MAX_TOOL_ROUNDS = 2000;

// Tool names that mutate disk (helpers.ts); a successful run of one resets the
// repeat counter, because the same read/search may now find different content.
export { CHANGES_DISK };

// What the model is told when the user answers a command's or a file change's
// approval with "Make plan": nothing ran or was written, and the work goes into
// a plan instead. create_plan carries no steps: they are asked for inside it.
export const PLAN_INSTEAD_RESULT =
  "The user doesn't want this run now; they want it as a plan. Call create_plan, include this command in the steps when you are asked for them, then stop.";
export const PLAN_INSTEAD_CHANGE_RESULT =
  "The user doesn't want this done now; they want it as a plan. Call create_plan, include this change in the steps when you are asked for them, then stop.";
export const PLAN_INSTEAD_WORKTREE_RESULT =
  "The user doesn't want this worktree removed now; they want it as a plan. Call create_plan, include removing it in the steps when you are asked for them, then stop.";
export const PLAN_INSTEAD_ACCESS_RESULT =
  "The user doesn't want to give access to this path now; they want it as a plan. Call create_plan, include using that path in the steps when you are asked for them, then stop.";
export const PLAN_INSTEAD_LOCATION_RESULT =
  "The user doesn't want to pick this now; they want it as a plan. Call create_plan, include finding it in the steps when you are asked for them, then stop.";

// What create_plan answers while a plan runs: a plan that is running cannot be
// changed by the model, and a step is not offered the tool. The call changes
// nothing and keeps no proposal; the plan changes only when the user talks to
// the model in the chat.
export const PLAN_RUNNING_REFUSED =
  "a running plan can't be changed, so create_plan did nothing. If you can't do your step as written, say why and stop (or ask the user); the user changes the plan in the chat.";

// ── making a plan: the summary, then the steps, inside one create_plan call ──
//
// create_plan carries no steps. Once the round's calls all have results, the
// app asks for the handoff summary (handoffInReply), then for the steps with
// the chat and that summary in view (planStepsInReply), offering only the
// answer tool (PLAN_STEPS_TOOL), and only then saves the plan (or proposes
// it, for a plan that is underway). The create_plan call's result is then
// replaced by what came of it, so the card and Run appear only once both
// exist. Step models follow a step's text over the plan's context, so the
// steps have to be written after the summary.

// How many requests the steps turn makes at most: a call that is refused (the
// wrong tool, fields to fix) or a reply with no call is asked again.
export const MAX_PLAN_STEPS_ROUNDS = 3;

// What the model is told when a steps turn's round answers without the call.
export const PLAN_STEPS_MISSING =
  `Your reply has no ${PLAN_STEPS_TOOL} call. Call it now, once, on its own with no other tool call beside it, with the plan's goal and steps.`;

// The result a call other than the answer tool gets in the steps turn.
export const planStepsRefusal = (name: string): string =>
  `Error: ${name} isn't available while you write the plan's steps; call ${PLAN_STEPS_TOOL} with the goal and steps.`;

// The result a write_plan_steps call gets outside the steps turn: it is
// offered only there, so a call anywhere else changes nothing.
export const PLAN_STEPS_ELSEWHERE =
  `${PLAN_STEPS_TOOL} is offered only after create_plan asks for the steps, so nothing changed. To make a plan, call create_plan.`;

// create_plan's result when no valid steps came back: nothing was saved.
export const planStepsFailed = (why: string): string =>
  `Error: the plan's steps weren't written (${why}), so no plan was saved. Call create_plan again to try once more, or tell the user what went wrong.`;

// create_plan's result once the plan is saved.
export const planSavedResult = (count: number, note: string): string =>
  `Plan saved: ${count} step${count === 1 ? "" : "s"}.${note ? ` ${note}` : ""} Now tell the user in plain words what the plan changes for them, then stop; they run it.`;

// create_plan's result for a plan that is underway: the user decides.
export const PLAN_PROPOSED_RESULT =
  "Proposed, not made: the user sees your change next to the plan and decides. Tell them what you changed and why.";

// What the model is told when "Make plan" answers a question. Every kind can
// be turned into a plan: nothing ran, and the work goes into one. `ask` is
// what the tool asked for: an approval, a path to allow, or a thing to find.
export function planInsteadResult(ask: object): string {
  if ("needsAccess" in ask) return PLAN_INSTEAD_ACCESS_RESULT;
  if ("needsLocation" in ask) return PLAN_INSTEAD_LOCATION_RESULT;
  const approval = "needsApproval" in ask ? (ask.needsApproval as { type?: string }) : { type: undefined };
  switch (approval.type) {
    case "change":
      return PLAN_INSTEAD_CHANGE_RESULT;
    case "worktree":
      return PLAN_INSTEAD_WORKTREE_RESULT;
    default:
      return PLAN_INSTEAD_RESULT;
  }
}

// ── repeat guard ────────────────────────────────────────────────────────────

// How much of an earlier result the repeat refusal quotes back to the model.
export const REPEAT_QUOTE_CHARS = 300;

// The refusal for a call that already ran too often in this reply. When the
// call's last result is known, a short clip of it is quoted word for word (the
// harness never interprets a tool's output) so the model sees what it already
// has and tries another file, folder or approach.
export function repeatRefusal(times: number, earlier: string | undefined): string {
  const head = `this exact call already ran ${times} times in this reply`;
  if (earlier === undefined) return `${head}; answer with what you have`;
  const text = earlier.trim();
  const clip = text.length > REPEAT_QUOTE_CHARS ? `${text.slice(0, REPEAT_QUOTE_CHARS)}… (cut; ${text.length} characters in all)` : text;
  return `${head}, and it already returned this: ${clip}\nDon't ask again: try a different file, folder or approach, or answer with what you have`;
}

// Tracks how many times each tool call has run in the current reply. Returns
// true when the call should be blocked (repeat guard fired).
export function shouldBlockRepeat(
  ran: Map<string, number>,
  call: ToolCall,
): { blocked: boolean; key: string; times: number } {
  const key = callKey(call);
  // A note is never a repeat: two of them are two notes.
  const times = isNoteTool(call.name) ? 0 : ran.get(key) ?? 0;
  return { blocked: times >= MAX_REPEATS, key, times };
}

// Records that a tool call just ran. Call after every successful execution.
export function recordCall(ran: Map<string, number>, call: ToolCall): void {
  if (isNoteTool(call.name)) return;
  const key = callKey(call);
  const times = ran.get(key) ?? 0;
  ran.set(key, times + 1);
}

// Resets the repeat counter when a disk-changing tool succeeds.
export function resetOnDiskChange(ran: Map<string, number>, call: ToolCall, result: string): void {
  if (CHANGES_DISK.has(call.name) && !result.startsWith("Error:")) {
    ran.clear();
  }
}

// ── turn result ─────────────────────────────────────────────────────────────

// What a single round of the turn loop produces: the assistant's reply,
// any tool calls it made (empty on the last turn), and whether the loop
// should stop after this round.
export interface RoundResult {
  reply: ChatMessage;
  toolCalls: ToolCall[];
  stopReason: string | null;
  // True when the model produced a plan and the loop should end.
  planned: boolean;
  // Updated history including the reply and all tool results.
  history: ChatMessage[];
  // Updated repeat tracker.
  ran: Map<string, number>;
}

// ── runTurn ─────────────────────────────────────────────────────────────────

// Callbacks that the runner provides (shared/harness/runnerReply.ts, on the server) so
// runTurn can update the session and reach external dependencies without
// importing React or Chat.
export interface RunTurnCallbacks {
  // What the harness needs from the app (see host.ts).
  host: Host;
  setMessages: (msgs: ChatMessage[]) => void;
  setError: (err: string | null) => void;
  setFailed: (err: string | null) => void;
  // `round` "compaction": the request was a plan step's own compaction
  // (compact.ts), counted apart from the step's work.
  setUsage: (u: Usage | undefined, round?: "compaction") => void;
  setAbort: (c: AbortController | null, kind?: "check") => void;
  // Aborted by Stop everything (a forced stop): cuts short a tool call that is
  // running, which a plain Stop lets finish.
  killSignal?: AbortSignal;
  // Saves the chat to disk now and resolves once it is written. Only the
  // server's run has one; without it nothing is recorded around a call.
  flush?: () => Promise<void>;
  // Whether this call changes anything outside the chat (see ToolSpec.effect).
  // Without it every call counts as a read.
  callEffect?: (call: ToolCall) => "none" | "change";
  refreshModels: (id: string) => void;
  askUser: (ask: { needsAccess: AccessRequest } | { needsApproval: Approval } | { needsLocation: { description: string; kind: AttachmentTarget["kind"]; canSetWorkingDir?: boolean } }, signal: AbortSignal) => Promise<boolean | "plan" | Picked[]>;
  attach: (a: Attachment) => void;
  // The user chose this folder as the chat's working directory (see Picked).
  setWorkingDir: (path: string) => void;
  // Replaces any earlier proposal, with why and which plan step made it.
  setPlanProposal: (p: any[], note: PlanProposalNote) => void;
  setPastPlans: (fn: (p: any[]) => any[]) => void;
  setPlanAnchor: (a: string | null) => void;
  setPlanContext: (c: string | null) => void;
  setPlanSummary: (s: string | null) => void;
  changePlan: (s: any[]) => void;
  // The session's todos; the ref is the latest, for calls within one reply.
  todosRef: { current: Todo[] };
  changeTodos: (t: Todo[]) => void;
  planRef: { current: any[] | null };
  planRunningRef: { current: boolean };
  planAnchor: string | null;
  planContext: string | null;
  planSummary: string | null;
  // The plan's id, if it has one (it moved into a thread; see Session.planId).
  // A finished plan that a new one replaces is archived with it, and the new
  // plan starts without one.
  planId?: string | null;
  setPlanId?: (id: string | null) => void;
  // Verification (verification.ts), built by the app with the
  // session's stored connection and model and its read-only tools. Asked once
  // a main-chat reply ends, when `verifyAnswers` is on. Without it nothing is
  // checked. `chatSoFar` is a short summary of the chat before the question;
  // `reply` is this reply's messages after the question.
  verifyAnswer?: (question: string, chatSoFar: string, reply: ChatMessage[], signal: AbortSignal) => Promise<VerificationResult>;
}

// Configuration needed for a single reply turn.
export interface RunTurnConfig {
  connectorId: string;
  // The model's context size, passed on to every request (ChatRequest.contextSize);
  // set only where the connection clears old results here.
  contextSize?: number;
  // Real tokens per estimated one from the chat's last real count (Usage.scale),
  // so a first request's estimate of its fixed part is calibrated
  // (ChatRequest.fixedScale). Each real count the turn gets replaces it.
  fixedScale?: number;
  // One report per step of a plan that just finished (stepReports in
  // shared/harness/planReports.ts): each request of this turn sends them in
  // place of the steps' messages. Left out, the history goes as it is.
  stepReports?: StepReport[];
  kind: Kind;
  api?: Api;
  model: string;
  toolsOn: boolean;
  // The model's settings this message carries (Think, effort; see
  // shared/connections). The loop passes them down with each request's purpose
  // and never decides about them itself.
  modelOptions: ModelOptions;
  // What the cut counts (CutItems in toolResults.ts): whether thinking sent
  // back shares the results' budget. Decided once per reply by the runner from
  // the connection's answer (Host.thinkingBack, cutItemsFor), never here; left
  // out, results alone, as before.
  cutItems?: CutItems;
  planning: boolean;
  planStep?: string;
  // A side question asked while a plan runs (backend/sessions/aside.ts): every message
  // the reply makes carries `aside`, so the plan's steps never see it.
  aside?: boolean;
  // Instructions for this message, sent after its text, in place of the
  // planning note.
  note?: string;
  // Marks on the message this turn sends (see ChatMessage): `opensStep` on a
  // plan step's "Do step N" message, `retryNote` on the note that picks a
  // stopped step up (runPlan). Only the saved message carries them.
  opensStep?: boolean;
  retryNote?: boolean;
  // This turn picks up a plan step that stopped because its window was full
  // (runPlan, a windowFull stop). Before the note goes, the step's history is
  // measured against the current window (estimateIsFull, the window-full
  // test with an estimate in place of a real count); when it still doesn't
  // fit, the step is summarized first (compactInReply, with its requests
  // cut), and the note follows the summary. A summary that fails ends the
  // turn with pickUpSummaryFailed's error and sends nothing else.
  pickUpFull?: boolean;
  // When set, only these tools may run; a call to another gets an error
  // result.
  allowedTools?: ReadonlySet<string>;
  // This turn asks for a compaction summary (see shared/harness/compact.ts): the messages
  // it makes carry `compaction`, and no tool may run, though the tools stay in
  // the request so it starts exactly as the last one did.
  compact?: boolean;
  // Smart trimming (the `smartTrimming` preference, Settings → Agent), given
  // to chat replies and plan steps alike. False: every request of the turn
  // cuts nothing (ChatRequest.keepAll). Left out, or true: the requests cut
  // old items by the whole history's weight (requestCount in toolResults.ts).
  // Either way, a chat reply or a plan step whose next request would reach
  // 92% of the window compacts first, between two rounds (compact.ts).
  smartTrimming?: boolean;
  // Check a main-chat reply once it ends (Settings → Chat; the app decides).
  // Only a main-chat reply is checked: never a plan step, a side question or
  // a compaction. Off when left out.
  verifyAnswers?: boolean;
  systemPrompt: string | null;
  toolDefinitions: any[];
  // The steps turn's answer tool (PLAN_STEPS_TOOL), from the server's
  // answerDefinitions.planSteps: offered only in that turn of a create_plan
  // call, never in the reply's own requests. A plan step, a side question and
  // a compaction get none. Missing: a create_plan call saves nothing and says so.
  planStepsDefinitions?: unknown[];
  toolContextUpdate: string;
  seenUpdate: string;
  history: ChatMessage[];
  forgotten: ChatMessage[];
  // The folder relative paths and commands start in; null is none.
  workingDir: string | null;
  // The working directory the session's system prompt names: where the
  // session's own project skills are found (see backend/prompt/skills.ts). It
  // is the folder the prompt was built with, so it stays the same for the
  // whole reply. Missing or null is none, and then only the user's skills are
  // read.
  promptDir?: string | null;
  // The extra files and folders; the working directory is not one of them.
  attached: string[];
  chatId: string;
  controller: AbortController;
  started: number;
  text: string;
  // Image refs on the user message (only meaningful on a chat turn, not a plan step).
  images?: { id: string; mediaType: string }[];
  // Image id → base64 data. Set by the server (makeReply) so every streamChat
  // call in the loop gets the images; left out on the browser. When a tool
  // saves an image mid-turn, its bytes join this map only if the model of this
  // call can read images (see the tool-result push); the ref goes on the tool
  // message either way, for the page to draw.
  imagesBase64?: Record<string, string>;
  // Reads an image file from the session's images folder, so a tool's saved
  // screenshot can join the turn's image map. Injected by the server (see
  // runnerTypes.ts); left out on the browser, and then tool images are skipped.
  readImage?: (sessionId: string, imageId: string) => Promise<Buffer>;
  // The response the user is replying to: saved on the user message as
  // `replyTo` so the chat shows it, but never part of what the model gets.
  replyTo?: string;
}

// The result returned by runTurn, including updated attached paths.
export interface RunTurnResult {
  ok: boolean;
  messages: ChatMessage[];
  attached: string[];
  error?: string;
  // The marks the turn's last request used, when they were worked out from a
  // real count (nextResultsWindow). Nothing is saved from them: each request
  // decides its cut from its own history.
  resultsWindow?: ReplyWindow;
}

// What the model is told when a round ended with no text and no tool call
// (its reasoning alone, or nothing at all): the request is sent again, without
// that round and with this note after it. Reset once the retry brings a tool
// call or text, so only two such endings in a row stop the reply.
export const REASONING_RETRY_NOTE =
  "Your last attempt ended its reasoning without a tool call or a reply. Continue from where you stopped, and end with a tool call or a reply.";
// The reply's error when the round asked again ended the same way.
export const REASONING_ENDED_ERROR =
  "The model ended its reasoning without a tool call or a reply, twice in a row (it was asked once to continue), so the reply stopped.";
// The note on a plan step whose reply failed that way (runPlan): the step fails.
export const REASONING_ENDED_STEP_NOTE =
  "The step's reply ended its reasoning without a tool call or a reply, twice in a row (it was asked once to continue).";

// Whether a message goes to the model: a reply the app stopped (cutOff) and a
// round that ended with no text and no tool call (endedEmpty) stay on screen only.
const sendable = (m: ChatMessage) => !m.cutOff && !m.endedEmpty;

// The results a request leaves out (toolResults.ts) are no longer in front of
// the model, so reading one of those files again is not a re-read: the watch
// forgets each dropped read_file. Counted as the request is (requestCount in
// shared/api.ts), on what is sent; every left-out result is taken as dropped,
// even a short one a connection keeps, so a doubt removes a reminder and
// never adds one. `items` as the request counts them; a thinking item among
// the oldest is not a read and is passed over.
export function forgetDropped(watch: ProgressWatch, sent: ChatMessage[], window: ReplyWindow, items?: CutItems): void {
  const messages = sent.filter(sendable);
  const count = requestCount(messages, window, items);
  if (!count) return;
  const calls = new Map<string, ToolCall>();
  for (const m of messages) for (const c of m.toolCalls ?? []) calls.set(c.id, c);
  for (const i of oldResults(messages, count, items)) {
    if (messages[i].role !== "tool") continue;
    const call = calls.get(messages[i].toolCallId ?? "");
    if (call) watch.forgetCall(call);
  }
}

// Why a reply's request is made. A main-chat reply (`planning` on, because it
// may write a plan) is an ordinary reply: it gets the same settings as any
// other, so Think applies to it. Plan steps and asides keep their own kinds.
export function turnPurpose(round: number, how: { planning: boolean; planStep: boolean; aside: boolean }): Purpose {
  const kind = how.planStep ? "planStep" : how.aside ? "aside" : "reply";
  return { kind, round };
}

// Runs one reply: the full turn loop (stream, tool calls, the repeat guard,
// plan handling) until the model stops asking for tools. A main-chat reply
// (`planning` on) may call any tool: the model decides by size (see
// workPolicy.ts), and writes and commands reach the normal approval prompt.
// Only `allowedTools` (a side question) restricts the tools. Returns
// whether the reply succeeded, the final history, any error, and the
// updated attached paths.
export async function runTurn(
  config: RunTurnConfig,
  callbacks: RunTurnCallbacks,
): Promise<RunTurnResult> {
  const {
    connectorId, kind, api, model, toolsOn, modelOptions, planning, planStep,
    systemPrompt, toolDefinitions, toolContextUpdate, seenUpdate,
    history: baseHistory, forgotten, attached: attachedBase,
    chatId, controller, started, text, images, imagesBase64, readImage, replyTo, contextSize, stepReports, cutItems,
  } = config;
  // The calibration for an estimated fixed part: the chat's last one, then each
  // real count this turn reports.
  let fixedScale = config.fixedScale;
  const { host, setMessages, setError, setFailed, setUsage, setAbort, killSignal, refreshModels, askUser, attach, setWorkingDir, setPlanProposal, setPastPlans, setPlanAnchor, setPlanContext, setPlanSummary, changePlan, todosRef, changeTodos, planRef, planRunningRef, planAnchor, planContext, planSummary } = callbacks;

  const tag = {
    ...(planStep ? { planStep } : {}),
    ...(config.aside ? { aside: true } : {}),
    ...(config.compact ? { compaction: true } : {}),
  };
  const noteText = config.note ?? (planning ? PLANNING_NOTE : undefined);
  const { allowedTools, compact } = config;
  // Smart trimming: on (or left out) the requests cut old items; off, they
  // keep everything (keepAll).
  const trims = config.smartTrimming !== false;
  // A chat reply or a plan step compacts inside itself when its next request
  // would reach 92% of the window (compact.ts), whatever `smartTrimming`
  // says. Not a compaction's own turn, nor a side question.
  const autoCompacts = !compact && !config.aside;
  // What the requests send of the history: a plan step's from its latest
  // summary on (stepHistory), a chat reply's from the summary it made
  // itself, if any (chatHistory, after the reply's opening message at
  // questionAt); with no summary that is the history as it is. A compaction's
  // own turn and a side question send the history as it is.
  // A round that ended with no text and no tool call is left out here, so the
  // request asked again never holds it, whatever the host does (a reply the
  // app stopped is left out by the host's streamChat, which is told of it).
  // A plan's handoff turn (handoff.ts) is left out too: only its own request
  // (handoffInReply) sends its messages; the summary lives in the plan's
  // stored context.
  const toSend = (h: ChatMessage[]) =>
    (!autoCompacts ? h : planStep ? stepHistory(h, planStep) : chatHistory(h, questionAt)).filter((m) => !m.endedEmpty && !isHandoff(m));
  let error: string | undefined;
  let ok = false;
  // Whether this reply may make a plan (create_plan, then the summary and
  // steps turns): a chat reply, never a plan step, a side question or a
  // compaction.
  const makesPlans = !planStep && !config.aside && !compact;
  // What the reply returns, on every way out. A reply whose controller was
  // aborted (Stop, Pause) is never ok, whatever path it ended on: one cut off
  // in its reasoning has no text and no tool call, and would otherwise end as
  // a finished reply, so a plan step would count it done. Its streamed text
  // and reasoning stay in the history.
  const turnResult = (): RunTurnResult => ({
    ok: ok && !controller.signal.aborted,
    messages: [...forgotten, ...history],
    attached,
    error,
    ...(resultsWindow ? { resultsWindow } : {}),
  });

  // Both change when the user picks paths during tool execution: a folder
  // chosen as the working directory is where the rest of this reply's calls
  // start, and the session gets it through setWorkingDir.
  let workingDir = config.workingDir;
  let attached = [...attachedBase];

  const update = toolsOn && toolContextUpdate !== seenUpdate ? { update: toolContextUpdate } : {};
  // A call left without a result (Stop, a reload) would break every request
  // after it, so it's closed here, and the repaired history is what's kept.
  const opening: ChatMessage = {
    role: "user", content: text, ...update, ...(noteText && { note: noteText }), ...(images ? { images } : {}), ...(replyTo ? { replyTo: { text: replyTo } } : {}),
    ...(config.opensStep ? { opensStep: true as const } : {}), ...(config.retryNote ? { retryNote: true as const } : {}), ...tag,
  };
  let history: ChatMessage[] = [...closeOpenToolCalls(baseHistory), opening];
  // Where the question is, for verification: the reply is what follows it.
  // Moves only when a picked-up step is summarized before its note (pickUpFull).
  let questionAt = history.length - 1;
  // A main-chat reply is checked once it ends, at most once per turn.
  const checks = !!config.verifyAnswers && !!callbacks.verifyAnswer && planning && !planStep && !config.aside && !compact && toolsOn;
  let checked = false;
  setError(null);
  setFailed(null);

  setAbort(controller);
  let pieces = 0;
  let streamedMs = 0;
  let serverTps: number | undefined;
  // The marks for the next request, from what the last one really cost. None on
  // a reply's first request, or when nothing real was reported: the fixed marks.
  let resultsWindow: ReplyWindow | undefined;

  try {
    let lastToolResults: number[] = [];
    // The tools' estimated size from the last request (see countRequest).
    let toolsTokens: number | undefined;
    const ran = new Map<string, number>();
    // Each call's last result text, by the same key, so a refusal can quote it.
    const lastResult = new Map<string, string>();
    const watch = new ProgressWatch();
    let stopReason: string | null = null;
    let stoppedRounds = 0;
    // True from the check-in message until the end of the round that answers it.
    let checkInPending = false;
    // The pending check-in was answered (checkIn.ts) with `answer`, the
    // answering round's text. Whatever it says, it never stops the reply: the
    // watch's counts start again, it keeps the answer for the next check-in
    // about the same signal, and the work goes on.
    const takeCheckIn = (answer: string) => {
      checkInPending = false;
      watch.markCheckIn(answer);
    };
    const askCheckIn = () => {
      history = [...history, { role: "user", content: checkInPrompt(watch.startCheckIn()), checkIn: true, ...tag }];
      setMessages([...forgotten, ...history]);
      checkInPending = true;
    };
    let planned = false;
    // True when a call put a note on the reply this round.
    let noted = false;
    // True when a call that worked said it ends the reply (ToolOutcome.endsReply).
    let ended = false;
    // True once a round that ended with no text and no tool call was asked
    // again (REASONING_RETRY_NOTE), until a round brings a tool call or text:
    // two such endings in a row fail the reply.
    let retried = false;
    // After such a round: the round stays in the chat where it streamed,
    // marked `endedEmpty` (never sent), and the note follows it, so the next
    // request goes out without it. A round that brought nothing at all is not
    // kept. The second in a reply gets no note: the reply ends (true), with
    // REASONING_ENDED_ERROR as the run's error, as the round limit does, so a
    // regular chat shows it as a banner the user dismisses (a run's error is
    // always that kind, chatErrors.ts mirrorRun) and a plan step stops on it.
    const askAgain = (ended?: ChatMessage): boolean => {
      if (ended) history = [...history, { ...ended, endedEmpty: true }];
      if (retried) {
        setMessages([...forgotten, ...history]);
        error = REASONING_ENDED_ERROR;
        setError(REASONING_ENDED_ERROR);
        ok = false;
        return true;
      }
      retried = true;
      history = [...history, { role: "user", content: REASONING_RETRY_NOTE, retryNote: true, ...tag }];
      setMessages([...forgotten, ...history]);
      return false;
    };

    // A compaction inside the reply (compact.ts), a chat's or a plan step's,
    // before the request that would reach 92% of the window: the instruction
    // as a message, then the model's summary, both marked `compaction` (with
    // the step's id on a step), through the same request as the reply's
    // (system prompt, tools, step reports) so it starts as the last one did.
    // A tool call is refused (COMPACT_REFUSAL) and the model asked again,
    // MAX_COMPACT_ROUNDS requests at most. null when it got a summary; without
    // one (no instruction, a failed request, a reply stopped at its output
    // limit, no text, a stop) its messages are
    // taken back out and it says why. `cut`: its requests leave old items out
    // as the reply's own do with smart trimming on; otherwise they send
    // everything (keepAll). A summary forgets the session's reads
    // (Host.forgetReads): the model no longer sees them.
    const compactInReply = async (round: number, cut: boolean): Promise<StepCompactionFailure | null> => {
      const mark = history.length;
      const failed = (why: StepCompactionFailure) => {
        history = history.slice(0, mark);
        setMessages([...forgotten, ...history]);
        return why;
      };
      if (!host.compactInstruction) return "no instruction";
      let instruction: string;
      try {
        instruction = await host.compactInstruction();
      } catch {
        return "instruction unreadable";
      }
      const marked = { ...tag, compaction: true as const };
      history = [...history, { role: "user", content: instruction, ...marked }];
      setMessages([...forgotten, ...history]);
      try {
        for (let r = 0; r < MAX_COMPACT_ROUNDS; r++) {
          const reply: ChatMessage = { role: "assistant", content: "", reasoning: "", model, ...marked };
          // From the reply's last summary on, then this compaction's own
          // messages (kept apart so a reply of it is never taken for a summary).
          const asked = [...toSend(history.slice(0, mark)), ...history.slice(mark)];
          const sentAt = performance.now();
          const out = await host.streamChat(
            {
              connectorId,
              kind,
              api,
              model,
              messages: systemPrompt ? [{ role: "system" as const, content: systemPrompt }, ...asked] : asked,
              options: modelOptions,
              purpose: turnPurpose(round, { planning, planStep: !!planStep, aside: false }),
              // Cut, it uses the marks the reply's next request would.
              ...(cut ? (resultsWindow ? { resultsWindow } : {}) : { keepAll: true }),
              ...(contextSize ? { contextSize } : {}),
              ...(fixedScale ? { fixedScale } : {}),
              ...(stepReports?.length ? { stepReports } : {}),
              tools: toolsOn ? toolDefinitions : undefined,
              ...(toolsTokens !== undefined ? { toolsTokens } : {}),
              images: imagesBase64,
              // So the reply, thinking included, fits in what the window has
              // left (compactReplyLimit says why a limit).
              maxOutput: compactReplyLimit(contextSize),
            },
            (d) => {
              reply.content += d.content ?? "";
              reply.reasoning += d.reasoning ?? "";
              setMessages([...forgotten, ...history, { ...reply }]);
            },
            controller.signal,
          );
          reply.turnMs = performance.now() - sentAt;
          if (out.usage) setUsage(out.usage, "compaction");
          // Stopped by the limit: a summary cut short, so a failed try.
          if (out.cutAtLimit) return failed("cut at limit");
          if (out.blocks) reply.blocks = out.blocks;
          if (out.toolCalls.length) reply.toolCalls = out.toolCalls;
          const refused: ChatMessage[] = out.toolCalls.map((c) => ({ role: "tool", content: `Error: ${COMPACT_REFUSAL}`, toolCallId: c.id, ...marked }));
          history = [...history, reply, ...refused];
          setMessages([...forgotten, ...history]);
          if (!out.toolCalls.length) break;
        }
      } catch {
        return failed("request failed");
      }
      if (controller.signal.aborted || !summaryOf(history.slice(mark))) return failed("no summary");
      host.forgetReads?.(chatId);
      return null;
    };

    // The plan handoff (handoff.ts), the first turn inside a create_plan call,
    // before the steps are written: the
    // instruction as a message, then the model's summary, both marked
    // `handoff`, through the same request as the reply's, as compactInReply
    // asks. A tool call is refused (HANDOFF_REFUSAL) and the model asked
    // again, MAX_COMPACT_ROUNDS requests at most; the reply has the
    // compaction's output limit. The summary, or why there is none (no
    // instruction, one that can't be read, a failed request, a reply stopped
    // at its limit, no text, a stop), in which case its messages are taken
    // back out as a failed compaction's are. It is no compaction: no history
    // start moves and no reads are forgotten.
    const handoffInReply = async (round: number): Promise<{ summary: string } | { failed: string }> => {
      const mark = history.length;
      const failed = (why: string) => {
        history = history.slice(0, mark);
        setMessages([...forgotten, ...history]);
        return { failed: why };
      };
      const stopped = "the reply was stopped";
      if (controller.signal.aborted) return failed(stopped);
      if (!host.handoffInstruction) return failed("the app has no handoff instruction");
      let instruction: string;
      try {
        instruction = await host.handoffInstruction();
      } catch (e: any) {
        return failed(`its instruction couldn't be read: ${e?.message ?? String(e)}`);
      }
      const marked = { ...tag, handoff: true as const };
      history = [...history, { role: "user", content: instruction, ...marked }];
      setMessages([...forgotten, ...history]);
      try {
        for (let r = 0; r < MAX_COMPACT_ROUNDS; r++) {
          const reply: ChatMessage = { role: "assistant", content: "", reasoning: "", model, ...marked };
          const asked = [...toSend(history.slice(0, mark)), ...history.slice(mark)];
          const sentAt = performance.now();
          const out = await host.streamChat(
            {
              connectorId,
              kind,
              api,
              model,
              messages: systemPrompt ? [{ role: "system" as const, content: systemPrompt }, ...asked] : asked,
              options: modelOptions,
              purpose: turnPurpose(round, { planning, planStep: false, aside: false }),
              ...(trims ? (resultsWindow ? { resultsWindow } : {}) : { keepAll: true }),
              ...(contextSize ? { contextSize } : {}),
              ...(fixedScale ? { fixedScale } : {}),
              ...(stepReports?.length ? { stepReports } : {}),
              tools: toolsOn ? toolDefinitions : undefined,
              ...(toolsTokens !== undefined ? { toolsTokens } : {}),
              images: imagesBase64,
              maxOutput: compactReplyLimit(contextSize),
            },
            (d) => {
              reply.content += d.content ?? "";
              reply.reasoning += d.reasoning ?? "";
              setMessages([...forgotten, ...history, { ...reply }]);
            },
            controller.signal,
          );
          reply.turnMs = performance.now() - sentAt;
          if (out.usage) setUsage(out.usage);
          if (out.cutAtLimit) return failed("the summary was cut off at its length limit");
          if (out.blocks) reply.blocks = out.blocks;
          if (out.toolCalls.length) reply.toolCalls = out.toolCalls;
          const refused: ChatMessage[] = out.toolCalls.map((c) => ({ role: "tool", content: `Error: ${HANDOFF_REFUSAL}`, toolCallId: c.id, ...marked }));
          history = [...history, reply, ...refused];
          setMessages([...forgotten, ...history]);
          if (!out.toolCalls.length) break;
        }
      } catch (e: any) {
        return failed(controller.signal.aborted ? stopped : `the request failed: ${e?.message ?? String(e)}`);
      }
      if (controller.signal.aborted) return failed(stopped);
      const summary = history
        .slice(mark)
        .filter((m) => m.role === "assistant" && m.content.trim())
        .at(-1)
        ?.content.trim();
      return summary ? { summary } : failed("the model wrote no summary");
    };

    // The steps turn, the second inside a create_plan call: the steps
    // instruction (Host.planStepsInstruction) as a message, then the model's
    // answer, both marked `handoff` so no later request sends them, through
    // the reply's own request (system prompt, step reports, limits) with the
    // chat and the handoff's messages from `from` on (the summary, when there
    // is one), offering only the answer tool. A call to another tool, or one
    // whose fields don't read (readPlanSteps), is answered with what to fix,
    // and a reply with no call is reminded (PLAN_STEPS_MISSING); the model is
    // asked again, MAX_PLAN_STEPS_ROUNDS requests at most. The plan, or why
    // there is none, in which case its messages are taken back out.
    const planStepsInReply = async (round: number, from: number): Promise<{ plan: PlanStepsAnswer; note: string } | { failed: string }> => {
      const mark = history.length;
      const failed = (why: string) => {
        history = history.slice(0, mark);
        setMessages([...forgotten, ...history]);
        return { failed: why };
      };
      const stopped = "the reply was stopped";
      if (controller.signal.aborted) return failed(stopped);
      const answer = config.planStepsDefinitions ?? [];
      if (!answer.length) return failed(`the app offered no ${PLAN_STEPS_TOOL} tool to write them with`);
      if (!host.planStepsInstruction) return failed("the app has no steps instruction");
      let instruction: string;
      try {
        instruction = await host.planStepsInstruction();
      } catch (e: any) {
        return failed(`its instruction couldn't be read: ${e?.message ?? String(e)}`);
      }
      // Marked as the handoff's (so every later request leaves them out and
      // the page draws none of them), plus `handoffSteps` so the live line
      // says the steps, not the summary, are being written.
      const marked = { ...tag, handoff: true as const, handoffSteps: true as const };
      history = [...history, { role: "user", content: instruction, ...marked }];
      setMessages([...forgotten, ...history]);
      let lastWhy = "the model gave no steps";
      try {
        for (let r = 0; r < MAX_PLAN_STEPS_ROUNDS; r++) {
          const reply: ChatMessage = { role: "assistant", content: "", reasoning: "", model, ...marked };
          const asked = [...toSend(history.slice(0, from)), ...history.slice(from)];
          const sentAt = performance.now();
          const out = await host.streamChat(
            {
              connectorId,
              kind,
              api,
              model,
              messages: systemPrompt ? [{ role: "system" as const, content: systemPrompt }, ...asked] : asked,
              options: modelOptions,
              purpose: turnPurpose(round, { planning, planStep: false, aside: false }),
              ...(trims ? (resultsWindow ? { resultsWindow } : {}) : { keepAll: true }),
              ...(contextSize ? { contextSize } : {}),
              ...(fixedScale ? { fixedScale } : {}),
              ...(stepReports?.length ? { stepReports } : {}),
              tools: answer,
              images: imagesBase64,
              maxOutput: compactReplyLimit(contextSize),
            },
            (d) => {
              reply.content += d.content ?? "";
              reply.reasoning += d.reasoning ?? "";
              setMessages([...forgotten, ...history, { ...reply }]);
            },
            controller.signal,
          );
          reply.turnMs = performance.now() - sentAt;
          if (out.usage) setUsage(out.usage);
          if (out.cutAtLimit) return failed("the reply was cut off at its length limit");
          if (out.blocks) reply.blocks = out.blocks;
          const calls = out.toolCalls;
          if (calls.length) reply.toolCalls = calls;
          // Only a write_plan_steps call alone in its round counts.
          let plan: PlanStepsAnswer | undefined;
          const results: ChatMessage[] = [];
          for (const c of calls) {
            let content: string;
            if (c.name !== PLAN_STEPS_TOOL) content = planStepsRefusal(c.name);
            else if (calls.length > 1) content = `Error: ${PLAN_STEPS_TOOL} counts only on its own: call it again with no other tool call beside it`;
            else {
              let args: unknown = null;
              try {
                args = JSON.parse(c.arguments || "{}");
              } catch {}
              const read = readPlanSteps(args);
              if ("error" in read) content = `Error: ${read.error}`;
              else {
                plan = read.plan;
                const note = planOverNote(read.plan.over);
                content = note ? `Steps received. ${note}` : "Steps received.";
              }
            }
            if (content.startsWith("Error:")) lastWhy = `the last answer was refused: ${content.slice(7).trim()}`;
            results.push({ role: "tool", content, toolCallId: c.id, ...marked });
          }
          // An empty reply (no text, no call) is not kept: it would be sent back empty.
          history = [...history, ...(calls.length || reply.content.trim() ? [reply] : []), ...results];
          if (!calls.length) {
            lastWhy = "the model answered without the tool call";
            history = [...history, { role: "user", content: PLAN_STEPS_MISSING, ...marked }];
          }
          setMessages([...forgotten, ...history]);
          if (controller.signal.aborted) return failed(stopped);
          if (plan) return { plan, note: planOverNote(plan.over) };
        }
      } catch (e: any) {
        return failed(controller.signal.aborted ? stopped : `the request failed: ${e?.message ?? String(e)}`);
      }
      return failed(`${lastWhy}, after ${MAX_PLAN_STEPS_ROUNDS} tries`);
    };

    // A create_plan call, once its round's calls all have results: the
    // summary, then the steps, then the plan saved (or proposed, when one is
    // underway). Returns create_plan's result, which replaces the "requested"
    // one, and whether a plan was saved or proposed. With no valid steps
    // nothing is saved, and both turns' messages are taken back out.
    const makePlan = async (round: number, replyText: string, callId: string): Promise<{ result: string; made: boolean }> => {
      const from = history.length;
      const handoff = await handoffInReply(round);
      const steps = await planStepsInReply(round, from);
      if ("failed" in steps) {
        history = history.slice(0, from);
        setMessages([...forgotten, ...history]);
        return { result: planStepsFailed(steps.failed), made: false };
      }
      const { plan, note } = steps;
      const current = planRef.current ?? [];
      const finished = current.length > 0 && current.every((st: any) => st.status === "done");
      const old = finished ? [] : current;
      const made = planFromCall(host, JSON.stringify({ steps: plan.steps }), old);
      if (!made) {
        history = history.slice(0, from);
        setMessages([...forgotten, ...history]);
        return { result: planStepsFailed("its steps couldn't be read"), made: false };
      }
      const underway = old.some((st: any) => st.status !== "pending") && old.some((st: any) => st.status !== "done");
      if (underway) {
        setPlanProposal(made, { reason: replyText.trim(), stepId: planStep ?? null });
        return { result: PLAN_PROPOSED_RESULT, made: true };
      }
      if (finished) {
        setPastPlans((p: any[]) => [
          ...p,
          { steps: current, anchor: planAnchor, context: planContext, summary: planSummary ?? undefined, ...(callbacks.planId ? { planId: callbacks.planId } : {}) },
        ]);
        callbacks.setPlanId?.(null);
      }
      setPlanAnchor(callId);
      changePlan(made);
      setPlanContext("summary" in handoff ? handoffContext(handoff.summary, plan.context) : handoffFailedContext(handoff.failed, plan.context));
      setPlanSummary(plan.summary);
      return { result: planSavedResult(made.length, note), made: true };
    };

    // A step picked up after its window filled (pickUpFull): measured as it
    // would be sent now, with the note, against the current window. Still
    // full: summarized once, before the note, with its requests cut as in
    // trim mode (sending everything is what no longer fits); the note then
    // follows the summary, and from here on the step is sent from it
    // (stepHistory). Fits (a bigger window now, say): it goes on as it is.
    // A failed summary ends the turn here, with nothing else sent.
    if (config.pickUpFull && planStep && !compact) {
      const whole = toSend(history);
      const fixed = { messages: systemPrompt ? [{ role: "system", content: systemPrompt }, ...whole] : whole, items: cutItems, tools: toolsOn ? toolDefinitions : undefined, scale: fixedScale };
      if (estimateIsFull({ contextSize, fixed, resultSizes: itemSizes(whole, cutItems) })) {
        history = history.slice(0, questionAt);
        setMessages([...forgotten, ...history]);
        const failure = await compactInReply(0, true);
        if (failure) throw new Error(pickUpSummaryFailed(failure));
        history = [...history, opening];
        questionAt = history.length - 1;
      }
    }

    for (let round = 0; ; round++) {
      const reply: ChatMessage = { role: "assistant", content: "", reasoning: "", model, ...tag };
      let thinkStart = 0;
      let thinkEnd = 0;
      let thinkPieces = 0;
      const show = () => setMessages([...forgotten, ...history, { ...reply }]);
      const streamRate = { pieces: 0, first: 0 };

      show();
      // The system prompt goes with every request, the last one included:
      // the working directory and the way to answer are in it. The tools
      // go with it too, on every round: when a call repeats, the model
      // gets the error result and decides what to do next.
      // After a summary, from the latest one on (toSend).
      const sent: ChatMessage[] = systemPrompt ? [{ role: "system" as const, content: systemPrompt }, ...toSend(history)] : toSend(history);
      // With smart trimming off every request sends everything (nothing is
      // dropped), chat replies and plan steps alike.
      const keepAll = !trims;
      // The first request's marks estimate its fixed part from what it sends,
      // as streamChat does, so both count the same items.
      if (!keepAll) forgetDropped(watch, sent, resultsWindow ?? replyWindow(contextSize, { messages: sent, items: cutItems, tools: toolsOn ? toolDefinitions : undefined, toolsTokens, scale: fixedScale }), cutItems);
      let streamed: Awaited<ReturnType<Host["streamChat"]>>;
      // This turn's own time runs from sending its request to its stream
      // ending (turnMs, shared/types/chat.ts).
      const sentAt = performance.now();
      try {
      streamed = await host.streamChat(
        {
          connectorId,
          kind,
          api,
          model,
          messages: sent,
          // What the settings turn into is the connection's call (see
          // shared/connections): it is told why the request is made.
          options: modelOptions,
          purpose: turnPurpose(round, { planning, planStep: !!planStep, aside: !!config.aside }),
          ...(contextSize ? { contextSize } : {}),
          ...(resultsWindow ? { resultsWindow } : {}),
          ...(fixedScale ? { fixedScale } : {}),
          ...(stepReports?.length ? { stepReports } : {}),
          ...(keepAll ? { keepAll: true } : {}),
          tools: toolsOn ? toolDefinitions : undefined,
          ...(toolsTokens !== undefined ? { toolsTokens } : {}),
          images: imagesBase64,
          // The chat's own compaction (before a message at 92%, or the
          // Compact session button) is limited like one inside a reply
          // (compactReplyLimit). Other replies get the wire's usual cap.
          ...(compact ? { maxOutput: compactReplyLimit(contextSize) } : {}),
        },
        (d) => {
          streamRate.first ||= performance.now();
          streamRate.pieces++;
          // Live only: the time runs from the first piece to this one, so the
          // page's speed never drifts between pieces. Removed below.
          reply.rate = { pieces: streamRate.pieces, ms: performance.now() - streamRate.first };
          if (d.reasoning) {
            thinkStart ||= performance.now();
            thinkPieces++;
          }
          if (d.content && thinkStart) thinkEnd ||= performance.now();
          reply.content += d.content ?? "";
          reply.reasoning += d.reasoning ?? "";
          show();
        },
        controller.signal,
      );
      } catch (e) {
        delete reply.rate;
        reply.turnMs = performance.now() - sentAt;
        // The wire's "the model sent nothing": the same as a round that ended
        // on its reasoning alone (below), with nothing to keep.
        if (!stopReason && !controller.signal.aborted && isEmptyReply(e)) {
          if (askAgain(reply.reasoning?.trim() ? reply : undefined)) break;
          continue;
        }
        throw e;
      }
      delete reply.rate;
      reply.turnMs = performance.now() - sentAt;
      const { toolCalls: asked, usage: replyUsage, blocks, fromNote, requestId, stopReason: replyStop, thinking, effort, thinkingBack, thinkingReads } = streamed;
      // A compaction turn's reply stopped by its limit is a summary cut short:
      // the turn fails, so no history start moves to it (runnerReply.ts).
      if (compact && streamed.cutAtLimit) {
        if (replyUsage) setUsage(replyUsage);
        throw new Error(COMPACT_CUT_AT_LIMIT);
      }

      const toolCalls: ToolCall[] = asked;
      if (replyUsage) setUsage(replyUsage);
      if (replyUsage?.buckets && toolsOn) toolsTokens = replyUsage.buckets.tools;
      if (replyUsage?.scale) fixedScale = replyUsage.scale;
      // This reply's own items, oldest first, for the floor of the marks. The
      // count already holds this round's reasoning; when it is an item it is
      // taken off what can't be left out, so it counts once.
      resultsWindow = nextResultsWindow({
        contextSize,
        usage: replyUsage,
        resultSizes: itemSizes(history.slice(questionAt + 1).filter(sendable), cutItems),
        newestThinkingChars: thinkingItemChars(reply, cutItems),
      });
      if (streamRate.first) {
        pieces += streamRate.pieces;
        streamedMs += performance.now() - streamRate.first;
      }
      serverTps = replyUsage?.tokensPerSecond ?? serverTps;
      if (thinkStart) reply.stats = { ms: (thinkEnd || performance.now()) - thinkStart, tokens: thinkPieces };
      if (replyUsage?.promptTokens && lastToolResults.length) {
        history = shareTokens(history, lastToolResults, replyUsage.promptTokens);
      }
      lastToolResults = [];

      // A progress note (marked by the Messages wire) with only reasoning should
      // show as content, not stay hidden. But plain reasoning must stay in the
      // reasoning field, never leak to content.
      if (!toolCalls.length && !reply.content.trim() && reply.reasoning?.trim() && fromNote) {
        reply.content = reply.reasoning.trim();
        reply.reasoning = "";
      }
      // Save the signed blocks whether or not the shown text came from a note:
      // the next request must send them back complete and unmodified. The note
      // mark says what the shown text was, so the next request can send that
      // text too (see sentBlocks in shared/api.ts).
      if (blocks) reply.blocks = blocks;
      if (fromNote) reply.fromNote = true;
      // What the request said about this reply, for tracing it later: on every
      // round's reply, plan steps included (they come through this loop).
      const replyLog: ReplyLog = {
        ...(requestId ? { requestId } : {}),
        ...(replyStop ? { stopReason: replyStop } : {}),
        ...(replyUsage?.outputTokens !== undefined ? { outputTokens: replyUsage.outputTokens } : {}),
        ...(thinking !== undefined ? { thinking } : {}),
        ...(effort !== undefined ? { effort } : {}),
        ...(thinkingBack !== undefined ? { thinkingBack } : {}),
        ...(thinkingReads !== undefined ? { thinkingReads } : {}),
      };
      if (Object.keys(replyLog).length) reply.replyLog = replyLog;
      // The round ended its reasoning with no tool call and no text: it is
      // no end of the reply (a step would pass for done with nothing written).
      // Asked again once, without that reasoning; a check-in still pending is
      // answered by the round asked again. A stopped reply ends as it is.
      if (!toolCalls.length && !reply.content.trim() && !stopReason && !controller.signal.aborted) {
        if (askAgain(reply)) break;
        continue;
      }
      // This round brought a tool call or text, so a retry before it worked:
      // a later round that ends the same way is asked again too.
      retried = false;
      if (toolCalls.length) reply.toolCalls = toolCalls;
      history = [...history, reply];
      const replyAt = history.length - 1;
      setMessages([...forgotten, ...history]);

      if (!toolCalls.length) {
        // A text-only answer to a check-in is not the reply's end: the reply
        // goes on after it, whatever it says.
        if (checkInPending && !stopReason && !controller.signal.aborted) {
          takeCheckIn(reply.content);
          history = [...history, { role: "user", content: CHECKIN_RESUME, checkIn: true, ...tag }];
          setMessages([...forgotten, ...history]);
          continue;
        }
        if (checks && !checked && !stopReason && reply.content.trim() && !controller.signal.aborted) {
          checked = true;
          // While the check runs the reply is marked, so the live line can
          // say so; the mark comes off whatever the check ends with.
          const replied = history.slice(questionAt + 1);
          history = history.map((m, i) => (i === replyAt ? { ...m, answerChecking: true as const } : m));
          setMessages([...forgotten, ...history]);
          // A check that fails to run leaves the reply as it is.
          const found = await callbacks.verifyAnswer!(text, chatSoFar(baseHistory), replied, controller.signal).catch(() => null);
          history = history.map((m, i) => {
            if (i !== replyAt) return m;
            const { answerChecking: _drop, ...rest } = m;
            return rest;
          });
          setMessages([...forgotten, ...history]);
          if (found && !controller.signal.aborted) {
            history = history.map((m, i) => (i === replyAt ? { ...m, answerCheck: found } : m));
            // One correction at most: the reply stays where it streamed, and
            // the corrected answer comes after it. "unclear" asks for nothing.
            if (found.verdict === "fix" && found.fix) {
              history = [...history, { role: "user", content: verificationCorrectionPrompt(found.fix, text), answerCheck: found, ...tag }];
              setMessages([...forgotten, ...history]);
              continue;
            }
            setMessages([...forgotten, ...history]);
          }
        }
        if (stopReason) setError(stopReason);
        ok = !stopReason;
        break;
      }

      // This round's accepted create_plan call, made once every call has its
      // result (makePlan, after the calls).
      let planCall: ToolCall | null = null;
      for (const call of toolCalls) {
        if (controller.signal.aborted) return turnResult();
        // The call's whole time (callMs) runs from here and is never restarted;
        // toolStarted (stats.ms) restarts at the user's answer, as it always has.
        const callStarted = performance.now();
        let toolStarted = callStarted;
        let result: string;
        let diff: string | undefined;
        // Image refs the tool saved for the model to see (see the push below).
        let outcomeImages: { id: string; mediaType: string }[] | undefined;
        // The outline the tool supplied, saved on the tool message as given.
        let outcomeOutline: string | undefined;
        // Whether the app said this call ends the reply (ToolOutcome.endsReply).
        let outcomeEnds = false;

        const key = callKey(call);
        // Notes are not counted: each one is a new note.
        const times = isNoteTool(call.name) ? 0 : ran.get(key) ?? 0;
        if (!isNoteTool(call.name)) ran.set(key, times + 1);
        const openList = () => openTodos(todosRef.current).map(({ id, summary }) => ({ id, summary }));

        // A call that changes something is recorded as started, and saved to
        // disk, before the tool is asked to run; and saved again once its
        // result is in. If the tool turns out to need an answer first (nothing
        // ran), the mark is taken off and saved, so a chat that waits for an
        // approval is not mistaken for one that ran.
        const records = !!callbacks.flush && callbacks.callEffect?.(call) === "change";
        const setStarted = async (on: boolean) => {
          history = history.map((m, i) =>
            i === replyAt
              ? {
                  ...m,
                  toolCalls: m.toolCalls?.map((c) => {
                    if (c.id !== call.id) return c;
                    const { started: _drop, ...rest } = c;
                    return on ? { ...rest, started: true } : rest;
                  }),
                }
              : m,
          );
          setMessages([...forgotten, ...history]);
          await callbacks.flush!();
        };
        // Whether the tool was asked to run: a call refused before that (a
        // check-in's round, the repeat guard, a stopped reply) failed for the
        // app's reason, not the work's, and is no failure to the watch.
        let ranTool = false;
        const runRecorded = async (base: ToolCallContext) => {
          ranTool = true;
          // A plan step's calls say so; the server checks the claim (planStep
          // in ToolCallContext). Any other call says nothing.
          const context: ToolCallContext = planStep ? { ...base, planStep: true } : base;
          if (!records) return host.runTool(call, context, killSignal);
          await setStarted(true);
          const out = await host.runTool(call, context, killSignal);
          if (!("result" in out)) await setStarted(false);
          return out;
        };

        try {
          // The summary is written from what the model knows: no tool runs.
          if (compact) throw new Error(COMPACT_REFUSAL);
          // Only a side question has an allow-list; a main-chat reply has none.
          if (allowedTools && !allowedTools.has(call.name)) {
            throw new Error(
              `${call.name} isn't available here: this reply can only read, and can't change files or the plan. Say what you found, and what the user could tell the plan to do.`,
            );
          }
          // A running plan is frozen and a plan step isn't offered create_plan;
          // a call that comes anyway is refused before the tool runs.
          if (call.name === "create_plan" && (planRunningRef.current || planStep)) throw new Error(PLAN_RUNNING_REFUSED);
          // The steps' answer tool is offered only inside a create_plan call
          // (planStepsInReply); a call anywhere else changes nothing.
          if (call.name === PLAN_STEPS_TOOL) throw new Error(PLAN_STEPS_ELSEWHERE);
          // One plan per round: a second create_plan beside the first does nothing.
          if (call.name === "create_plan" && planCall) throw new Error("create_plan already ran in this round; its plan is the one made.");
          if (stopReason) {
            // The reply is stopped: nothing runs. The model is told why and
            // can answer; the loop ends after STOPPED_ROUNDS of refusals.
            throw new Error(`${stopReason} No more tools will run in this reply: say what you found and what is stuck.`);
          }
          // The round that answers a check-in runs nothing; the model is told why.
          if (checkInPending) throw new Error(CHECKIN_REFUSAL);
          // Only a repeat of a call whose last run gave the model something
          // whole is refused: after one that was cut off, empty or failed
          // (resultUnusable), or whose result the request has dropped
          // (watch.canUse), asking again is no repeat.
          const earlier = lastResult.get(key);
          if (times >= MAX_REPEATS && earlier !== undefined && !resultUnusable(call, earlier) && watch.canUse(key)) {
            // The error result goes back to the model and the reply goes on:
            // it still has the tools, so it decides what to do next. A reply
            // that keeps repeating is caught by ProgressWatch, not here.
            throw new Error(repeatRefusal(times, earlier));
          }

          let outcome = await runRecorded({ chatId, workingDir, attachments: attached, todos: openList(), connectorId, model, promptDir: config.promptDir });
          while (!("result" in outcome)) {
            // Only a chat with no working directory offers to make the folder one.
            if ("needsLocation" in outcome && workingDir === null && outcome.needsLocation.kind === "folder") {
              outcome = { needsLocation: { ...outcome.needsLocation, canSetWorkingDir: true } };
            }
            const answer = await askUser(outcome as any, controller.signal);
            if (controller.signal.aborted) return turnResult();
            toolStarted = performance.now();
            // Make plan answers any question the same way: nothing was done, and
            // the work goes into a plan.
            if (answer === "plan") {
              outcome = { result: planInsteadResult(outcome) };
              break;
            }
            if (Array.isArray(answer)) {
              // The working directory is not also an attachment. Only for a folder,
              // and only when the chat has none (the prompt offers it only then).
              const home = "needsLocation" in outcome && workingDir === null
                ? answer.find((t) => t.asWorkingDir && t.kind === "folder")
                : undefined;
              if (home) {
                workingDir = home.path;
                setWorkingDir(home.path);
              }
              const newTargets = answer.filter((t) => t !== home);
              const newPaths = newTargets.map((t) => t.path);
              attached = [...attached, ...newPaths];
              newTargets.forEach((t) => attach({ path: t.path, kind: t.kind, source: "request" as const }));
              const picked = newTargets.map((t) => `${t.path} (${t.kind})`).join(", ");
              outcome = {
                result: home
                  ? `The user picked ${home.path} and made it the working directory: relative paths and run_command start there from now on. Use that path.${picked ? ` Also attached: ${picked}.` : ""}`
                  : "needsAccess" in outcome
                    ? `Instead of ${(outcome as any).needsAccess.path}, the user attached ${picked}. Use that path; call the tool again with it.`
                    : `The user picked ${picked}; it's attached to this chat. Use that path.`,
              };
              break;
            }
            if ("needsLocation" in outcome) {
              outcome = { result: `Error: the user didn't pick ${(outcome as any).needsLocation.description}` };
              break;
            }
            if ("needsAccess" in outcome) {
              const target = (outcome as any).needsAccess;
              if (!target.kind) {
                outcome = { result: `Error: nothing exists at ${target.path}, and the user didn't point to where it is` };
                break;
              }
              if (!answer) {
                outcome = { result: `Error: the user didn't allow access to ${target.path}` };
                break;
              }
              attached = [...attached, target.path];
              attach({ path: target.path, kind: target.kind, source: "request" });
              outcome = await runRecorded({ chatId, workingDir, attachments: attached, todos: openList(), connectorId, model, promptDir: config.promptDir });
            } else {
              const approval = (outcome as any).needsApproval;
              if (!answer) {
                outcome = {
                  result:
                    approval.type === "change"
                      ? `Error: the user didn't approve this change to ${approval.path}; nothing was written`
                      : approval.type === "worktree"
                        ? `Error: the user didn't approve removing the worktree ${approval.path}; nothing changed`
                        : "Error: the user didn't approve running this command; it didn't run",
                };
                break;
              }
              if (approval.type === "change") diff = approval.diff;
              outcome = await runRecorded({ chatId, workingDir, attachments: attached, todos: openList(), connectorId, model, approved: approval as Approval, promptDir: config.promptDir });
            }
          }
          result = outcome.result;
          outcomeImages = "images" in outcome ? outcome.images : undefined;
          outcomeOutline = "outline" in outcome ? outcome.outline : undefined;
          outcomeEnds = "endsReply" in outcome && outcome.endsReply === true;
        } catch (e: any) {
          result = killSignal?.aborted
            ? "Error: the user stopped everything while this ran, so it was cut short and may have done part of its work"
            : `Error: ${e.message}`;
        }
        // The last result of a call that ran, failed ones included, for the
        // repeat guard to quote and to judge (a refused call keeps the one before).
        if (ranTool && !isNoteTool(call.name)) lastResult.set(key, result);

        if (CHANGES_DISK.has(call.name) && !result.startsWith("Error:")) {
          ran.clear();
          lastResult.clear();
        }

        // Where a note came up, for a plan step: which step and the files it
        // changed so far. Outside a plan step there is none.
        const noteContext = (): string | undefined => {
          if (!planStep) return undefined;
          const steps = planRef.current ?? [];
          const at = steps.findIndex((st: any) => st.id === planStep);
          const files = filesChanged(history.filter((m) => m.planStep === planStep));
          const where = at >= 0 ? `From step ${at + 1} of ${steps.length}: ${steps[at].text}` : "From a plan step";
          return `${where}. Files this step changed so far: ${files.length ? files.join(", ") : "none"}.`;
        };

        // Inside a plan step a new todo is not saved: it is held as an idea
        // until the plan ends, like any other note (the user decides then).
        if (planStep && call.name === "add_todo" && !result.startsWith("Error:")) {
          let a: any = {};
          try {
            a = JSON.parse(call.arguments || "{}");
          } catch {}
          const summary = typeof a?.summary === "string" ? a.summary.trim() : "";
          const description = typeof a?.description === "string" ? a.description.trim() : "";
          const held = [summary, description].filter(Boolean).join(": ");
          const asIdea = { ...call, name: "add_idea", arguments: JSON.stringify({ text: held }) };
          if (noteFromCall(asIdea)) {
            history = history.map((m, i) => (i === replyAt ? addNote(m, asIdea, noteContext()) : m));
            result = NOTE_KEPT_FOR_PLAN_ANSWER;
          }
        } else if ((call.name === "add_todo" || call.name === "complete_todo") && !result.startsWith("Error:")) {
          changeTodos(applyTodoCall(todosRef.current, call, host.newId().slice(0, 8), Date.now()));
        }

        // A note (one of the kinds in replyNoteKinds.ts) goes on the reply that
        // called it, up to its kind's per-reply cap. It ends the turn, as a
        // saved plan does: the note is shown in its own box, and a reply that
        // went on would repeat it. The one exception is a plan step, which must
        // run on to its own end whatever the model notes along the way.
        if (isNoteTool(call.name) && !result.startsWith("Error:") && noteFromCall(call)) {
          history = history.map((m, i) => (i === replyAt ? addNote(m, call, noteContext()) : m));
          if (!planStep) noted = true;
          else result = NOTE_KEPT_FOR_PLAN_ANSWER;
        }

        // A tool the app marked as ending the reply (a restart, say) ends it
        // after this round when the call worked, as a note does; the harness
        // never decides that from the tool's name. An error goes back to the
        // model as usual. A plan step runs on to its own end, as with notes.
        if (outcomeEnds && !result.startsWith("Error:") && !planStep) ended = true;

        // A create_plan call during a run never gets here: it was refused above
        // and nothing in the plan changed. One the tool accepted is made once
        // this round's calls all have results (makePlan, below): its
        // "requested" result is what the model sees during the summary and
        // steps turns, and is then replaced by what came of it.
        if (call.name === "create_plan" && !result.startsWith("Error:") && makesPlans) planCall = call;

        // A signal (violations.ts) gets its kind's note with its result,
        // until that kind's score makes a check-in due.
        const violation = watch.record(call, result, { ran: ranTool });
        const note = violation && watch.noteFor(violation);
        if (note) result = `${result}\n\n${note}`;
        lastToolResults.push(history.length);
        // A tool may have saved images (a screenshot, say). The refs go on the
        // tool message so the page can draw the picture (the chat asks for the
        // bytes by id from the session's image store, never the turn loop).
        // Their bytes join the turn's image map only when the model of this
        // call can read images, so a screenshot a vision model took is also
        // sent to it; a text model's screenshot stays for the page alone.
        // Unknown is never yes (no answer, no bytes). The base64 is never saved.
        let toolImages: { id: string; mediaType: string }[] | undefined;
        if (outcomeImages?.length) {
          toolImages = outcomeImages;
          if (imagesBase64 && readImage && host.capabilities) {
            const vision = (await host.capabilities(connectorId, model, kind).catch(() => undefined))?.images === true;
            if (vision) {
              for (const ref of outcomeImages) {
                try {
                  const buf = await readImage(chatId, ref.id);
                  imagesBase64[ref.id] = buf.toString("base64");
                } catch {
                  // Missing or unreadable: the wire step adds a note for it.
                }
              }
            }
          }
        }
        const resultAt = performance.now();
        history = [
          ...history,
          {
            role: "tool",
            content: result,
            toolCallId: call.id,
            stats: { ms: resultAt - toolStarted },
            callMs: resultAt - callStarted,
            ...(toolImages && { images: toolImages }),
            ...(outcomeOutline && !result.startsWith("Error:") && { outline: outcomeOutline }),
            ...(diff && !result.startsWith("Error:") && { diff }),
            ...tag,
          },
        ];
        setMessages([...forgotten, ...history]);
        // The tool has already run: a failed save here is reported by the run, and must not end the turn.
        if (records) await callbacks.flush!().catch(() => {});
      }

      // The plan this round asked for: the summary, then the steps, then the
      // save, before the reply ends, so the card and Run appear only once
      // both exist. The create_plan call's result becomes what came of it.
      if (planCall) {
        const asked = planCall;
        const made = await makePlan(round, reply.content, asked.id);
        history = history.map((m) => (m.role === "tool" && m.toolCallId === asked.id && !m.handoff ? { ...m, content: made.result } : m));
        setMessages([...forgotten, ...history]);
        if (controller.signal.aborted) return turnResult();
        // In a main-chat reply a saved plan ends the turn: told to go on,
        // a small model kept rewording the plan instead of stopping.
        if (made.made && planning) planned = true;
      }

      if (planned || noted || ended) {
        ok = true;
        break;
      }
      // A signal (the same failure again, nothing new, ...) is feedback through
      // its note or a check-in (checkInDue below), never a stop. Only the hard
      // limits end a reply.
      watch.endRound();
      // At least, not equal: a round that answers a check-in in text skips
      // this line, and must not carry the reply past the cap.
      if (round >= MAX_TOOL_ROUNDS - 1) stopReason ??= `Stopped after ${MAX_TOOL_ROUNDS} rounds of tool calls.`;
      // This round answered a check-in (its calls were refused): its text is
      // the answer, kept where it streamed, and the work goes on.
      if (checkInPending) {
        if (stopReason) checkInPending = false;
        else takeCheckIn(reply.content);
      }
      // Stopped, and the model still calls tools: the refusals did not move it, so the reply ends here.
      if (stopReason && ++stoppedRounds > STOPPED_ROUNDS) {
        setError(stopReason);
        ok = false;
        break;
      }
      // When the next request would reach 92% of the window (nextRequestFull:
      // with smart trimming on, even with its items cut to their floor; off,
      // as it is, since it cuts nothing), a chat reply or a plan step asks for
      // the summary first (compactInReply) and goes on from it. Measured from
      // this round's real count plus what it added, or, with no real count,
      // the whole next request estimated. A compaction with no summary is
      // tried again, MAX_COMPACT_TRIES tries in all (none again when the
      // server has no instruction: another try can't change that). After a
      // summary the last count no longer says what the next request holds, so
      // the next request's marks are estimated afresh (no resultsWindow).
      // Each later round that reaches the line compacts afresh.
      const next: ChatMessage[] = toSend(history).filter(sendable);
      const nextFixed = { messages: systemPrompt ? [{ role: "system", content: systemPrompt }, ...next] : next, items: cutItems, tools: toolsOn ? toolDefinitions : undefined, toolsTokens, scale: fixedScale };
      const full = nextRequestFull({
        contextSize,
        trims,
        usage: replyUsage,
        addedChars: history.slice(replyAt + 1).reduce((n, m) => n + m.content.length, 0),
        resultSizes: itemSizes(next, cutItems),
        newestThinkingChars: thinkingItemChars(reply, cutItems),
        fixed: nextFixed,
      });
      let compacted = false;
      if (full && autoCompacts && !stopReason && !controller.signal.aborted) {
        let tries = 0;
        let failure: StepCompactionFailure | null = null;
        do {
          tries++;
          failure = await compactInReply(round, trims);
        } while (failure && failure !== "no instruction" && tries < MAX_COMPACT_TRIES && !controller.signal.aborted);
        compacted = !failure;
        if (compacted) resultsWindow = undefined;
      }
      // The next request would reach the line and no summary was had (every
      // try failed, or this turn doesn't compact): it is not sent (the server
      // would refuse it). The reply ends as a failure that says so; the
      // history is kept whole, nothing is cut. A stop ends the reply as a stop.
      if (full && !compacted && !controller.signal.aborted) {
        const made = (planStep ? history.filter((m) => m.planStep === planStep) : history.slice(questionAt + 1)).reduce((n, m) => n + (m.toolCalls?.length ?? 0), 0);
        throw new Error(windowFullError(made, !!planStep));
      }
      // A check-in: the model is asked how it is doing, with the facts the
      // watch recorded (checkIn.ts). It goes in as a user message, kept in the
      // chat like the verification correction, and the next round's calls are
      // refused until it is answered. A stopped reply is not asked, nor any
      // while CHECK_INS.on is false.
      if (CHECK_INS.on && !checkInPending && !stopReason && watch.checkInDue()) askCheckIn();
    }
  } catch (e) {
    if (!controller.signal.aborted) {
      error = String(e);
      if (!planStep) setFailed(error);
    }
  } finally {
    setAbort(null);
    refreshModels(connectorId);
  }

  // The reply's time goes on its own last round, never on a handoff summary
  // (not drawn: the reply's bubble shows the time from its own messages).
  const lastReply = history.map((m) => m.role === "assistant" && !isHandoff(m)).lastIndexOf(true);
  if (lastReply >= 0) {
    history = history.map((m, i) =>
      i === lastReply
        ? {
            ...m,
            took: {
              ms: performance.now() - started,
              clientTps: streamedMs >= 500 ? pieces / (streamedMs / 1000) : undefined,
              serverTps,
            },
          }
        : m,
    );
    setMessages([...forgotten, ...history]);
  }
  return turnResult();
}

// ── plan runner ──────────────────────────────────────────────────────────────

import { commandSummary, failureLine } from "./helpers.ts";
import { finalMessage } from "./planThread.ts";
import {
  stepPrompt,
  filesChanged,
  CHECK_TOOLS,
  checkRoom,
  reviewStep,
  commandFailedPrompt,
  disputePrompt,
  verdictMissingPrompt,
  weighDispute,
  disputeHolds,
  disputeNote,
  checkNote,
  recoveryPrompt,
  recoveryQuestion,
  stepOutput,
  stepResult,
  stepBlockedQuestion,
  stepResultMissingPrompt,
  NO_RESULT_STEP_NOTE,
  type WholeFile,
} from "./plan.ts";
import { withoutAsides } from "./asides.ts";
import { cantPickUp, isPickUpSummaryFailed, isStoppedStep, pickUpAt, pickUpSummaryFailed, readStepStop, stepStopNote, stopForError } from "./stepStop.ts";

// The stop a failed check command leaves on its step: the command and the
// first lines it printed (the same lines as the step's note).
const commandStop = (failed: { command: string; output: string }): PlanStep["stopped"] => ({
  kind: "checkCommand",
  command: failed.command,
  output: commandSummary(failed.output),
});

// ── checkStep helpers ───────────────────────────────────────────────────────

// Reads the current content of files changed by a step, for its model check.
async function readWhole(
  host: Host,
  paths: string[],
  sessionId: string,
  workingDir: string | null,
  attachments: Attachment[],
  attachedPaths: (as: Attachment[]) => string[],
): Promise<WholeFile[]> {
  return Promise.all(
    paths.map(async (path) => {
      const call = { id: "check", name: "read_file", arguments: JSON.stringify({ path, max_lines: Number.MAX_SAFE_INTEGER }) };
      try {
        const out = await host.runTool(call, { chatId: `${sessionId}:check`, workingDir, attachments: attachedPaths(attachments) });
        if (!("result" in out)) return { path, error: "it isn't attached to this session" };
        if (out.result.startsWith("Error:")) return { path, error: out.result.slice(7).trim() };
        const text = out.result.slice(out.result.indexOf("\n") + 1);
        return { path, text, cut: /… \(output cut at \d+ characters\)$/.test(text) };
      } catch (e: any) {
        return { path, error: e.message };
      }
    }),
  );
}

// Runs the working directory's check command, if it has one, once the plan has
// changed files; the result if it fails, or null. Only the working directory
// has a check command (see Session settings).
async function failedCommand(
  host: Host,
  planMessages: ChatMessage[],
  checkCommands: Record<string, string>,
  workingDir: string | null,
  attachments: Attachment[],
  attachedPaths: (as: Attachment[]) => string[],
  setError: (err: string | null) => void,
): Promise<{ command: string; output: string; passed: boolean } | null> {
  if (!workingDir || !checkCommands[workingDir]) return null;
  if (filesChanged(planMessages).length === 0) return null;
  try {
    const r = await host.runCheckCommand(workingDir, attachedPaths(attachments), workingDir);
    if (!r.passed) return r;
  } catch (e: any) {
    setError(`Couldn't run the check command for ${workingDir}: ${e.message}`);
  }
  return null;
}

// ── runPlan ──────────────────────────────────────────────────────────────────

// Callbacks that Chat.tsx provides so runPlan can update React state.
export interface RunPlanCallbacks {
  // What the harness needs from the app (see host.ts).
  host: Host;
  connector: Connector | null;
  model: string;
  abort: AbortController | null;
  planRunningRef: { current: boolean };
  setPlanRunning: (v: boolean) => void;
  messages: ChatMessage[];
  planRef: { current: PlanStep[] | null };
  setStep: (id: string, patch: Omit<PlanStep, "id" | "text">) => void;
  // `opensStep` and `retryNote` mark the message sent (see RunTurnConfig).
  // `pickUpFull` picks up a step that stopped on a full window (see RunTurnConfig).
  // `answers`: this step reply is that kind of answer (StepAnswerReply), so its
  // request also offers that kind's answer tool; no other reply does.
  reply: (text: string, before: ChatMessage[], opts?: { planning?: boolean; planStep?: string; from?: number; images?: { id: string; mediaType: string }[]; replyTo?: string; compact?: boolean; opensStep?: boolean; retryNote?: boolean; pickUpFull?: boolean; answers?: StepAnswerReply }) => Promise<{ ok: boolean; messages: ChatMessage[]; error?: string }>;
  // The context for the plan, sent with each step (see stepPrompt).
  context?: string | null;
  // The step check setting (Settings → Agent), read when the run starts. Left
  // out means on. False skips the model check (checkStep): a step is done when
  // it reported finished (STEP_RESULT_TOOL) and the check command, if any,
  // passes, so no dispute retry or recovery round follows. It never makes a
  // step done by itself: a step that didn't report finished is never done.
  checkSteps?: boolean;
  setError: (err: string | null) => void;
  setAbort: (c: AbortController | null, kind?: "check") => void;
  modelLoaded: () => Promise<boolean>;
  models: Model[];
  // The folder relative paths and commands start in; null is none. Its check
  // command, if it has one, runs after the plan has changed files.
  workingDir: string | null;
  // The extra files and folders; the working directory is not one of them.
  attachments: Attachment[];
  checkCommands: Record<string, string>;
  attachedPaths: (as: Attachment[]) => string[];
  sessionId: string;
  // For the check: the model's settings, and every tool's definition
  // (it gets the read-only ones; see CHECK_TOOLS).
  modelOptions: ModelOptions;
  toolDefinitions: unknown[];
  // The check's answer tool (the server's step.answerDefinitions.stepCheck),
  // offered to the check's own model call only. Left out: none, and a check
  // without it can't say done (reviewStep).
  checkAnswerDefinitions?: unknown[];
  // Awaited before each step, once the previous step and its check are done.
  // It may wait; false ends the plan, leaving later steps pending.
  gate?: () => Promise<boolean>;
  // Appends messages to the end of the chat. runPlan calls it once, when the
  // run ends, with the closing message that reports the notes the steps held
  // back (see planNotesMessage). Without it the notes stay on the steps'
  // messages and nothing is reported.
  addMessages?: (messages: ChatMessage[]) => void;
}

// Rounds a blocked step gets to fix itself after the dispute retry, before it
// fails. A round may end in a question for the user instead (status waiting).
export const MAX_RECOVERY_ROUNDS = 2;

// Runs the plan's open steps in order, one turn each, and checks every step
// before ticking it off. A step the check still calls unfinished after the
// dispute retry gets recovery rounds (see recoveryPrompt) rather than ending
// the plan: it either gets fixed, asks the user a question and waits, or fails.
export async function runPlan(callbacks: RunPlanCallbacks): Promise<void> {
  const {
    host, connector, model, abort, planRunningRef, setPlanRunning,
    messages, planRef, setStep, reply, setError, setAbort,
    modelLoaded, models, workingDir, attachments, checkCommands, attachedPaths, sessionId, modelOptions, toolDefinitions, gate,
  } = callbacks;
  const checkAnswerDefinitions = callbacks.checkAnswerDefinitions ?? [];

  if (!connector || !model || abort || planRunningRef.current) return;
  planRunningRef.current = true;
  setPlanRunning(true);
  // The plan works with its own messages only: a side question (see
  // shared/harness/asides.ts) is never in a step's history, prompt, files-changed list or
  // check. The runner that owns the session keeps them and puts them back.
  let msgs = withoutAsides(messages);
  // Only this run's messages are reported at its end: a plan that is run again
  // after a pause must not report the earlier run's notes a second time.
  const runStart = msgs.length;
  try {
    for (;;) {
      let steps = planRef.current;
      let i = steps?.findIndex((st) => st.status !== "done") ?? -1;
      if (!steps || i < 0 || steps[i].status === "disputed") break;
      // The gate is asked after the previous step and its check. It resolves
      // false to end the plan (it was stopped). The plan may have changed
      // meanwhile, so the next step is read again.
      if (gate) {
        if (!(await gate())) break;
        steps = planRef.current;
        i = steps?.findIndex((st) => st.status !== "done") ?? -1;
        if (!steps || i < 0 || steps[i].status === "disputed") break;
      }
      const { id, text } = steps[i];
      // A step that stopped partway (isStoppedStep) is picked up where it
      // stopped (pickUpAt), never started over: only Rerun step does that, by
      // sending it back to pending with no note or stop. One that can't be
      // picked up is left as it was, nothing is sent, and the run ends saying
      // to use Rerun step. Read before anything joins the chat or the running
      // patch below clears the stop.
      const stop = readStepStop(steps[i]);
      const pickUp = stop ? pickUpAt(msgs, steps[i]) : -1;
      if (isStoppedStep(steps[i]) && pickUp < 0) {
        setError(cantPickUp(i + 1));
        break;
      }
      // The user's answer to this step's question (see stepPrompt). setStep
      // patches replace the rest, so a patch that leaves the step to run again
      // carries them, or a rerun would lose the answer.
      const keep = steps[i].answer ? { answer: steps[i].answer, asked: steps[i].asked } : {};
      // A picked-up step's history from its latest "Do step N" message is sent
      // as it is, with the stop's note after it, instead of a new "Do step N".
      // The user's messages above join after it, so pickUp still points there.
      setStep(id, { status: "running", ...keep });
      const start = pickUp >= 0 ? pickUp : msgs.length;
      const startedAt = performance.now();
      const took = () => performance.now() - startedAt;
      // Each step starts fresh: the model gets the plan, the
      // files earlier steps changed and this step's own turns, not earlier
      // steps or the planning discussion. With all of it, long plans filled
      // the 64k context every step or two. The session keeps everything, for
      // chatting after the plan.
      const from = start;
      const changed = filesChanged(msgs.filter((m) => m.planStep));
      // Each earlier step's closing reply, whole, for the plan list: a fresh
      // step has not seen it. A step with no reply is left out (stepPrompt says so).
      const results = new Map<number, string>();
      const stepMsgs = msgs.filter((m) => m.planStep);
      steps.slice(0, i).forEach((s, j) => {
        const said = finalMessage(stepMsgs.filter((m) => m.planStep === s.id));
        if (said) results.set(j + 1, said);
      });
      // Once this reply ends, a picked-up step goes on as if it were its first
      // reply: the check command, the check if on, then the usual retries.
      // One that stopped on a full window is summarized first when it still
      // doesn't fit (pickUpFull, see RunTurnConfig).
      let r = stop && pickUp >= 0
        ? await reply(stepStopNote(stop), msgs, { planStep: id, from, retryNote: true, ...(stop.kind === "windowFull" ? { pickUpFull: true } : {}) })
        : await reply(stepPrompt(steps, i, changed, callbacks.context, results), msgs, { planStep: id, from, opensStep: true });
      msgs = r.messages;
      // A step is never skipped (AGENTS.md): it is done only when its own reply
      // reported finished with STEP_RESULT_TOOL (stepResult), and, with the
      // step check on, the check agrees. Words in its text decide nothing. A
      // reply with no report that counts is asked once (stepResultMissingPrompt);
      // still none, and the step is not done and the run stops. A blocked
      // report waits for the user's answer to its question; the run stops.
      // A reply cut off by Stop or Pause, or ended by an error, is never ok
      // (runTurn's turnResult): it reports nothing and goes back to pending below.
      if (r.ok && !stepResult(msgs.slice(start))) {
        r = await reply(stepResultMissingPrompt(), msgs, { planStep: id, from });
        msgs = r.messages;
      }
      if (r.ok) {
        const asked = stepBlockedQuestion(msgs.slice(start));
        if (asked) {
          setStep(id, { status: "waiting", note: asked, ms: took() });
          break;
        }
        if (!stepResult(msgs.slice(start))) {
          setStep(id, { status: "failed", note: NO_RESULT_STEP_NOTE, ms: took(), stopped: { kind: "noResult" } });
          break;
        }
      }
      // Whether the step needed any retry before it passed (a failed command
      // fixed, the dispute retry, a recovery round). Only labels the result.
      let retried = false;
      let failed = r.ok ? await failedCommand(host, msgs.filter((m) => m.planStep), checkCommands, workingDir, attachments, attachedPaths, setError) : null;
      if (failed) {
        retried = true;
        const fixStart = msgs.length;
        r = await reply(commandFailedPrompt(i, failed.command, failed.output), msgs, { planStep: id, from });
        msgs = r.messages;
        // The fix reply may report itself blocked instead: it waits, like any.
        const asked = r.ok ? stepBlockedQuestion(msgs.slice(fixStart)) : null;
        if (asked) {
          setStep(id, { status: "waiting", note: asked, ms: took() });
          break;
        }
        failed = r.ok ? await failedCommand(host, msgs.filter((m) => m.planStep), checkCommands, workingDir, attachments, attachedPaths, setError) : null;
        if (failed) {
          setStep(id, { status: "failed", note: `\`${failed.command}\` still fails: ${commandSummary(failed.output)}`, ms: took(), stopped: commandStop(failed) });
          break;
        }
      }
      // Here an ok reply has reported finished (above). With the step check
      // off, that report (and the check command above) is all there is, so the
      // dispute and recovery below never run; with it on, the check must agree.
      // Checks off alone never makes a step done: `finished` is asked again
      // where the step is marked done.
      const finished = () => stepResult(msgs.slice(start))?.result.finished === true;
      let check = !r.ok ? null : callbacks.checkSteps === false ? { done: finished() } : await checkStep(text, msgs.slice(start), msgs.filter((m) => m.planStep), {
        host, connector, model, setAbort, setError, modelLoaded,
        models, workingDir, attachments, attachedPaths, sessionId, modelOptions, toolDefinitions, checkAnswerDefinitions,
      });
      if (check && !check.done) {
        const missing = check.missing ?? "";
        const retryStart = msgs.length;
        retried = true;
        r = await reply(disputePrompt(i, missing), msgs, { planStep: id, from, answers: "stepDispute" });
        msgs = r.messages;
        // The retry may report the step blocked instead of a verdict: it
        // waits for the user's answer, like any step reply that asks.
        let asked = r.ok ? stepBlockedQuestion(msgs.slice(retryStart)) : null;
        let d = r.ok && !asked ? weighDispute(msgs.slice(retryStart), msgs.slice(start)) : null;
        // No verdict call that counts: asked once more, with the tool still
        // offered. A second miss leaves no verdict, and the check looks again.
        if (d && !d.verdict) {
          r = await reply(verdictMissingPrompt(), msgs, { planStep: id, from, answers: "stepDispute" });
          msgs = r.messages;
          asked = r.ok ? stepBlockedQuestion(msgs.slice(retryStart)) : null;
          d = r.ok && !asked ? weighDispute(msgs.slice(retryStart), msgs.slice(start)) : null;
        }
        if (asked) {
          setStep(id, { status: "waiting", note: asked, ms: took() });
          break;
        }
        // Only "the check was wrong" with nothing changed is a dispute. The two
        // answers are apart: a check that was right, then a fix, is checked
        // again like any change, whatever the step_done_now answer.
        if (d?.verdict && !d.verdict.checkWasRight && !d.changed) {
          // A disputed step waits for the user and records no stop; a dispute
          // that doesn't hold fails on what the check found missing.
          setStep(id, disputeHolds(d)
            ? { status: "disputed", note: disputeNote(missing, d), ms: took() }
            : { status: "failed", note: disputeNote(missing, d), ms: took(), stopped: { kind: "checkMissing", missing } });
          break;
        }
        failed = r.ok ? await failedCommand(host, msgs.filter((m) => m.planStep), checkCommands, workingDir, attachments, attachedPaths, setError) : null;
        if (failed) {
          setStep(id, { status: "failed", note: `\`${failed.command}\` fails: ${commandSummary(failed.output)}`, ms: took(), stopped: commandStop(failed) });
          break;
        }
        check = r.ok ? await checkStep(text, msgs.slice(start), msgs.filter((m) => m.planStep), {
          host, connector, model, setAbort, setError, modelLoaded,
          models, workingDir, attachments, attachedPaths, sessionId, modelOptions, toolDefinitions, checkAnswerDefinitions,
        }) : null;
      }
      // Still not done after the dispute retry: the step is blocked. Recovery
      // rounds, never after a failed reply or an aborted run (check null).
      let asking = false;
      for (let round = 0; check && !check.done && round < MAX_RECOVERY_ROUNDS; round++) {
        const roundStart = msgs.length;
        retried = true;
        // The question tool is offered in this reply only. Its call, alone in
        // its round, is the question; no call is a fix, and the check looks again.
        r = await reply(recoveryPrompt(i, check.missing ?? "", stepOutput(msgs.slice(start))), msgs, { planStep: id, from, answers: "stepRecovery" });
        msgs = r.messages;
        if (!r.ok) {
          check = null;
          break;
        }
        // Either answer tool asks: the recovery question, or a blocked report.
        const question = recoveryQuestion(msgs.slice(roundStart)) ?? stepBlockedQuestion(msgs.slice(roundStart));
        if (question) {
          setStep(id, { status: "waiting", note: question, ms: took() });
          asking = true;
          break;
        }
        failed = await failedCommand(host, msgs.filter((m) => m.planStep), checkCommands, workingDir, attachments, attachedPaths, setError);
        if (failed) {
          setStep(id, { status: "failed", note: `\`${failed.command}\` fails: ${commandSummary(failed.output)}`, ms: took(), stopped: commandStop(failed) });
          asking = true;
          break;
        }
        check = await checkStep(text, msgs.slice(start), msgs.filter((m) => m.planStep), {
          host, connector, model, setAbort, setError, modelLoaded,
          models, workingDir, attachments, attachedPaths, sessionId, modelOptions, toolDefinitions, checkAnswerDefinitions,
        });
      }
      // The step waits for an answer, or failed on a command: the plan stops.
      if (asking) break;
      if (!check) {
        // A reply that ended its reasoning without a tool call or a reply
        // twice (it was asked once to continue; see askAgain in runTurn)
        // fails the step, with the check on or off, and the plan stops.
        if (r.error === REASONING_ENDED_ERROR) {
          setStep(id, { status: "failed", note: REASONING_ENDED_STEP_NOTE, ms: took(), stopped: { kind: "reasoningEnded" } });
          break;
        }
        // !check with r.error is where a step's reply failed or was ended by a
        // hard limit (MAX_TOOL_ROUNDS; the window-full guard ends it before
        // this). Loop detection (ProgressWatch) never ends a reply: it only
        // adds notes and check-ins. The step goes back to "pending" and the
        // plan halts. The error is recorded as the stop (stopForError); a
        // reply that ended with no error (a Stop, a round limit) records none
        // here: the runner records a Stop's own.
        // A step picked up on a full window whose summary failed keeps its
        // windowFull stop, and its note says the summary failed: it is never
        // restarted, and Continue tries the summary again.
        if (stop?.kind === "windowFull" && isPickUpSummaryFailed(r.error)) {
          setStep(id, { status: "pending", note: r.error!.replace(/^Error:\s*/, ""), ...keep, stopped: stop });
          break;
        }
        const stopped = r.error ? stopForError(r.error) : null;
        setStep(id, r.error
          ? { status: "pending", note: `The reply failed: ${failureLine(r.error, connector.name || connector.kind)}`, ...keep, ...(stopped ? { stopped } : {}) }
          : { status: "pending", ...keep });
        break;
      }
      // Done only with the step's own finished report and the check's agreement
      // (or the check off). Nothing else ticks a step off.
      if (check.done && !finished()) {
        setStep(id, { status: "failed", note: NO_RESULT_STEP_NOTE, ms: took(), stopped: { kind: "noResult" } });
        break;
      }
      setStep(id, check.done
        ? { status: "done", outcome: retried ? "addressed" : "passed", ms: took() }
        : { status: "failed", note: checkNote(check), ms: took(), stopped: { kind: "checkMissing", missing: check.missing ?? "" } });
      if (!check.done) break;
    }
  } finally {
    // Whatever way the run ended (done, failed, stopped, paused, thrown), the
    // notes the steps held back are reported together, once.
    try {
      const closing = planNotesMessage(msgs.slice(runStart));
      if (closing) callbacks.addMessages?.([closing]);
    } finally {
      planRunningRef.current = false;
      setPlanRunning(false);
    }
  }
}

// ── checkStep ────────────────────────────────────────────────────────────────

export interface CheckStepDeps {
  host: Host;
  connector: Connector | null;
  model: string;
  setAbort: (c: AbortController | null, kind?: "check") => void;
  setError: (err: string | null) => void;
  modelLoaded: () => Promise<boolean>;
  models: Model[];
  workingDir: string | null;
  attachments: Attachment[];
  attachedPaths: (as: Attachment[]) => string[];
  sessionId: string;
  modelOptions: ModelOptions;
  toolDefinitions: unknown[];
  // The check's answer tool; see RunPlanCallbacks.checkAnswerDefinitions.
  checkAnswerDefinitions?: unknown[];
}

export async function checkStep(
  step: string,
  stepMessages: ChatMessage[],
  planMessages: ChatMessage[],
  deps: CheckStepDeps,
): Promise<Awaited<ReturnType<typeof reviewStep>> | null> {
  const { host, connector, model, setAbort, setError, modelLoaded, models, workingDir, attachments, attachedPaths, sessionId, modelOptions, toolDefinitions } =
    deps;
  if (!connector || !(await modelLoaded())) return null;
  const controller = new AbortController();
  setAbort(controller, "check");
  try {
    const mine = filesChanged(stepMessages);
    const own = await readWhole(host, mine, sessionId, workingDir, attachments, attachedPaths);
    const others = await readWhole(host, filesChanged(planMessages).filter((p) => !mine.includes(p)), sessionId, workingDir, attachments, attachedPaths);
    const room = checkRoom(models.find((m) => m.id === model)?.contextSize);
    // The check's own reads, under the same chat id as readWhole's.
    const read = async (call: ToolCall) => {
      const out = await host.runTool(call, { chatId: `${sessionId}:check`, workingDir, attachments: attachedPaths(attachments) });
      return "result" in out ? out.result : "Error: that isn't attached to this session";
    };
    const tools = toolDefinitions.filter((d) => CHECK_TOOLS.has((d as { function: { name: string } }).function.name));
    return await reviewStep(
      host,
      { connectorId: connector.id, kind: connector.kind, api: connector.api, model, options: modelOptions, room, tools, answer: deps.checkAnswerDefinitions ?? [], read },
      step,
      stepMessages,
      own,
      others,
      controller.signal,
    );
  } catch (e: any) {
    if (!controller.signal.aborted) setError(`Couldn't check the step: ${e.message}`);
    return null;
  } finally {
    setAbort(null);
  }
}
