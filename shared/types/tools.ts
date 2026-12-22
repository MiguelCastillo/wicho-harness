// What a tool call carries and answers with, and what the user approves.
// Types only: no code here.

// A path the model asked for outside the chat's attachments. kind is null
// when nothing exists there, so the user can point to the right one instead.
export interface AccessRequest {
  path: string;
  kind: AttachmentTarget["kind"] | null;
}

export type Approval =
  | {
      type: "change";
      path: string;
      action: "create" | "overwrite" | "edit";
      // Unified diff hunks.
      diff: string;
      // Why the model needs this, in its own words (may be missing).
      reason?: string;
    }
  // readOnly: the model's own claim that the command only looks (absent when it said nothing).
  // dangerous: a mark that a command always asks. The server sets it from the
  // project's permissions rules: a command matching an ask rule carries the
  // rule (its label and reason) as the mark (askUser in
  // backend/sessions/runners.ts). A mark that arrives from elsewhere (an
  // older session, a hand-built approval) means "always asks" too, and the
  // page only draws it.
  // background: set by start_job, whose command keeps running after the call returns.
  | { type: "command"; command: string; cwd: string; reason?: string; readOnly?: boolean; background?: true; dangerous?: DangerousMatch[] }
  | { type: "worktree"; action: "remove"; repo: string; branch: string; path: string; reason?: string };

// Something a tool wants to do that the user approves first: a change to a
// file, a shell command, or a git worktree being removed (making one needs no
// approval).
// One mark on a command approval that means "always asks" (see `dangerous` above).
export type DangerousMatch = { id: string; label: string; description: string };

// Text for the model, a path outside the attachments that the user must allow
// before the call can run, or something the user must approve.
// needsLocation: the model asked (locate_path) for a file or folder the user
// named without a path; the user picks it.
export type ToolOutcome =
  | {
      result: string;
      // Images the tool saved for the model to see (a screenshot, e.g. from
      // inspect_page): references to files in the session's image store. The
      // turn loop reads their bytes per request and puts them on the tool
      // message; the base64 data is never saved into the session.
      images?: { id: string; mediaType: string }[];
      // A short account of the result, made by the tool, kept on the tool
      // message. It is printed in the note that replaces the result when the
      // result is left out of a request (llama.cpp); never read for meaning.
      outline?: string;
      // Set by the server when the tool's spec says a call that worked ends
      // the reply (ToolSpec.endsReply). The turn loop ends the reply after
      // this round, as a note does; it never decides this from the tool's name.
      endsReply?: boolean;
    }
  | { needsAccess: AccessRequest }
  | { needsLocation: { description: string; kind: AttachmentTarget["kind"]; canSetWorkingDir?: boolean } }
  | { needsApproval: Approval };

export interface ToolCallContext {
  // The chat the call is for; the server tracks which files it has read.
  chatId: string;
  // The folder relative paths and commands start in; null is none.
  workingDir: string | null;
  // The extra files and folders; the working directory is not one of them.
  attachments: string[];
  // What the user allowed; the server goes ahead only if the call would
  // still do exactly that.
  approved?: Approval;
  // The session's open todos, for list_todos and complete_todo (the server
  // can't see the session; see backend/work/todos.ts).
  todos?: { id: string; summary: string }[];
  // The working directory the session's system prompt names: where the
  // session's own project skills live (see backend/prompt/skills.ts). Left
  // out or null is none, and then a skill is looked for only in the user's
  // skills folder.
  promptDir?: string | null;
  // The connector and model the reply runs on, for a tool that has to ask a model
  // (summarize_plan_results; see backend/work/threads.ts).
  connectorId?: string;
  model?: string;
  // Set by the turn loop on a plan step's own calls (RunTurnConfig.planStep),
  // left out on any other. Only a claim: the server believes it only while it
  // is running a step in that chat itself (ToolContext.inStep in
  // backend/tools/toolkit.ts), so a caller can't make a chat call a step's.
  planStep?: boolean;
}

export interface ToolContext {
  // Definitions of every tool, for the model, including ones that are off.
  definitions: unknown[];
  // Guidance for the tools, to send as the system message.
  systemPrompt: string | null;
  // The tools that are on.
  offered: string[];
  // The name of the persona the prompt was built for: the one asked for, or the
  // default when none was. Missing from a server that predates personas.
  persona?: string;
  // The persona text the prompt was built with. The chat fixes it at its first reply.
  personaText?: string;
  // The project's instructions the prompt was built with (null: none). The
  // chat fixes it at its first reply. Missing from an older server.
  projectInstructions?: ProjectInstructionsFixed | null;
  // What's attached and what's off, for a ChatMessage's `update`.
  update: string;
  // The working directory's check command, by folder; empty if it has none.
  checkCommands: Record<string, string>;
  // What a plan step's request carries instead of `definitions` and
  // `systemPrompt`: no create_plan, and no text about it. Only when the
  // caller asked for it (forSteps in getToolContext).
  // `answerDefinitions` are the answer tools: each is added to `definitions`
  // for the one kind of reply it answers (AnswerReply), and offered nowhere
  // else. Missing from an older server, which offers none.
  step?: { definitions: unknown[]; systemPrompt: string | null; answerDefinitions?: Partial<Record<StepAnswerReply, unknown[]>> };
  // The chat's own answer tools, for the one turn of a chat reply each
  // answers (ChatAnswerReply), and offered nowhere else. Missing from an
  // older server, which offers none.
  answerDefinitions?: Partial<Record<ChatAnswerReply, unknown[]>>;
}

// The plan-step replies whose answer decides what the plan runner does next,
// given as a tool call with fixed fields instead of words read from the text.
// "stepDispute": the reply to a failed step check (disputePrompt), answered
// with the step verdict tool. "stepCheck": the step check's own model call
// (reviewStep), answered with the step check tool. "stepRecovery": a recovery
// reply (recoveryPrompt), which may ask the user with the step question tool;
// most just fix things and call nothing. "stepResult": every reply of a plan
// step (not the check's), which says it finished or is blocked with a
// question by the step result tool. Unlike the others it is never asked for
// with `answers`: runnerReply adds it to every plan step request.
export type StepAnswerReply = "stepDispute" | "stepCheck" | "stepRecovery" | "stepResult";
// The chat-reply turns answered the same way. "planSteps": the turn inside a
// create_plan call that asks for the plan's steps after the handoff summary,
// answered with the plan steps tool.
export type ChatAnswerReply = "planSteps";
export type AnswerReply = StepAnswerReply | ChatAnswerReply;

// The definitions and system prompt are the same in every chat; see
// toolsSystemPrompt in backend/tools/tools.ts.
// The project's instructions file as the system prompt has it.
export interface ProjectInstructionsFixed {
  file: string;
  text: string;
}

// A file or folder attached to one chat. Only the disk tools in that chat can
// read it; the server re-checks every path on each call.
export interface Attachment extends AttachmentTarget {
  // "manual": attached with the paperclip. "request": the model asked for it
  // and the user allowed it.
  source: "manual" | "request";
}

// A file or folder that can be attached to a chat, as the server resolved it.
export interface AttachmentTarget {
  path: string;
  kind: "file" | "folder";
}

// A folder or file the user chose to answer a prompt. `asWorkingDir`: the user
// ticked "Make it the working directory", so a folder is set as the chat's
// working directory instead of being attached.
export type Picked = AttachmentTarget & { asWorkingDir?: boolean };
