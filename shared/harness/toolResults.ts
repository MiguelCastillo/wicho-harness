import type { Cleared, CutState, Usage } from "../types/index.ts";
import { SKILL_TOOL } from "./contextBuckets.ts";
// Old tool results, left out of what the model is sent. Every request carries
// the whole chat since contextStart (which only a compaction moves), and in a working chat most of that is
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

// What the results may take in a reply once the real size of everything that
// can't be hidden is known (nonResultReal: system, tools, step instructions, the
// model's own text and calls, in real tokens). Hide above 70% of the window and
// keep after 50%, counted after that; the caps stay as upper bounds (cost) and
// floor (real tokens) is the least ever kept. Real tokens, not the estimate:
// the caller scales its estimates first. With no known window, or no usable
// count, the fixed window, as replyWindow gives it.
export const RESULTS_HIGH_SHARE = 0.7;
export const RESULTS_LOW_SHARE = 0.5;
export function replyBudget({ window, nonResultReal, floor = 0 }: { window?: number; nonResultReal?: number; floor?: number }): ReplyWindow {
  const usable = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  if (!usable(window) || window <= 0 || !usable(nonResultReal)) return DEFAULT_REPLY_WINDOW;
  const least = usable(floor) ? Math.max(0, Math.floor(floor)) : 0;
  const rest = Math.max(0, nonResultReal);
  return {
    high: Math.max(Math.floor(Math.min(REPLY_HIGH_CAP_TOKENS, RESULTS_HIGH_SHARE * window - rest)), least),
    low: Math.max(Math.floor(Math.min(REPLY_LOW_CAP_TOKENS, RESULTS_LOW_SHARE * window - rest)), least),
  };
}

// The least a reply keeps of its own results, in real tokens: the last three
// results, or this many, whichever is more.
export const RESULTS_FLOOR_TOKENS = 8_000;
export const RESULTS_FLOOR_KEPT = 3;

// The marks for a reply's next request, in estimated tokens (what cutWithinReply
// counts), from what its last request really cost. `usage` is that request's
// usage: contextTokens is its real prompt plus the reply, so everything of it
// that is not a kept result (system, tools, instructions, the model's own text
// and calls, and the reply just made) is what can't be left out. The kept
// results are estimated (keptResultTokens) and scaled by `scale` to real tokens;
// replyBudget turns what is left of the window into marks, and they are divided
// by the same scale to be in estimates again. `resultSizes` are this reply's
// items in characters, oldest first (itemSizes, with the same CutItems the cut
// uses: the floor is the newest items whatever their kind). Without a window, or
// without a real count, undefined: the caller keeps the fixed marks. Never looks
// at which vendor it is.
// `newestThinkingChars`: the reasoning of the reply just made, in characters,
// when it is an item (thinkingItemChars), else 0. contextTokens already holds
// that reply, so without taking it off here its thinking would count once in
// what can't be left out and again as an item of the next request. With results
// only it is 0, and nothing changes.
export function nextResultsWindow({ contextSize, usage, resultSizes, newestThinkingChars = 0 }: { contextSize?: number; usage?: Pick<Usage, "contextTokens" | "scale" | "keptResultTokens">; resultSizes: number[]; newestThinkingChars?: number }): ReplyWindow | undefined {
  const split = realSplit(contextSize, usage, newestThinkingChars);
  if (!split) return undefined;
  const { scale, rest } = split;
  const budget = replyBudget({ window: contextSize, nonResultReal: rest, floor: Math.max(RESULTS_FLOOR_TOKENS, newestReal(resultSizes, scale)) });
  return { high: Math.floor(budget.high / scale), low: Math.floor(budget.low / scale) };
}

// The last request's real size split in two, in real tokens: `rest` is what can't
// be left out and `scale` the real tokens per estimated one. Undefined when the
// window or the real count is unknown: nothing can be worked out then. The
// newest reply's thinking item (`newestThinkingChars`) is not part of `rest`:
// it is an item, counted with the others.
function realSplit(contextSize: number | undefined, usage?: Pick<Usage, "contextTokens" | "scale" | "keptResultTokens">, newestThinkingChars = 0): { scale: number; rest: number } | undefined {
  const real = usage?.contextTokens;
  const kept = usage?.keptResultTokens;
  if (typeof contextSize !== "number" || !Number.isFinite(contextSize) || contextSize <= 0) return undefined;
  if (typeof real !== "number" || !Number.isFinite(real) || real <= 0) return undefined;
  if (typeof kept !== "number" || !Number.isFinite(kept) || kept < 0) return undefined;
  const scale = typeof usage?.scale === "number" && Number.isFinite(usage.scale) && usage.scale > 0 ? usage.scale : 1;
  const thinking = typeof newestThinkingChars === "number" && Number.isFinite(newestThinkingChars) && newestThinkingChars > 0 ? tokensOf(newestThinkingChars) : 0;
  return { scale, rest: real - (kept + thinking) * scale };
}

