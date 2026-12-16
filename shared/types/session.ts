// A saved chat and the plan, todo and thread types it holds. Types only: no code here.

import type { ChatMessage, ImageRef, Usage, EndKind } from "./chat.ts";
import type { ModelOptions } from "./model.ts";
import type { ProjectInstructionsFixed, Attachment } from "./tools.ts";

// How a plan step keeps its own requests under the model's window (the
// `stepContext` preference, read when a run starts). "trim": old tool results
// and thinking are cut back to notes, as chats do. "compact": the step's
// history is summarised in place instead, and the saved chat keeps every message.
export type StepContext = "trim" | "compact";

export interface Session {
  id: string;
  title: string;
  model: string;
  // The connection this chat talks to (a Connector's id). Chats saved before
  // connections were chosen per chat don't have it; chat then uses the
  // last-used connection. A saved id may name a connection since deleted.
  connectorId?: string;
  messages: ChatMessage[];
  // Text typed but not sent yet, kept on the server so any device can pick it
  // up. Only a session with no messages holds one. Missing: none (""); older
  // chats don't have it.
  draft?: string;
  contextStart: number;
  // The extra files and folders the model may read. The working directory is
  // not one of them: it is `workingDir`.
  attachments: Attachment[];
  // The folder relative paths and commands start in: part of the chat's
  // environment, not an attachment. null is none. A chat saved before this
  // field has it undefined; the server converts it when it reads the chat
  // (see convertWorkingDir in backend/sessions/sessionFile.ts).
  workingDir?: string | null;
  usage: Usage | null;
  // Failure of the last reply; see Chat.tsx. Older saved chats don't have it.
  failed: string | null;
  // Why the last run was cut short (see shared/harness/runEnd.ts), saved apart from
  // `failed` so a reload or another device shows the same line. Older chats don't have it.
  endedBy?: EndKind | null;
  // The task's steps from create_plan; see Plan.tsx. Older saved chats don't have it.
  plan: PlanStep[] | null;
  // A change to the plan the model suggested, waiting for the user to accept
  // it: outside a run, or while the plan runs (then the plan itself is never
  // changed). A newer proposal replaces an older one. Older saved chats don't
  // have it.
  planProposal?: PlanStep[] | null;
  // Why and by which step the proposal was made; set together with
  // planProposal. Older saved chats don't have it.
  planProposalNote?: PlanProposalNote | null;
  // Context the model wrote alongside the plan (e.g. requirements, notes),
  // kept when the plan is approved and moved into pastPlans when archived.
  planContext?: string | null;
  // One short sentence the model wrote about what the plan does, shown at the
  // top of the plan card; archived with the plan. Older saved chats don't have it.
  planSummary?: string | null;
  // Where `plan` shows: the id of the create_plan call that wrote it, or
  // "at:N", after the chat's first N messages: a clone, a plan from a chat
  // saved before this field, or one whose turn was compacted away ("at:0").
  planAnchor?: string | null;
  // Names the plan, so a thread note in another session can point at it (see
  // PlanThread). Set when the plan moves into a thread; a plan written in a
  // chat has none. Archived with the plan (PastPlan), and gone from here then.
  planId?: string | null;
  // Finished plans, each left where it was written when a new one came.
  pastPlans?: PastPlan[];
  // The working directory the system prompt names, fixed at the session's
  // first message so the system prompt never changes (see Chat.tsx). Missing
  // until then, and in older chats.
  promptDir?: string | null;
  // The persona's name (see backend/prompt/personas.ts), never a copy of its text.
  // Chosen on the empty chat, or set from the default at the first reply, and
  // fixed once the first message is sent (see shared/state/persona.ts). Missing until
  // then, and in older chats, which use the default.
  persona?: string;
  // Where the cut of old tool results stood after the last turn, and when the
  // chat's last request went out (shared/harness/toolResults.ts). Missing until a chat
  // is long; a compaction moves contextStart, so the saved `from` no longer
  // matches and the cut starts afresh.
  toolResultCut?: CutState;
  // The persona's text as the system prompt has it: fixed at the first reply
  // and again after a compaction (which resets it, like promptDir), so editing
  // the file never changes a running chat's prompt. Missing until then.
  personaText?: string;
  // The project's instructions as the prompt has them, fixed like personaText:
  // null once fixed with no file; missing until the first reply.
  projectInstructions?: ProjectInstructionsFixed | null;
  // The name the model gave the session on its first reply (if any).
  // The user can override it with a rename. Displayed title is userName,
  // else modelName, else title (first message). Never overwritten by save.
  modelName?: string | null;
  userName?: string | null;
  // The group the sessions panel lists this session under (top-level sessions;
  // a nested one follows its parent). Set by the user; the server owns it, so a
  // save never changes it. Null or missing: not in a group.
  group?: string | null;
  // Things to come back to, from add_todo; see shared/harness/todos.ts. Older saved chats don't have it.
  todos?: Todo[];
  // The session this one is nested under (its direct parent). The panel shows
  // one level only: see buildSessionTree in sessionTree.ts. Older saved chats don't have it.
  parentId?: string | null;
  // Plans this session moved into their own nested sessions, each shown as a
  // note where the plan was. Older saved chats don't have it.
  threads?: PlanThread[];
  // Commands this session started in the background, oldest first (see
  // backend/work/jobs.ts). The server owns them, like the queue: a save never
  // changes them. Older saved chats don't have it.
  jobs?: BackgroundJob[];
  // Approvals given for the rest of this session (see AutoApprove).
  autoApprove?: AutoApprove;
  // The title until the model names the session (e.g. a plan's summary for a
  // thread's first message). Older saved chats don't have it.
  titleHint?: string | null;
  // The plan came from the parent session and has not run yet: Run runs it
  // here instead of moving it again. Cleared when the run starts.
  planMovedIn?: boolean;
  // How many times the server has written this session. Only the server sets
  // it: it is read with the session, and saveSession sends back the one this
  // page loaded (see knownRevision). Older saved chats don't have it.
  revision?: number;
  // The server's record of a plan running in this session now. Read only: a
  // save never sends it. Missing when nothing runs.
  run?: { status: string; startedAt: number };
  // Who holds the floor, while a run is live (read only, like `run`).
  holder?: { port: number; mine: boolean };
  // What the server lets the page offer for this chat (read only). Missing from
  // an older server: then nothing is offered.
  actions?: string[];
  // Folders of the chat that are gone or can't be read, as the server found
  // them (read only). Missing from an older server: then nothing is said.
  folderProblems?: FolderProblem[];
  // Messages sent while a reply was running, waiting to be sent in order (at
  // most MAX_QUEUE). The server owns them, like the names: a save never changes
  // them, and a nested session starts with none. Older saved chats don't have it.
  queue?: QueuedMessage[];
  // The queue is waiting for the user: the reply before it was stopped or failed,
  // or the server restarted. Nothing in it is sent until Send next or Clear queue.
  queuePaused?: boolean;
}

