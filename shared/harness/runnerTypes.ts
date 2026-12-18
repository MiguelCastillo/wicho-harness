// What a runner and its reply share. Types only, so the reply (runnerReply.ts)
// and a runner (the server's, backend/sessions/runners.ts) can both use them without
// either importing the other. No React in this file.

import type { Host } from "./host.ts";
import type { AccessRequest, VerificationResult, VerificationUsage, Approval, AttachmentTarget, Picked, Connector, Model, ModelOptions, PlanStep, Session, ToolContext } from "../types/index.ts";

// What a tool call can wait on the user for, and their answer: allow or deny,
// or, for a path, the files or folders they picked in its place. "plan" is for a
// command approval only: nothing runs, and the model is told to make it a plan.
export type Ask =
  | { needsAccess: AccessRequest }
  | { needsLocation: { description: string; kind: AttachmentTarget["kind"]; canSetWorkingDir?: boolean } }
  | { needsApproval: Approval };
export type Answer = boolean | "plan" | Picked[];

// What a run needs besides the session. Kept by the runner, never saved. The
// connector is the server's list entry (`hasKey`, never the key itself).
export interface RunnerEnv {
  // What the harness needs from the app (see host.ts).
  host: Host;
  connector: Connector | null;
  model: string;
  models: Model[];
  toolContext: ToolContext;
  toolsOn: boolean;
  // The model's settings the run's message carried (see shared/connections).
  modelOptions: ModelOptions;
  // Settings → Llama, "Reasoning effort"; read from the server's preferences
  // when the run starts.
  // Left out means the user chose nothing; the llama connector then uses its
  // default (medium where the model lists it). The saved value is passed on as is.
  reasoningEffort?: string;
  // Check each main-chat reply once it ends (shared/harness/verification.ts),
  // with the session's own connection and model and the read-only tools. Off
  // unless true. A different model for the check would be one more named
  // member here (not built yet).
  verifyAnswers?: boolean;
  // Which verification kind the user chose (Settings → Agent, "Verification loop"),
  // as an id from the server's list. The harness doesn't interpret it: it is
  // stamped as `kind` on the verification result and on the turn's usage record.
  verificationKind?: string;
  // Settings → Agent, "Step check", read when the run starts: whether each plan
  // step gets the model check after its reply (reviewStep in plan.ts). Left out
  // means on, today's behaviour; false skips it, and the step counts as done when
  // its reply ends without an error (the folder's check command still runs).
  checkSteps?: boolean;
  // Settings → Agent, "Smart trimming" (the `smartTrimming` preference), read
  // when the run starts, for chat replies and plan steps alike: on, old tool
  // results and thinking are cut back to notes as the request grows; off, the
  // requests cut nothing. Left out means on.
  smartTrimming?: boolean;
}

// What a reply needs from its runner: the live session, a way to change it,
// and the run's ask and abort handling.
export interface RunnerHandle {
  sessionId: string;
  env: RunnerEnv;
  getSession: () => Session;
  edit: (fn: (s: Session) => Session) => void;
  setError: (err: string | null) => void;
  // `kind` says what the request is: a step's check, or (missing) a reply.
  setAbort: (c: AbortController | null, kind?: "check") => void;
  // Aborted by Stop everything: a tool call in flight is cut short too.
  killSignal?: AbortSignal;
  askUser: (ask: Ask, signal: AbortSignal) => Promise<Answer>;
  // True while runPlan runs; the plan tool reads it (see planFromCall).
  planRunningRef: { current: boolean };
  planRef: { current: PlanStep[] | null };
  // Reads an image file from disk, for base64 encoding in the reply (see
  // runnerReply.ts). Injected by the runner so shared/ can be used by the browser.
  readImage?: (sessionId: string, imageId: string) => Promise<Buffer>;
  // Adds one line to the token usage log for a finished turn (see
  // backend/platform/usageLog.ts). Injected by the server's runner; a handle without it
  // records nothing. It never throws: a log that can't be written is skipped.
  recordUsage?: (rec: TurnUsage) => void | Promise<void>;
  // Writes one line to the server's log (backend/platform/log.ts) for a
  // background event that left a trace but no other mark — a naming ask that
  // bailed, say. Injected by the server's runner; a handle without it (tests,
  // the page) records nothing. Only plain facts go in: never a prompt, a reply
  // or a key.
  logEvent?: (event: string, fields: Record<string, unknown>) => void;
  // Saves the run's copy of the chat now, to the disk for good, and resolves
  // once it is written; rejects if the save failed. Injected by the server's
  // runner; a handle without it (tests, the page) records nothing around calls.
  flush?: () => Promise<void>;
  // Whether a tool call changes anything outside the chat (backend/tools/toolkit.ts
  // effectOf). Injected by the server's runner.
  callEffect?: (name: string, args: string) => "none" | "change";
}

// What one finished turn consumed, summed over its requests to the model.
export interface TurnUsage {
  sessionId: string;
  // The configured provider's name.
  provider: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  // Old tool results left out of the turn's requests, summed over them (a
  // result left out of three requests counts three times: it saved tokens
  // three times), the tokens that saved, and the calls that asked again for
  // one (see shared/harness/toolResults.ts).
  clearedResults: number;
  clearedTokens: number;
  rereads: number;
  // Tool calls that read back thinking the turn's requests left out
  // (read_thinking with a dropped id; shared/harness/toolResults.ts), summed
  // over them the same way. The cost side of dropping the thinking, next to
  // rereads.
  thinkingReads: number;
  // How full the conversation was at the turn's last request, in tokens (the
  // size the cap for compaction is about). Left out when the provider gave none.
  contextTokens?: number;
  // The turn asked for a compaction summary (see shared/harness/compact.ts).
  compaction?: boolean;
  // What kind of turn this was: a chat message, the plan being written, a plan
  // step (a retry of a step counts as one), or a compaction. A side question
  // and a step check write no line, so they have no kind. Missing on records
  // written before it.
  round?: "chat" | "planning" | "step" | "compaction";
  // For a plan step: its place in the plan, from 1. Missing outside a step,
  // and on records written before it.
  step?: number;
  // Tool calls the turn made that repeat one from before the chat's history
  // start: work a compaction's summary didn't carry forward (shared/harness/forgottenCalls.ts).
  forgottenRereads?: number;
  // What the turn's verification consumed (shared/harness/verification.ts),
  // and its verdict. These tokens are already in the totals above; this says
  // which part of them was verification. Left out when no verification ran, it failed or
  // was stopped, the provider gave no counts, and on records written before it.
  // `kind` is the verification kind that ran; missing on older records.
  answerCheck?: VerificationUsage & { verdict: VerificationResult["verdict"]; kind?: string };
}
