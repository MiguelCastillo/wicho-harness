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
// Fixed behavior, not a setting: always on, for chat replies and plan steps,
// whatever smart trimming says. Inside a reply, between two tool rounds, when
// the next request would reach COMPACT_SHARE of the window (nextRequestFull),
// the turn loop (agent.ts) asks for the summary and goes on from it. Before a
// message, the runner (backend/sessions/runners.ts) compacts a chat whose last
// request reached the same share (mustCompactFirst), and the Compact session
// button asks for one at any time (shared/harness/runnerReply.ts does the how);
// docs/guide.md has the details under Compaction.
// No React in this file.

import type { ChatMessage, Model, Usage } from "../types/index.ts";
import { contextShare } from "./contextShare.ts";
import { fixedEstimate, type FixedPart, tokensOf, WINDOW_FULL_SHARE, windowIsFull } from "./toolResults.ts";

// The message that asks for the summary is the text of
// prompts/compaction-instructions.md, read by the server (backend/prompt/compactInstruction.ts).
// The model will see only that summary and what comes after it, so the
// wording has to ask for what the next message may depend on.

// All the user is told about a compaction that didn't work. One that did shows as
// a divider ("Session compacted").
export const COMPACT_FAILED = "Session compaction failed.";

// What the model is told when it tries a tool while writing the summary.
export const COMPACT_REFUSAL = "Tools aren't available while you write the summary. Write it from what you already know.";

// How many times in a row a failed compaction is tried. Inside a reply: this
// many tries at once, between two rounds; when all fail, the reply stops with
// the window-full failure (agent.ts). Before a message: one try per message,
// this many messages in a row, before the chat waits for a reply that leaves
// it under the line or for the Compact session button. A guess to tune.
export const MAX_COMPACT_TRIES = 2;

// The share of the window at which a reply compacts: the window-full line
// (WINDOW_FULL_SHARE in toolResults.ts), so a reply summarizes where it used
// to stop, and the window-full stop is left only for a compaction that fails.
// A decision of the user's, replacing the chat's compaction after a reply at 60%.
export const COMPACT_SHARE = WINDOW_FULL_SHARE;

// The compaction reply has to fit in what the window has left. At
// COMPACT_SHARE that is only 1 - 0.92 of it (15,728 tokens of 196,608), and
// the reply's thinking takes from the same room. The choice: an output limit
// on every compaction request (ChatRequest.maxOutput), not a change to
// thinking. The limit counts thinking on both wires (Anthropic's max_tokens
// includes it; llama.cpp counts every token it writes), so it bounds the whole
// reply whatever the model's thinking does; and the request stays the same as
// the reply's own apart from that one field (same purpose, so the same
// thinking and effort fields and the same rendered prompt), so the server's
// cache of the last request is still reused. Turning thinking off would change
// the request's fields and, on llama.cpp, the template's output, and would
// still leave the summary's own length unbounded.
//
// The limit is that leftover share of the window less COMPACT_PROMPT_ROOM for
// the instruction message the compaction request adds (about 1,200
// characters, a few hundred tokens), capped at COMPACT_REPLY_CAP, and never
// under COMPACT_REPLY_FLOOR (a window that small leaves no room for a summary
// anyway; the try fails and the reply stops as before). Unknown window: the
// cap. A reply stopped by the limit wrote a summary cut short: it counts as a
// failed try ("cut at limit"), never as a summary (agent.ts).
export const COMPACT_PROMPT_ROOM = 1024;
export const COMPACT_REPLY_CAP = 16_384;
export const COMPACT_REPLY_FLOOR = 1024;
// What a compaction reply is expected to need, thinking included: a summary
// of a few thousand tokens and some thinking before it. A guess to tune; the
// test checks a 196,608-token window at COMPACT_SHARE leaves at least this.
export const COMPACT_REPLY_NEEDS = 8192;
// The chat's own compaction turn's failure when its reply stopped at the limit.
export const COMPACT_CUT_AT_LIMIT = "The summary was cut off at its length limit, so it wasn't used.";
export function compactReplyLimit(contextSize?: number): number {
  if (typeof contextSize !== "number" || !Number.isFinite(contextSize) || contextSize <= 0) return COMPACT_REPLY_CAP;
  const left = Math.floor(contextSize * (1 - COMPACT_SHARE)) - COMPACT_PROMPT_ROOM;
  return Math.max(COMPACT_REPLY_FLOOR, Math.min(COMPACT_REPLY_CAP, left));
}

// How full the chat's context window is, from the usage of the last request.
export function chatShare(usage: Usage | null | undefined, models: Model[], model: string): number {
  return contextShare(usage, models.find((m) => m.id === model)?.contextSize);
}