// A saved chat: everything needed to reopen it where it was left.
// What the user chose to approve for the rest of a session without being asked
// again (see shared/state/autoApprove.ts). Missing or empty: everything asks.
export interface AutoApprove {
  // Every file change.
  changes?: boolean;
  // Every command.
  commands?: boolean;
}

export type AutoKind = keyof AutoApprove;

// A working or attached folder the server found gone or unreadable (see backend/sessions/folderProblems.ts).
export interface FolderProblem {
  item: "workingDir" | "attachments";
  path: string;
  why: "missing" | "not a folder" | "can't be read";
}

// A message waiting in a session's queue, with what it needs to be sent later
// the way it was typed: the connection, model and switches the page had then.
export interface QueuedMessage {
  id: string;
  text: string;
  options: {
    connectorId?: string;
    model: string;
    toolsOn: boolean;
    // The model's settings when it was typed (see shared/connections).
    modelOptions: ModelOptions;
    planning?: boolean;
  };
  images?: ImageRef[];
  // The message this one answers, if it was sent as a reply to one.
  replyTo?: string;
  // When it was queued (ms since 1970).
  queuedAt: number;
}

// One row in the sessions panel.
export interface SessionSummary {
  id: string;
  title: string;
  updatedAt: number;
  modelName?: string | null;
  userName?: string | null;
  group?: string | null;
  // The start of the unsent text of a session with no messages yet; non-empty
  // means the list shows it as a draft. Null or missing: a normal chat.
  draft?: string | null;
  // The session's open todos, without descriptions; see openTodoList in backend/sessions/sessions.ts.
  todos?: { id: string; summary: string }[];
  // The session this one is nested under (its direct parent, any session). The
  // panel shows one level only; see buildSessionTree in sessionTree.ts. Null,
  // missing, or a parent that no longer exists: top level.
  parentId?: string | null;
}

