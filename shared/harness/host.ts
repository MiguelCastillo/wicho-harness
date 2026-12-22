// Everything the harness needs from the app around it, as one plain object.
//
// The harness (this folder) imports nothing from the page, the server or the
// rest of shared/ except shared/types. What it must do that only the app can
// do (ask the model, run a tool, make an id) is a member of Host, and the
// app builds one and hands it in: the server's is backend/sessions/harnessHost.ts.
// A different harness is swapped in by giving it the same Host.
//
// How the host reaches the harness:
//   - runTurn and runPlan: `host` in their callbacks (RunTurnCallbacks, RunPlanCallbacks).
//   - makeReply and modelLoaded: `host` in the runner's environment (RunnerEnv).
//   - reviewStep, askForSessionName, askForReport, planFromCall, planToThread:
//     the first argument; each asks only for the members it uses (a Pick).
//
// Saving and reading messages and reporting progress are not here: they are the
// callbacks the runner already hands in (RunTurnCallbacks, RunPlanCallbacks,
// RunnerHandle). Audit lines are written by the app around the tools, never by
// the harness, so there is no audit member; add one here when a harness needs it.

import type { ChatReply, ChatRequest, Kind, Model, Purpose, Session, StreamDelta, ToolCall, ToolCallContext, ToolOutcome } from "../types/index.ts";

export interface Host {
  // Sends one request to the model and streams its reply; resolves with the
  // whole reply once the stream ends.
  streamChat(req: ChatRequest, onDelta: (d: StreamDelta) => void, signal: AbortSignal): Promise<ChatReply>;
  // What the model can do (can it read images, …): the connection's own ask,
  // asked by the app. `undefined` is no answer, and never counts as yes.
  capabilities?(connectorId: string, model: string, kind: Kind): Promise<{ images?: boolean } | undefined>;
  // Whether the connection of this kind leaves old tool results out itself
  // (llama.cpp) rather than asking the server to (Claude). Missing, or no answer,
  // counts as no, so the fixed window applies.
  clearsToolResultsHere?(kind?: Kind): boolean;
  // How earlier thinking goes back in this model's requests: the connection's
  // own answer (its thinkingBack), asked by the app with the model's
  // capabilities and the request's purpose, the same answer the request is
  // built with. The harness reads only `form`: "plain" puts a reply's thinking
  // in the size budget with the tool results (cutItemsFor in toolResults.ts).
  // Missing, or no answer, counts as results alone.
  thinkingBack?(connectorId: string, model: string, kind: Kind, purpose: Purpose): Promise<{ form: "none" | "plain" | "signed" } | undefined>;
  // The text that asks for a compaction summary (the server reads it from
  // prompts/compaction-instructions.md each time). Used by a reply that
  // compacts inside itself (compact.ts); missing, or one that throws, makes
  // that compaction fail, and the reply stops with the window-full failure.
  compactInstruction?(): Promise<string>;
  // The text that asks for a plan's handoff summary (the server reads it from
  // prompts/plan-handoff-instructions.md each time), sent as a conversation
  // message right after a plan is saved. Missing, or one that throws, makes
  // the handoff fail; the plan keeps the model's own context and says why.
  handoffInstruction?(): Promise<string>;
  // The text that asks for a plan's steps (the server reads it from
  // prompts/plan-steps-instructions.md each time), sent as a conversation
  // message after the handoff summary, inside the one plan call, with the
  // step-writing answer tool offered in that turn only. Missing, or one that
  // throws, means no steps can be asked for: the plan call fails and nothing
  // is saved.
  planStepsInstruction?(): Promise<string>;
  // After a compaction inside a reply the model no longer sees the files it
  // read before it: the app forgets those reads for the session, so a change
  // to one needs a fresh read (the chat's own compaction does the same).
  // Missing: nothing is forgotten.
  forgetReads?(sessionId: string): void;
  // Marks the session's background jobs whose server is gone as lost, in the
  // session, so the reply's chat update can say they ended (jobNotes.ts).
  // Missing, or one that throws: the update reports the jobs as they stand.
  settleJobs?(sessionId: string): Promise<void>;
  // Runs one tool call, with the approvals and limits the app applies.
  runTool(call: ToolCall, context: ToolCallContext, signal?: AbortSignal): Promise<ToolOutcome>;
  // Runs the working directory's check command; `folder` must be `workingDir`.
  runCheckCommand(
    workingDir: string | null,
    attachments: string[],
    folder: string,
  ): Promise<{ command: string; passed: boolean; output: string }>;
  // The models a server lists, with their status; `kind` says which vendor's
  // module reads the entries.
  listModels(connectorId: string, kind: Kind): Promise<Model[]>;
  // A new random id.
  newId(): string;
  // A new empty session nested under `parent`, with the parent's environment.
  nestedSessionFrom(
    parent: Pick<Session, "id" | "connectorId" | "attachments" | "workingDir" | "persona"> & { model?: string },
    id: string,
  ): Session;
  // Records the persona a first reply was built for when none was chosen.
  withFrozenPersona<T extends { persona?: string }>(session: T, name: string | undefined): T;
}
