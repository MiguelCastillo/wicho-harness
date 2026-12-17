// Shared shape for model tools, kept apart from the registry so tool modules
// can import it without a cycle.

import type { Store } from "../sessions/store.ts";
import type { AnswerReply } from "../../shared/types/tools.ts";

// What a tool call runs with: the saved settings, the chat it came from, its
// working directory (a folder, or null) and the extra files and folders
// attached to it (both already resolved and checked), and the approval the
// user gave for this call, serialized, if any (see ApprovalNeeded).
export interface ToolContext {
  store: Store;
  chatId: string;
  // Where relative paths and run_command start. Null: the chat has none.
  // It's also reachable by tools, but isn't repeated in `attachments`.
  workingDir: string | null;
  attachments: string[];
  approved: string | null;
  // The session's open todos, sent by chat with each call (see backend/work/todos.ts).
  todos: { id: string; summary: string }[];
  // The folder the chat's system prompt names its working directory in: where
  // the chat's own project skills live (see backend/prompt/skills.ts). Null is
  // none, and then the tool reads only the user's skills.
  promptDir?: string | null;
  // The connector and model of the reply this call is part of, for a tool that
  // has to ask a model. Missing when the caller didn't say.
  connectorId?: string;
  model?: string;
  // True only for a call a plan step's reply made, and only when this server
  // is running a step in that chat (stepRunningHere in sessions/runners.ts);
  // set by the tool route, never taken from the body as it is. Missing or
  // false: a chat reply, a side question, a check, or not known.
  inStep?: boolean;
  // Aborted when the caller gives up on the call (Stop everything closes its
  // request): a tool that starts something long, like run_command, stops it.
  signal?: AbortSignal;
  // Plain facts a tool adds about this call for the audit log (an exit code,
  // who approved it). Read by runTool after the call; never put a diff, file
  // contents or a secret in it.
  noted?: Record<string, unknown>;
  // The persona the call is made under, set by runTool for the audit line.
  persona?: string;
}

// The folders and files the tools may reach: the working directory first,
// then the attachments, each once. Only the working directory is where
// relative paths start; everything here is just allowed (see disk.ts).
export const reachableRoots = ({ workingDir, attachments }: Pick<ToolContext, "workingDir" | "attachments">): string[] => [
  ...new Set([...(workingDir ? [workingDir] : []), ...attachments]),
];

export interface ToolSpec {
  name: string;
  // Settings groups tools by this; see GROUPS in tools.ts.
  group: string;
  // Shown in Settings.
  label: string;
  summary: string;
  // OpenAI-style function definition, sent to the model as-is.
  definition: { type: "function"; function: { name: string; description: string; parameters: object } };
  // Optional: what a plan step is sent in its place (the step variant of the
  // tool context, see toolContextAnswer), only where the chat wording is wrong
  // for a step: run_command's longer limit, start_job without when_done.
  // Tools without one give a step their chat definition.
  stepDefinition?: ToolSpec["definition"];
  // Plain text for the model, or (as its second value) a result carrying
  // images: references to images the session's store holds; the turn loop
  // reads their bytes and puts them on the tool message (ToolOutcome.images).
  // `outline`: a short account of the result, saved with it, that stands in
  // for it if the result is later left out of a request (see outline.ts).
  run: (ctx: ToolContext, args: any) => Promise<string | { images?: { id: string; mediaType: string }[]; text?: string; outline?: string }>;
  // Optional: plain facts about a call's arguments for the audit log (a path,
  // a host, a size). Never the contents of a file or a diff. Every call is
  // logged without this; it only adds detail.
  audit?: (args: any) => Record<string, unknown>;
  // Whether a call changes anything outside the chat: "none" is safe to repeat
  // (reads, searches, fetches); "change" must be recorded before it starts so a
  // crash can tell whether it may have run. May depend on the arguments.
  // Required, so a new tool has to decide.
  effect: ToolEffect | ((args: any) => ToolEffect);
  // Optional: a call that works ends the reply after its round, as a note
  // does (a restart, say, after which the model must not go on). An error
  // result never ends it. Passed on as ToolOutcome.endsReply.
  endsReply?: boolean;
  // Optional: marks an answer tool, offered only in the one kind of plan-step
  // reply it answers (AnswerReply) instead of every chat and step request.
  // Such a tool is how the plan runner reads a decision, not a user's choice:
  // it is left out of the request's tool list, Settings' list and the
  // "turned off" note, and the step's reply of that kind adds it itself.
  onlyIn?: AnswerReply;
}

export type ToolEffect = "none" | "change";

