import type { Cleared, CutState } from "../types/index.ts";
// Old tool results, left out of what the model is sent. Every request carries
// the whole chat since Clear context, and in a working chat most of that is
// tool results (whole files, command output) the model needed once, while it
// acted on them. Its reply already says what mattered.
//
// The rule, the same for every connection, once the chat is past
// CLEAR_AFTER_TOKENS: the tool results of replies before the last one may be
// replaced by a one-line stub saying what each was and to call the tool again
// if needed (so the model looks again instead of guessing). The last reply's
// results stay whole, for a follow-up like "fix that error", and so do the
// current reply's while it works. The saved chat is never changed; only what
// a request carries.
//
// When the cut moves, for the cache: a cache (Anthropic's prompt cache,
// llama.cpp's) is reused only up to the first thing that differs from the
// last request, and everything after it is written or processed again. So
// the cut is decided once per turn and saved with the chat (CutState), and
// it moves only when that costs nothing extra: when the chat has been idle
// IDLE_MS (Anthropic's cache has gone, so the history is written again
// anyway, and shorter), or when enough has piled up behind it
// (WARM_MOVE_TOKENS) that the chat needs the room. Otherwise the requests go
// on leaving out what they left out before, and start exactly as the last
// one did. Replayed over the saved chats, moving it at every user message
// cost more than not clearing at all when the user answered within five
// minutes (each move rewrote the whole history while the cache was warm).
//
// What counts is weight, not the number of calls: a stub in place of a short
// result saves nothing. One reply whose results are heavy on their own also
// has its oldest results stubbed: when the ones kept pass the window's high
// mark, the oldest go until those kept are under its low mark (replyWindow).
// The gap between the two means the cut moves rarely, for the same reason.
// Where the model's context size is known, on every connection, the marks are
// REPLY_HIGH_SHARE and REPLY_LOW_SHARE of it, each held under a cap, so a big
// window isn't emptied of results the model still needs (it read them again).
// When no size is known they are REPLY_HIGH_TOKENS and REPLY_LOW_TOKENS, as
// they always were. On llama.cpp a
// result under SMALL_RESULT_CHARS is never stubbed (Anthropic clears by count
// and can't tell; there a stub costs about what a short result does).
//
// Claude: Anthropic does the clearing on its side (clear_tool_uses, see
// connections/anthropic.ts), told how many to keep: the rest after
// requestCount.
// llama.cpp: clearOldToolResults below, when the request is built.

export const CLEAR_AFTER_TOKENS = 30_000;
// Anthropic's prompt cache lives five minutes from the request that last used it.
export const IDLE_MS = 5 * 60_000;
export const WARM_MOVE_TOKENS = 50_000;
export const REPLY_HIGH_TOKENS = 30_000;
export const REPLY_LOW_TOKENS = 10_000;
export const SMALL_RESULT_CHARS = 1_000;
// The same two marks as a share of the model's context size.
export const REPLY_HIGH_SHARE = 0.4;
export const REPLY_LOW_SHARE = 0.2;
// The most the two marks can reach, however big the window. About 20,000 tokens
// of every request are fixed overhead, so a share alone is unsafe on a small
// window; and on a huge one more results only cost more per request (the
// largest reply seen on Claude held 80,000 tokens of results).
export const REPLY_HIGH_CAP_TOKENS = 80_000;
export const REPLY_LOW_CAP_TOKENS = 40_000;

// Where one reply's results start to be left out (high) and how far they are
// cut back to (low), in tokens.
export interface ReplyWindow {
  high: number;
  low: number;
}
export const DEFAULT_REPLY_WINDOW: ReplyWindow = { high: REPLY_HIGH_TOKENS, low: REPLY_LOW_TOKENS };

// The window for a model whose context size is known; the fixed one when it
// isn't (missing, zero or not a number). The share of the size, held under its
// cap. It never looks at which vendor it is.
export function replyWindow(contextSize?: number): ReplyWindow {
  if (typeof contextSize !== "number" || !Number.isFinite(contextSize) || contextSize <= 0) return DEFAULT_REPLY_WINDOW;
  return {
    high: Math.min(Math.floor(contextSize * REPLY_HIGH_SHARE), REPLY_HIGH_CAP_TOKENS),
    low: Math.min(Math.floor(contextSize * REPLY_LOW_SHARE), REPLY_LOW_CAP_TOKENS),
  };
}