// The newest results' size (the floor's last three), in real tokens.
const newestReal = (resultSizes: number[], scale: number) =>
  resultSizes.slice(-RESULTS_FLOOR_KEPT).reduce((n, chars) => n + tokensOf(chars), 0) * scale;

// A request is not sent when, even with this reply's results left out down to
// their floor, it is projected above this share of the window: the model's own
// text and calls and the fixed parts alone leave no room, and the server would
// refuse it.
export const WINDOW_FULL_SHARE = 0.92;

// Whether the reply's next request cannot fit. The projection, in real tokens, is
// what can't be left out (as nextResultsWindow counts it) plus the results at
// their floor: the last three, or RESULTS_FLOOR_TOKENS, whichever is more, but no
// more than there are. `resultSizes` are this reply's items in characters,
// oldest first (itemSizes), the ones just made included. False when the window or the real
// count is unknown (never stops a reply on a guess). Never looks at which vendor
// it is. `newestThinkingChars` as in nextResultsWindow: here the reply just made
// is among `resultSizes` too, so it is taken off what can't be left out.
export function windowIsFull({ contextSize, usage, resultSizes, newestThinkingChars = 0 }: { contextSize?: number; usage?: Pick<Usage, "contextTokens" | "scale" | "keptResultTokens">; resultSizes: number[]; newestThinkingChars?: number }): boolean {
  const split = realSplit(contextSize, usage, newestThinkingChars);
  if (!split) return false;
  const all = resultSizes.reduce((n, chars) => n + tokensOf(chars), 0) * split.scale;
  const atFloor = Math.min(all, Math.max(RESULTS_FLOOR_TOKENS, newestReal(resultSizes, split.scale)));
  return split.rest + atFloor > WINDOW_FULL_SHARE * contextSize!;
}

type Message = { role: string; content: string; reasoning?: string; toolCalls?: { id: string; name: string; arguments?: string }[]; toolCallId?: string; planStep?: string; outline?: string; checkIn?: true; update?: string };

export const tokensOf = (chars: number) => Math.ceil(chars / 4);

// What the cut works over: an ordered list of items, oldest first. Each tool
// result is one. When the connection sends earlier thinking back as plain text
// (the connector's thinkingBack form 'plain'; the caller asks it and passes
// `thinking: true`, this file never looks at the vendor), each assistant
// reply's reasoning is one too, placed where that reply is, before its own
// results. They share one budget and one rule: the 30k start, the moments the
// cut moves, the within-reply marks and the floor all count items, and the
// oldest go first whatever their kind. Reasoning under SMALL_RESULT_CHARS (or
// none) is not an item: a note in its place would cost about as much. Left
// out, or `thinking` off, the items are the tool results alone, as before.
// Counts are in items: with thinking on, a count means something else than a
// count of results, so a saved count must say which it is (CutState).
export interface CutItems {
  thinking?: boolean;
}
const RESULTS_ONLY: CutItems = {};
// The items for a request, from the connection's answer on how earlier thinking
// goes back (its thinkingBack, reached by the harness through Host.thinkingBack
// and by streamChat directly): thinking counts only when it goes back as plain
// text. Signed thinking (Claude) and none leave the cut on results alone, and
// so does no answer: a doubt never adds items.
export const cutItemsFor = (back?: { form: string }): CutItems => (back?.form === "plain" ? { thinking: true } : RESULTS_ONLY);
const isThinkingItem = (m: Message, items: CutItems) => !!items.thinking && m.role === "assistant" && (m.reasoning?.length ?? 0) >= SMALL_RESULT_CHARS;
// Exported for withStepReports (planReports.ts), which counts removed items
// in the same unit as the turn's count it adjusts.
export const isItem = (m: Message, items: CutItems = RESULTS_ONLY) => m.role === "tool" || isThinkingItem(m, items);
// An item's size in characters: a result's content, or a reply's reasoning.
const itemSize = (m: Message) => (m.role === "tool" ? m.content.length : (m.reasoning?.length ?? 0));
const itemIndices = (messages: Message[], items: CutItems) => messages.flatMap((m, i) => (isItem(m, items) ? [i] : []));
// The items' sizes in characters, oldest first: what cutWithinReply,
// nextResultsWindow and windowIsFull take as `sizes` / `resultSizes`.
export const itemSizes = (messages: Message[], items: CutItems = RESULTS_ONLY) => messages.flatMap((m) => (isItem(m, items) ? [itemSize(m)] : []));
// A reply's reasoning in characters when it is a thinking item, else 0: what
// nextResultsWindow and windowIsFull take as `newestThinkingChars`.
export const thinkingItemChars = (m: Message, items: CutItems = RESULTS_ONLY) => (isThinkingItem(m, items) ? itemSize(m) : 0);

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
// Reasoning counts when it is sent back (CutItems), since the request carries it.
const roughTokens = (messages: { content?: string; reasoning?: string }[], items: CutItems = RESULTS_ONLY) =>
  Math.ceil(messages.reduce((n, m) => n + (m.content?.length ?? 0) + (items.thinking ? (m.reasoning?.length ?? 0) : 0), 0) / 4);