// A plan that runs in its own nested session; see planThread.ts.
export interface PlanThread {
  // The nested session the plan runs in.
  sessionId: string;
  // The plan's summary at the time it moved (or its first step).
  summary: string;
  // Where the note shows: the plan's anchor in the parent (see planAnchor).
  anchor: string | null;
  // The plan the note is about, inside that session (its planId). Today a
  // thread holds one plan; this lets a thread hold several later, with each
  // note pointing at its own. Missing on notes made before it.
  planId?: string;
  // How the thread's last run ended, written by the server when the run ends
  // (see backend/work/threadReport.ts). Missing until a run has ended, and on notes
  // made before it; then the note works it out from the thread's saved plan.
  status?: ThreadOutcome;
  // What the model that ran the plan said about it, one or two sentences, and
  // when. Missing until it has written one (or while the next run is going).
  report?: { text: string; at: number };
}

// A command running, or once run, in the background for a session. Its output
// is in the session's folder, jobs/<id>.log.
export interface BackgroundJob {
  // Short, unique within the session.
  id: string;
  command: string;
  // The folder it runs in.
  cwd: string;
  // "done": it ended by itself (exitCode, or signal if one ended it);
  // "stopped": it was stopped on request; "lost": its process is gone and
  // left no word of how it ended.
  status: BackgroundJobStatus;
  exitCode: number | null;
  signal: string | null;
  startedAt: number;
  // Null while it runs.
  endedAt: number | null;
  // The server that watches it: the one that started it, or the one that took
  // it over since (`takenOver`). Its id (fresh at each start-up) and process id.
  owner: { serverId: string; pid: number };
  // The last time a server that owned it handed it over as it shut down,
  // still running: that server's id and when. While `serverId` is the
  // owner's, it waits for the next server to take it over. Missing when no
  // server has handed it over.
  handedOver?: { serverId: string; at: number };
  // The last time a server took it over (after a handover, or after its owner
  // was gone): the owner it took it from and when. Missing when it never
  // changed owner.
  takenOver?: { from: string; at: number };
  // The job's own process, as started: the shell's process id, its process
  // group (the shell leads its own, so it is the same number) and its start
  // time as the OS reports it (see backend/io/processInfo.ts), null when the
  // OS couldn't say, e.g. it had already ended. A pid alive with another start
  // time is a different process. Missing on jobs recorded before it.
  process?: { pid: number; pgid: number; osStartTime: string | null };
  // The server that started it, as it was then; unlike `owner`, never
  // changes. `version` is package.json's, `commit` the short git hash it
  // runs (null when not known), `checkout` the folder its code came from.
  // Missing on jobs recorded before it.
  startedBy?: JobServer;
  // Where it was started: the session, the session it is nested under (the
  // chat a plan thread came from), and the plan step running then, if any.
  // Missing on jobs recorded before it.
  origin?: JobOrigin;
  // What the model said it would do once the job ends (start_job's
  // `when_done`), short plain text, at most the whenDoneChars job setting.
  // Missing when it gave none, and on jobs recorded before it.
  whenDone?: string;
  // The last lines of its output when it ended, for the chat update that says
  // so (see jobsUpdate in shared/harness/jobNotes.ts). Missing while it runs,
  // and when it printed nothing.
  tail?: string;
  // Where its note shows in the chat once it has ended: "at:N", before the
  // first message from N on (see Session.planAnchor). Missing while it runs.
  anchor?: string;
}

export type BackgroundJobStatus = "running" | "done" | "stopped" | "lost";

export interface JobServer {
  serverId: string;
  pid: number;
  // 0 if the server hadn't said which port it listens on.
  port: number;
  hostname: string;
  version: string | null;
  commit: string | null;
  checkout: string;
}

export interface JobOrigin {
  sessionId: string;
  parentId?: string;
  // The plan (its planId, when it has one) and the step that was running, by
  // id and number from 1.
  planId?: string;
  stepId?: string;
  stepNumber?: number;
}

// One job in the server-wide list of every chat's jobs (the data folder's
// jobs.json, see backend/work/jobRegistry.ts): the job's record without its
// chat-only parts (`tail`, `anchor`), with the session it belongs to and when
// the entry last changed. Only jobs recorded with their start details are listed.
export interface JobRegistryEntry extends Omit<BackgroundJob, "tail" | "anchor" | "process" | "startedBy" | "origin"> {
  sessionId: string;
  process: NonNullable<BackgroundJob["process"]>;
  startedBy: JobServer;
  origin: JobOrigin;
  updatedAt: number;
}