type Message = { role: string; content: string; toolCalls?: { id: string; name: string; arguments?: string }[]; toolCallId?: string; planStep?: string; outline?: string };

export const tokensOf = (chars: number) => Math.ceil(chars / 4);

// Inside one reply: how many of its results, oldest first, are left out,
// given their sizes in characters. Replayed from the reply's first result, so
// the same results always give the same answer, and a new result only moves
// it when the kept ones pass the window's high mark. The newest is always kept.
export function cutWithinReply(sizes: number[], window: ReplyWindow = DEFAULT_REPLY_WINDOW): number {
  let cut = 0;
  let kept = 0;
  sizes.forEach((size, i) => {
    kept += tokensOf(size);
    if (kept <= window.high) return;
    while (cut < i && kept > window.low) kept -= tokensOf(sizes[cut++]);
  });
  return cut;
}

// About four characters to a token, which is close enough to decide when to start.
const roughTokens = (messages: { content?: string }[]) => Math.ceil(messages.reduce((n, m) => n + (m.content?.length ?? 0), 0) / 4);

// Whether a request is long enough to leave old results out at all. Decided
// here for every connection, from the history as sent (which only grows until
// Clear context), so it starts once and stays on.
export const isLong = (messages: { content?: string }[], afterTokens = CLEAR_AFTER_TOKENS) => roughTokens(messages) > afterTokens;

const resultIndices = (messages: Message[]) => messages.flatMap((m, i) => (m.role === "tool" ? [i] : []));
const userIndices = (messages: Message[]) => messages.flatMap((m, i) => (m.role === "user" ? [i] : []));
const resultsBefore = (messages: Message[], index: number) => resultIndices(messages).filter((i) => i < index).length;

// How many of the oldest tool results the replies before the last one hold:
// what the cut would leave out if it moved now.
export function crossReplyCount(messages: Message[]): number {
  if (!isLong(messages)) return 0;
  const users = userIndices(messages);
  return users.length >= 2 ? resultsBefore(messages, users[users.length - 2]) : 0;
}

// For a turn whose own results are heavy: everything before the turn, and its
// oldest results by weight (cutWithinReply). 0 when the turn isn't heavy.
export function heavyCount(messages: Message[], window: ReplyWindow = DEFAULT_REPLY_WINDOW): number {
  if (!isLong(messages)) return 0;
  const users = userIndices(messages);
  const from = users.length ? users[users.length - 1] : -1;
  const sizes = messages.slice(from + 1).flatMap((m) => (m.role === "tool" ? [m.content.length] : []));
  const cut = cutWithinReply(sizes, window);
  return cut ? resultsBefore(messages, from + 1) + cut : 0;
}

// At the start of a turn: how many of the oldest results its requests leave
// out. `messages` is the history since `from`, the new message included.
export function turnCount(messages: Message[], saved: CutState | undefined, from: number, now: number): number {
  const proposal = crossReplyCount(messages);
  const stored = saved && saved.from === from ? saved.count : undefined;
  if (stored === undefined) return proposal;
  if (proposal <= stored) return stored;
  const results = resultIndices(messages);
  const pending = results.slice(stored, proposal).reduce((n, i) => n + tokensOf(messages[i].content.length), 0);
  return now - saved!.lastRequestAt >= IDLE_MS || pending >= WARM_MOVE_TOKENS ? proposal : stored;
}

// A plan that just finished: none of its steps is still running or waiting,
// and a step's messages are in the history. Its steps can then be sent as
// reports (see planReports.ts): the steps ran with fresh contexts (see
// runPlan), so no later step re-reads them. A plan that only started, or one
// whose messages aren't in this history, doesn't count.
export function justFinishedPlan(messages: Message[], steps: { id: string; status: string }[] | null | undefined): boolean {
  if (!steps || steps.length === 0) return false;
  if (steps.some((s) => s.status === "running" || s.status === "waiting")) return false;
  return messages.some((m) => m.planStep && steps.some((s) => s.id === m.planStep));
}