// Whether a request is long enough to leave old results out at all. Decided
// here for every connection, from the history as sent (which only grows until
// a compaction moves contextStart to its request), so it starts once and stays on.
export const isLong = (messages: { content?: string; reasoning?: string }[], afterTokens = CLEAR_AFTER_TOKENS, items: CutItems = RESULTS_ONLY) => roughTokens(messages, items) > afterTokens;

// Where replies start. A check-in (checkIn.ts) is a user message inside a
// reply, not the start of a new one: the reply's results keep being cut as one.
const userIndices = (messages: Message[]) => messages.flatMap((m, i) => (m.role === "user" && !m.checkIn ? [i] : []));
const itemsBefore = (messages: Message[], index: number, items: CutItems) => itemIndices(messages, items).filter((i) => i < index).length;

// How many of the oldest items the replies before the last one hold:
// what the cut would leave out if it moved now.
export function crossReplyCount(messages: Message[], items: CutItems = RESULTS_ONLY): number {
  if (!isLong(messages, CLEAR_AFTER_TOKENS, items)) return 0;
  const users = userIndices(messages);
  return users.length >= 2 ? itemsBefore(messages, users[users.length - 2], items) : 0;
}

// For a turn whose own items are heavy: everything before the turn, and its
// oldest items by weight (cutWithinReply). 0 when the turn isn't heavy.
export function heavyCount(messages: Message[], window: ReplyWindow = DEFAULT_REPLY_WINDOW, items: CutItems = RESULTS_ONLY): number {
  if (!isLong(messages, CLEAR_AFTER_TOKENS, items)) return 0;
  const users = userIndices(messages);
  const from = users.length ? users[users.length - 1] : -1;
  const cut = cutWithinReply(itemSizes(messages.slice(from + 1), items), window);
  return cut ? itemsBefore(messages, from + 1, items) + cut : 0;
}

// The unit a saved count is in (CutState.unit): none for results alone, as
// every state saved before items existed; "items" when thinking counts too.
const cutUnit = (items: CutItems): CutState["unit"] => (items.thinking ? "items" : undefined);

// A cut state to save, marked with the unit its count is in.
export const cutState = (from: number, count: number, lastRequestAt: number, items: CutItems = RESULTS_ONLY): CutState => {
  const unit = cutUnit(items);
  return unit ? { from, count, lastRequestAt, unit } : { from, count, lastRequestAt };
};

