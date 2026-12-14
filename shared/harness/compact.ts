// Compaction: when a chat is nearly full, the model writes a summary of the
// conversation so far, and from then on it is sent that summary instead of the
// older messages. Nothing is deleted: every message stays in the saved chat and
// on screen, and the chat's history start (Session.contextStart) moves forward
// to the message that asked for the summary, which a divider marks.
//
// The summary is asked for as an ordinary message, through the same request as
// any reply (same system prompt, same tools, same old tool results left out),
// so the server's memory of the last request is reused instead of the whole
// conversation being read again. Tools stay in the request but may not run.
//
// Fixed behavior, not a setting. The code that runs it is in backend/sessions/runners.ts
// (when) and shared/harness/runnerReply.ts (how); docs/guide.md has the details under Compaction.
// No React in this file.

import type { ChatMessage, Model, Usage } from "../types/index.ts";
import { COMPACT_AT, contextShare } from "./contextShare.ts";
import { requestLines, tokensOf } from "./toolResults.ts";

// The message that asks for the summary is the text of
// prompts/compaction-instructions.md, read by the server (backend/prompt/compactInstruction.ts).
// The model will see only that summary and what comes after it, so the
// wording has to ask for what the next message may depend on.

// All the user is told about a compaction that didn't work. One that did shows as
// a divider ("Session compacted").
export const COMPACT_FAILED = "Session compaction failed.";

// What the model is told when it tries a tool while writing the summary.
export const COMPACT_REFUSAL = "Tools aren't available while you write the summary. Write it from what you already know.";

// How many times in a row a failed compaction is tried again, one try after each
// reply, before it waits for a reply that gets the chat under the threshold or for
// the Compact session button. A plan step's own compaction gets this many
// tries at once, between two rounds, before its next request is cut as in
// trim mode (agent.ts). A guess to tune.
export const MAX_COMPACT_TRIES = 2;

// How full the chat's context window is, from the usage of the last request.
export function chatShare(usage: Usage | null | undefined, models: Model[], model: string): number {
  return contextShare(usage, models.find((m) => m.id === model)?.contextSize);
}

// A finished reply left the chat past the threshold: compact it now.
export const needsCompaction = (usage: Usage | null | undefined, models: Model[], model: string): boolean =>
  chatShare(usage, models, model) >= COMPACT_AT;

// The chat has no room left for the next message: compact before sending it.
export const mustCompactFirst = (usage: Usage | null | undefined, models: Model[], model: string): boolean =>
  chatShare(usage, models, model) >= 1;

// A plan step can compact inside itself instead of cutting old results (the
// `stepContext` preference set to "compact"; the turn loop in agent.ts runs
// it). Between two tool rounds, when the step's next request would reach the
// start line (requestLines in toolResults.ts), the step asks for a summary the
// same way a chat does: the instruction as a message, tools in the request but
// refused (COMPACT_REFUSAL), both messages marked `compaction` and carrying the
// step's id. The session's history start (contextStart) never moves for it;
// the saved chat keeps every message.

// How many requests one compaction inside a step may make: a reply that calls a
// tool gets COMPACT_REFUSAL and is asked again, up to this many in all. A guess to tune.
export const MAX_COMPACT_ROUNDS = 3;

// Whether a plan step's next request reaches the start line, in real tokens.
// With a real count from the last request (`usage.contextTokens`: its prompt
// and the reply just made), that count plus what the round added after it
// (`addedChars`, its tool results), estimated and scaled by `usage.scale`.
// Without one, the whole next request estimated (`estimate`, in estimated
// tokens) and scaled by `scale`. No known window: the lines' caps.
export function stepReachesStart({ contextSize, usage, addedChars, estimate, scale }: { contextSize?: number; usage?: Pick<Usage, "contextTokens" | "scale">; addedChars: number; estimate: number; scale?: number }): boolean {
  const ratio = (s: unknown) => (typeof s === "number" && Number.isFinite(s) && s > 0 ? s : 1);
  const real = usage?.contextTokens;
  const projected = typeof real === "number" && Number.isFinite(real) && real > 0
    ? real + tokensOf(addedChars) * ratio(usage?.scale)
    : estimate * ratio(scale);
  return projected >= requestLines(contextSize).start;
}

// What a plan step is told right after its own summary, in the history it is
// sent: a user message the app adds to the request only (never saved), so it is
// conversation, like any user message (contextBuckets.ts decides by role).
export const STEP_CONTINUE_NOTE =
  "That was your summary of this step's work so far; the messages it replaces are no longer sent. Continue the step from the summary: don't repeat work it says is done.";

// The history a plan step that compacts (stepContext "compact") is sent, from
// its saved messages (`messages`: the step's own, opening message first). After
// an in-step compaction: the step's opening message, the latest compaction
// request of this step that got a summary, that summary, STEP_CONTINUE_NOTE,
// then every message after the compaction. The summary's refused tool calls
// (and their refusals) are left out, so every call sent still has its result.
// No such compaction: the messages as they are. Only what is sent changes: the
// saved chat keeps every message, and the session's history start does not move.
export function stepHistory(messages: ChatMessage[], planStep: string): ChatMessage[] {
  const ours = (m: ChatMessage | undefined) => !!m?.compaction && m.planStep === planStep;
  for (let at = messages.length - 1; at >= 0; at--) {
    if (messages[at].role !== "user" || !ours(messages[at])) continue;
    // The compaction's own messages: its replies and their refusals.
    let end = at + 1;
    while (end < messages.length && ours(messages[end]) && messages[end].role !== "user") end++;
    const summary = messages.slice(at + 1, end).filter((m) => m.role === "assistant" && m.content.trim()).at(-1);
    if (!summary) continue;
    const open = messages.findIndex((m) => m.role === "user" && !m.compaction);
    if (open < 0 || open > at) return messages;
    const { toolCalls: _calls, ...said } = summary;
    return [
      ...messages.slice(0, open + 1),
      messages[at],
      said,
      { role: "user", content: STEP_CONTINUE_NOTE, planStep },
      ...messages.slice(end),
    ];
  }
  return messages;
}

// Where the compaction request is in the messages, and its summary: the reply
// that follows it. null for a request that got no usable summary.
export function summaryOf(messages: ChatMessage[]): { at: number; summary: string } | null {
  let at = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user" && messages[i].compaction) {
      at = i;
      break;
    }
  }
  if (at < 0) return null;
  const reply = messages.slice(at + 1).filter((m) => m.role === "assistant" && m.compaction && m.content.trim());
  const summary = reply.at(-1)?.content.trim();
  return summary ? { at, summary } : null;
}