// How many of the oldest results one request leaves out: the turn's count
// (turnCount), or more when the turn is heavy on its own. Without a turn's
// count (a plan step, a side question, a page's own request), it is decided
// from the history alone, as if the cut moved at every user message. `window`
// is the reply's (replyWindow); left out, the fixed one.
export function requestCount(messages: Message[], turn?: number, window: ReplyWindow = DEFAULT_REPLY_WINDOW): number {
  if (turn === undefined) return Math.max(crossReplyCount(messages), heavyCount(messages, window));
  return Math.max(turn, heavyCount(messages, window));
}

// The most of a tool's outline the note carries: the tool keeps its own well
// under this, so this only guards a saved chat's field from being huge.
export const MAX_OUTLINE_NOTE_CHARS = 800;

// `outline` is what the tool supplied with the result, printed as given (cut
// at the cap above, never read). Without one, the note is the plain one.
export const toolResultStub = (name: string, chars: number, outline?: string) => {
  const note = `[Removed to save space: the result of ${name} (${chars} characters). It is not recoverable here; a new call returns current content, not what was here before.]`;
  const text = outline?.trim();
  return text ? `${note}\nWhat it held, in outline: ${text.slice(0, MAX_OUTLINE_NOTE_CHARS)}` : note;
};

// The indices of the `count` oldest tool results: the ones a request leaves
// out, and the set Anthropic clears when told to keep the rest.
export const oldResults = (messages: Message[], count: number): number[] => resultIndices(messages).slice(0, count);
export const resultCount = (messages: Message[]) => resultIndices(messages).length;

// `outlines`: the note that replaces a result carries its outline (llama.cpp);
// on Claude Anthropic makes the note, so it has none.
export function clearedBy(messages: Message[], count: number, { skipSmall, outlines = false }: { skipSmall: boolean; outlines?: boolean }): Cleared {
  const calls = new Map<string, { name: string; arguments: string }>();
  for (const m of messages) for (const c of m.toolCalls ?? []) calls.set(c.id, { name: c.name, arguments: c.arguments ?? "" });
  const out: Cleared = { results: 0, tokens: 0, calls: [] };
  for (const i of oldResults(messages, count)) {
    const m = messages[i];
    if (skipSmall && m.content.length < SMALL_RESULT_CHARS) continue;
    const call = calls.get(m.toolCallId ?? "") ?? { name: "a tool", arguments: "" };
    out.results++;
    out.tokens += Math.max(0, tokensOf(m.content.length) - tokensOf(toolResultStub(call.name, m.content.length, outlines ? m.outline : undefined).length));
    out.calls.push(call);
  }
  return out;
}

// Arguments compared by meaning, not text: a model writes the same call with
// different spacing or key order.
export function sameArguments(a: string, b: string): boolean {
  const norm = (t: string) => {
    try {
      const sort = (v: unknown): unknown =>
        Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, sort(x)])) : v;
      return JSON.stringify(sort(JSON.parse(t || "{}")));
    } catch {
      return t.trim();
    }
  };
  return norm(a) === norm(b);
}

// How many of a reply's tool calls ask again for a result that was left out:
// the same tool with the same arguments. The cost side of leaving them out.
export const rereads = (cleared: Cleared, replyCalls: { name: string; arguments: string }[]) =>
  replyCalls.filter((c) => cleared.calls.some((o) => o.name === c.name && sameArguments(o.arguments, c.arguments))).length;

// The messages with the `count` oldest tool results replaced by a stub.
// Short ones stay.
export function clearOldToolResults<M extends Message>(messages: M[], count: number): M[] {
  const old = new Set(oldResults(messages, count));
  if (!old.size) return messages;
  const names = new Map<string, string>();
  for (const m of messages) for (const c of m.toolCalls ?? []) names.set(c.id, c.name);
  return messages.map((m, i) => {
    if (!old.has(i)) return m;
    if (m.content.length < SMALL_RESULT_CHARS) return m;
    return { ...m, content: toolResultStub(names.get(m.toolCallId ?? "") ?? "a tool", m.content.length, m.outline) };
  });
}