// The chat's last request reached the compaction line: compact before sending
// the next message. Unknown window or usage: no.
export const mustCompactFirst = (usage: Usage | null | undefined, models: Model[], model: string): boolean =>
  chatShare(usage, models, model) >= COMPACT_SHARE;

// Inside a reply (a chat's or a plan step's; the turn loop in agent.ts runs
// it), the summary is asked for the same way the chat's own compaction asks:
// the instruction as a message, tools in the request but refused
// (COMPACT_REFUSAL), both messages marked `compaction` (and a step's carrying
// its id). A step's history start never moves for it; a chat's moves to the
// request once the reply ends (runnerReply.ts). The saved chat keeps every message.

// How many requests one compaction inside a reply may make: a reply that calls a
// tool gets COMPACT_REFUSAL and is asked again, up to this many in all. A guess to tune.
export const MAX_COMPACT_ROUNDS = 3;

// Whether a reply's next request would reach COMPACT_SHARE of the window, in
// real tokens. `trims` is smart trimming on: the request will be cut, so it
// reaches the line only when, even with its items cut down to their floor, it
// is above it — the window-full test (windowIsFull), which needs the last
// request's real count (an estimate would cut the request first; the
// window-full stop never fired on one either). Off, the request cuts
// nothing: with a real count from the last request (`usage.contextTokens`: its
// prompt and the reply just made), that count plus what the round added after
// it (`addedChars`), estimated and scaled by `usage.scale`; without one, the
// whole next request estimated (`fixed` plus `resultSizes`) and scaled by
// `fixed.scale`. `resultSizes` are the items of what the request sends, in
// characters (itemSizes). No known window: false (never decides on a guess).
export function nextRequestFull({ contextSize, trims, usage, addedChars, resultSizes, newestThinkingChars = 0, fixed }: {
  contextSize?: number;
  trims: boolean;
  usage?: Pick<Usage, "contextTokens" | "scale" | "keptResultTokens">;
  addedChars: number;
  resultSizes: number[];
  newestThinkingChars?: number;
  fixed: FixedPart;
}): boolean {
  if (typeof contextSize !== "number" || !Number.isFinite(contextSize) || contextSize <= 0) return false;
  const ratio = (s: unknown) => (typeof s === "number" && Number.isFinite(s) && s > 0 ? s : 1);
  const real = usage?.contextTokens;
  const counted = typeof real === "number" && Number.isFinite(real) && real > 0;
  if (trims) return windowIsFull({ contextSize, usage, resultSizes, newestThinkingChars });
  const projected = counted
    ? real + tokensOf(addedChars) * ratio(usage?.scale)
    : (fixedEstimate(fixed) + resultSizes.reduce((n, chars) => n + tokensOf(chars), 0)) * ratio(fixed.scale);
  return projected >= COMPACT_SHARE * contextSize;
}

// What a plan step is told right after its own summary, in the history it is
// sent: a user message the app adds to the request only (never saved), so it is
// conversation, like any user message (contextBuckets.ts decides by role).
export const STEP_CONTINUE_NOTE =
  "That was your summary of this step's work so far; the messages it replaces are no longer sent. Continue the step from the summary: don't repeat work it says is done.";

// What a chat reply is told right after its own summary, in the history it is
// sent: like STEP_CONTINUE_NOTE, a user message added to the request only
// (never saved), so it is conversation.
export const CHAT_CONTINUE_NOTE =
  "That was your summary of the conversation so far; the messages it replaces are no longer sent. Continue your reply from the summary: don't repeat work it says is done.";

// The history a chat reply is sent after it compacted inside itself, from the
// messages since the chat's history start (`messages`), the reply's opening
// message at `openAt`: that message, the latest compaction request after it
// that got a summary (not a step's or a side question's), that summary,
// CHAT_CONTINUE_NOTE, then every message after the compaction. The summary's
// refused calls (and their refusals) are left out, as in stepHistory. No such
// compaction: the messages as they are. Only what is sent changes.
export function chatHistory(messages: ChatMessage[], openAt: number): ChatMessage[] {
  const ours = (m: ChatMessage | undefined) => !!m?.compaction && !m.planStep && !m.aside;
  for (let at = messages.length - 1; at > openAt; at--) {
    if (messages[at].role !== "user" || !ours(messages[at])) continue;
    let end = at + 1;
    while (end < messages.length && ours(messages[end]) && messages[end].role !== "user") end++;
    const summary = messages.slice(at + 1, end).filter((m) => m.role === "assistant" && m.content.trim()).at(-1);
    if (!summary || !messages[openAt]) continue;
    const { toolCalls: _calls, ...said } = summary;
    return [messages[openAt], messages[at], said, { role: "user", content: CHAT_CONTINUE_NOTE }, ...messages.slice(end)];
  }
  return messages;
}

// The history a plan step is sent, from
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