// How a thread's run ended: every step done, every step done but files in the
// thread's worktree not committed, a step failed, or none of these. Notes saved
// before "uncommitted" existed keep "failed" for that case.
export type ThreadOutcome = "done" | "uncommitted" | "failed" | "unfinished";

export interface Todo {
  id: string;
  // One line the model wrote (under 80 characters).
  summary: string;
  // The detail, in the user's words; may be empty.
  description: string;
  // The model's notes from when it was added: what a new thread needs from
  // the conversation. May be empty.
  context: string;
  status: "open" | "done";
  createdAt: number;
}

// What goes with a proposed plan change.
export interface PlanProposalNote {
  // The model's own text in the round that made the proposal. May be empty.
  reason: string;
  // The id of the plan step that was running then; null outside a plan step.
  stepId: string | null;
}

export interface PastPlan {
  steps: PlanStep[];
  anchor: string | null;
  // Context the model wrote alongside this plan, kept when archived.
  context?: string | null;
  // The plan's one-sentence summary, kept when archived.
  summary?: string | null;
  // The plan's id (Session.planId), kept when archived, so a note can still find it.
  planId?: string;
}

// One step of a plan. The model writes the text and a summary; chat sets the
// status as it runs and checks each step.
export interface PlanStep {
  // Stays the same when the step is edited or rerun; its messages carry it.
  id: string;
  // The instruction for the model.
  text: string;
  // A short to-do line for the user (at most 80 characters). Plans from
  // before summaries don't have it; see stepLine in agent/plan.ts.
  summary?: string;
  // "disputed": the check said it isn't done, the model showed it is (see
  // Plan.tsx, weighDispute), and the user decides.
  // "waiting": the step is blocked and the model asked the user a question
  // (the note); the user's answer goes in `answer` and the step reruns.
  status: "pending" | "running" | "done" | "failed" | "disputed" | "waiting";
  // Why a check failed or the step stopped, shown under the step. While
  // waiting, it is the question.
  note?: string;
  // How a done step passed: "passed" the first time, or "addressed" after the
  // model fixed what a check found. Absent on old plans and on steps the user
  // marked done.
  outcome?: "passed" | "addressed";
  // The user's answer to a waiting step's question, and the question it
  // answers. stepPrompt passes both on when the step reruns.
  answer?: string;
  asked?: string;
  // An earlier step was rerun after this one was done, so it may be out of date.
  stale?: boolean;
  // How long the step took, from its "Do step" message until its check finished,
  // the retry included. Rerunning a step replaces its time.
  ms?: number;
  // How the step stopped, when it stopped without finishing (failed, or back
  // to pending). Read it with readStepStop (shared/harness/stepStop.ts): a
  // kind it doesn't know reads as none. Any later patch of the step (running
  // again, Rerun step) leaves it out, so it never outlives its stop.
  stopped?: StepStop;
}

// How a step stopped. Kinds are listed in STEP_STOP_KINDS
// (shared/harness/stepStop.ts); a new kind is a new entry in both.
export type StepStop =
  // The reply ended in a reasoning block, with no tool call and no reply.
  | { kind: "reasoningEnded" }
  // An error between the app and the model server cut the reply off.
  | { kind: "modelError"; message: string }
  // What the step would send no longer fit the model's context window.
  | { kind: "windowFull" }
  // The app restarted (or its server died) while the step ran.
  | { kind: "appRestarted" }
  // The user pressed Stop (Pause) while the step ran.
  | { kind: "userStopped" }
  // The folder's check command still failed: the command and the first lines it printed.
  | { kind: "checkCommand"; command: string; output: string }
  // The model check still said the step isn't done, and what is missing.
  | { kind: "checkMissing"; missing: string };

// Where the session's work lives: one row per worktree in its folder, from git.
export interface WorktreeStatus {
  name: string;
  branch: string | null;
  uncommitted: number;
  unmerged: number | null;
  base: string | null;
  lastCommit?: string | null;
  merged?: boolean;
}

// Where the cut stood after a chat's last turn, saved with the chat: how many
// of the oldest tool results were left out, counted from `from` (the chat's
// contextStart then; a compaction moves contextStart, so a saved state with the
// old `from` is not used and the cut starts afresh), and when its last request
// went out. `unit` says what `count` counts: left out (as in every state saved
// before it existed), tool results; "items", results and the reasoning sent
// back with them (CutItems in shared/harness/toolResults.ts). A state in the
// other unit is read as no saved count, never converted.
export type CutState = { from: number; count: number; lastRequestAt: number; unit?: "items" };