// The effect of one call of a tool. A function that throws or answers
// something odd counts as "change": the cautious answer.
export function effectOf(spec: Pick<ToolSpec, "effect">, args: any): ToolEffect {
  try {
    const e = typeof spec.effect === "function" ? spec.effect(args) : spec.effect;
    return e === "none" ? "none" : "change";
  } catch {
    return "change";
  }
}

// Adds plain facts to the call's audit line (see ToolContext.noted). Does
// nothing when the call isn't audited, so a tool can call it freely.
export function note(ctx: ToolContext, facts: Record<string, unknown>): void {
  if (ctx.noted) Object.assign(ctx.noted, facts);
}

const clip = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n)}…` : s);

// A command, a path or a search as an audit fact: clipped, and "" for a
// value that isn't text.
export const textFact = (v: unknown, n?: number): string => (typeof v === "string" ? clip(v.trim(), n) : "");

// A URL as an audit fact: the host and the address without its query and
// fragment, which can carry tokens. Null when it isn't a URL.
export function urlFacts(v: unknown): { host: string; url: string } | null {
  try {
    const u = new URL(String(v ?? "").trim());
    return { host: u.host, url: clip(`${u.origin}${u.pathname}`) };
  } catch {
    return null;
  }
}

// Errors the model should see as the tool's result, so it can correct itself.
export class ToolError extends Error {}

// A file or folder a chat could attach; see resolveAttachment in disk.ts.
export interface AttachmentTarget {
  path: string;
  kind: "file" | "folder";
}

// A path the model asked for outside the chat's attachments. kind is null
// when nothing exists there: the model guessed, and the user can point it to
// the right file or folder instead.
export interface AccessRequest {
  path: string;
  kind: AttachmentTarget["kind"] | null;
}

// Thrown when the model asks for a path outside the chat's attachments. Chat
// asks the user, who can allow it (the call runs again), pick the right file
// or folder instead, or deny it.
export class AccessNeeded extends Error {
  readonly target: AccessRequest;
  constructor(target: AccessRequest) {
    super(`${target.path} isn't attached to this chat`);
    this.target = target;
  }
}

// Thrown by locate_path: the model knows what the user means ("the wicho
// project") but not where it is. Chat asks the user to pick it; the call
// never runs on the server.
export class LocateNeeded extends Error {
  readonly request: { description: string; kind: AttachmentTarget["kind"] };
  constructor(request: { description: string; kind: AttachmentTarget["kind"] }) {
    super(`The user needs to locate ${request.description}`);
    this.request = request;
  }
}

// What a tool wants to do that the user must approve first, as they see it:
// a change to a file, a shell command, or a git worktree being removed
// (which also changes the repo's own .git). Making a worktree needs no
// approval: turning the Worktrees tools on allows it.
export type Approval =
  | {
      type: "change";
      path: string;
      action: "create" | "overwrite" | "edit";
      // Unified diff hunks, without the file header.
      diff: string;
      reason?: string;
    }
  // readOnly: the model's own claim that the command only looks (absent when it said nothing).
  // background: set by start_job, whose command keeps running after the call returns.
  | { type: "command"; command: string; cwd: string; reason?: string; readOnly?: boolean; background?: true }
  | { type: "worktree"; action: "remove"; repo: string; branch: string; path: string; reason?: string };

const REASON_MAX = 200;

// The model's own words on why a call needs approval, from a tool call's
// arguments: trimmed and clipped, or undefined when missing or blank. Callers
// add it to the Approval only when defined, so the same arguments always give
// the same Approval (requireApproval compares them serialized).
export function reasonOf(args: unknown): string | undefined {
  const raw = args && typeof args === "object" ? (args as { reason?: unknown }).reason : undefined;
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (!text) return undefined;
  return text.length > REASON_MAX ? text.slice(0, REASON_MAX).trimEnd() : text;
}

// Thrown until the user approves. Chat runs the call again with the approval
// it showed, serialized, in ToolContext.approved.
export class ApprovalNeeded extends Error {
  readonly approval: Approval;
  constructor(approval: Approval) {
    super("This needs the user's approval");
    this.approval = approval;
  }
}

// Returns only if the user approved exactly this: if what the call would do
// now differs from what they saw (say, the file changed since the preview),
// they're asked again.
export function requireApproval(ctx: ToolContext, approval: Approval) {
  if (ctx.approved !== JSON.stringify(approval)) throw new ApprovalNeeded(approval);
}

export const fn = (name: string, description: string, parameters: object): ToolSpec["definition"] => ({
  type: "function",
  function: { name, description, parameters },
});