// At the start of a turn: how many of the oldest items its requests leave
// out. `messages` is the history since `from`, the new message included.
// A saved count in another unit than `items` (an old count of results with
// thinking on, or the reverse) is treated as no saved count: the cut starts
// from what the history proposes, never from a misread number.
export function turnCount(messages: Message[], saved: CutState | undefined, from: number, now: number, items: CutItems = RESULTS_ONLY): number {
  const proposal = crossReplyCount(messages, items);
  const stored = saved && saved.from === from && saved.unit === cutUnit(items) ? saved.count : undefined;
  if (stored === undefined) return proposal;
  if (proposal <= stored) return stored;
  const pending = itemIndices(messages, items).slice(stored, proposal).reduce((n, i) => n + tokensOf(itemSize(messages[i])), 0);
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
// is the reply's (replyWindow); left out, the fixed one. Counted in items.
export function requestCount(messages: Message[], turn?: number, window: ReplyWindow = DEFAULT_REPLY_WINDOW, items: CutItems = RESULTS_ONLY): number {
  if (turn === undefined) return Math.max(crossReplyCount(messages, items), heavyCount(messages, window, items));
  return Math.max(turn, heavyCount(messages, window, items));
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

// The indices of the `count` oldest items: the ones a request leaves out, and
// (results only) the set Anthropic clears when told to keep the rest. With
// thinking items, an index may be an assistant reply's: its reasoning goes.
export const oldResults = (messages: Message[], count: number, items: CutItems = RESULTS_ONLY): number[] => itemIndices(messages, items).slice(0, count);
export const resultCount = (messages: Message[], items: CutItems = RESULTS_ONLY) => itemIndices(messages, items).length;

// What the items after the `count` oldest weigh, in estimated tokens: the part
// of a request that the cut could still leave out (Usage.keptResultTokens), so
// kept thinking is not taken for fixed overhead. A result counts at the size it
// is sent at (`sentChars`, as countRequest sizes it), a reasoning item at its
// text. With results only, the same sum as the kept tool results' sizes.
export const keptItemTokens = (messages: (Message & { sentChars?: number })[], count: number, items: CutItems = RESULTS_ONLY) =>
  itemIndices(messages, items)
    .slice(count)
    .reduce((n, i) => {
      const m = messages[i];
      return n + tokensOf(m.role === "tool" ? (m.sentChars ?? m.content.length) : (m.reasoning?.length ?? 0));
    }, 0);

// `outlines`: the note that replaces a result carries its outline (llama.cpp);
// on Claude Anthropic makes the note, so it has none. Counts tool results
// only; a reasoning item among the `count` oldest is passed over here.
export function clearedBy(messages: Message[], count: number, { skipSmall, outlines = false, items = RESULTS_ONLY }: { skipSmall: boolean; outlines?: boolean; items?: CutItems }): Cleared {
  const calls = new Map<string, { name: string; arguments: string }>();
  for (const m of messages) for (const c of m.toolCalls ?? []) calls.set(c.id, { name: c.name, arguments: c.arguments ?? "" });
  const out: Cleared = { results: 0, tokens: 0, calls: [] };
  for (const i of oldResults(messages, count, items)) {
    const m = messages[i];
    if (m.role !== "tool") continue;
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

// The messages with the tool results among the `count` oldest items replaced
// by a stub. Short ones stay, and so, here, does a reasoning item's text.
export function clearOldToolResults<M extends Message>(messages: M[], count: number, items: CutItems = RESULTS_ONLY): M[] {
  const old = new Set(oldResults(messages, count, items));
  if (!old.size) return messages;
  const names = new Map<string, string>();
  for (const m of messages) for (const c of m.toolCalls ?? []) names.set(c.id, c.name);
  return messages.map((m, i) => {
    if (!old.has(i) || m.role !== "tool") return m;
    if (m.content.length < SMALL_RESULT_CHARS) return m;
    return { ...m, content: toolResultStub(names.get(m.toolCallId ?? "") ?? "a tool", m.content.length, m.outline) };
  });
}

// The tool that reads a left-out reasoning back, by the id its note names.
export const THINKING_TOOL = "read_thinking";

// How many of a reply's tool calls read back thinking this request left out:
// read_thinking calls whose id is one of the dropped ids. The cost side of
// dropping the thinking, counted next to rereads (sameArguments' thinking
// counterpart). Malformed arguments simply don't match; the tool reports them.
export function thinkingReadBacks(replyCalls: { name: string; arguments: string }[], droppedIds: string[]): number {
  if (!droppedIds.length) return 0;
  const dropped = new Set(droppedIds);
  return replyCalls.filter((c) => {
    if (c.name !== THINKING_TOOL) return false;
    try {
      const args = JSON.parse(c.arguments || "{}");
      return typeof args?.id === "string" && dropped.has(args.id);
    } catch {
      return false;
    }
  }).length;
}

// A reasoning's id: a hash of its text, so it is the same in every request,
// after a reload, a restart or a compaction, and needs nothing saved (the saved
// reply holds the text; the reader finds the reply whose reasoning hashes to
// it). Never its position, which changes as the chat's start moves. Two
// 32-bit FNV-1a hashes with different seeds: collisions within one chat are
// out of reach, and two equal reasonings sharing an id read back the same text.
export function thinkingId(reasoning: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < reasoning.length; i++) {
    const c = reasoning.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193) >>> 0;
  }
  return `th-${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}`;
}

// The note left where a reply's reasoning was taken off. Written by the app and
// says so, so the model doesn't take it for a tool's output or its own words.
export const thinkingNote = (id: string) =>
  `[App note, not part of any tool's output: the thinking behind an earlier reply was left out to save space (id ${id}). To read it again, call ${THINKING_TOOL} with {"id": "${id}"}.]`;

// Where a left-out reasoning's note goes: the first message after its reply
// that is a tool result (not a skill's) or a user message. Never in the
// reasoning itself (it is gone, and a model's thinking is its own) and never in
// the reply's text, which the model might copy as its own writing: a tool
// result or a user message is a clearly separate, app-delivered spot. Usually
// that is the reply's own first result; a reply without calls (a turn's
// answer) gets it on the next user message. A skill's result is passed over so
// the note counts in the conversation bucket, not skills (countBuckets decides
// by the call). -1 when there is none: the reasoning then stays.
function noteSpot(messages: Message[], reply: number): number {
  const skills = new Set<string>();
  for (const m of messages) for (const c of m.toolCalls ?? []) if (c.name === SKILL_TOOL) skills.add(c.id);
  for (let i = reply + 1; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "user") return i;
    if (m.role === "tool" && !skills.has(m.toolCallId ?? "")) return i;
  }
  return -1;
}

// The messages with the reasoning taken off each reply whose thinking item is
// among the `count` oldest, so a wire sends a reply's thinking exactly when the
// cut keeps it (the wires format whatever reasoning is left). Reasoning that is
// not an item (small, or thinking off) stays. Each one taken off leaves exactly
// one note (thinkingNote) at its spot (noteSpot): before a tool result's
// content, or in a user message's update (sent after its text, like a chat
// update, never as the user's words). Both are the conversation bucket. The
// notes depend only on the cut and the saved chat, so a request starts as the
// last one did until the cut moves. `dropped` is how many went: after this
// they are no longer items, so a count over the result is that much less.
// `ids` are their ids, in order: the calls to read_thinking that name one of
// them are read-backs (thinkingReadBacks). The saved chat keeps them.
// A reasoning among the oldest with no spot for its note stays and is sent; it
// is not dropped, but it still sits among the oldest items of the result, so
// `stayedTokens` is its weight (estimated, as keptItemTokens counts it): the
// caller adds it to what is kept, so it is never taken for the fixed part.
export function withoutOldThinking<M extends Message>(messages: M[], count: number, items: CutItems = RESULTS_ONLY): { messages: M[]; dropped: number; ids: string[]; stayedTokens: number } {
  if (!items.thinking) return { messages, dropped: 0, ids: [], stayedTokens: 0 };
  const notes = new Map<number, string[]>();
  const ids: string[] = [];
  const old = new Set<number>();
  let stayedTokens = 0;
  for (const i of oldResults(messages, count, items)) {
    if (messages[i].role !== "assistant") continue;
    const spot = noteSpot(messages, i);
    if (spot < 0) {
      stayedTokens += tokensOf(messages[i].reasoning?.length ?? 0);
      continue;
    }
    old.add(i);
    const id = thinkingId(messages[i].reasoning!);
    ids.push(id);
    notes.set(spot, [...(notes.get(spot) ?? []), thinkingNote(id)]);
  }
  if (!old.size) return { messages, dropped: 0, ids: [], stayedTokens };
  return {
    messages: messages.map((m, i) => {
      if (old.has(i)) {
        const { reasoning: _left, ...rest } = m;
        return rest as M;
      }
      const note = notes.get(i)?.join("\n");
      if (!note) return m;
      if (m.role === "tool") return { ...m, content: `${note}\n\n${m.content}` };
      return { ...m, update: [m.update, note].filter(Boolean).join("\n\n") };
    }),
    dropped: old.size,
    ids,
    stayedTokens,
  };
}
