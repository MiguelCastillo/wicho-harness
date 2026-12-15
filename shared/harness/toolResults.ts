import type { Cleared, CutState, Usage } from "../types/index.ts";
import { SKILL_TOOL } from "./contextBuckets.ts";
// Old tool results, left out of what the model is sent. Every request carries
// the whole chat since contextStart (which only a compaction moves), and in a working chat most of that is
// tool results (whole files, command output) the model needed once, while it
// acted on them. Its reply already says what mattered.
//
// The rule, the same for every connection, once the whole request reaches the
// start line (requestLines, reachesStart): the tool results of replies before the last one may be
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
// The marks follow from one measure, the whole request against the window
// (requestLines): high is the start line minus the request's fixed part, low
// the cut-back line minus it, never below the floor. On a reply's first
// request the fixed part is estimated (replyWindow); after it, it comes from
// the real count (nextResultsWindow). Every result is an item whatever its
// size, short ones too: the cut goes oldest first over one ordered list, so
// the results and thinking before the cut go together, in message order, each
// leaving its note, and nothing older is left behind to be sent.
//
// Claude: Anthropic does the clearing on its side (clear_tool_uses, see
// connections/anthropic.ts), told how many to keep: the rest after
// requestCount.
// llama.cpp: clearOldToolResults below, when the request is built.

// Anthropic's prompt cache lives five minutes from the request that last used it.
export const IDLE_MS = 5 * 60_000;
export const WARM_MOVE_TOKENS = 50_000;

// Where one reply's results start to be left out (high) and how far they are
// cut back to (low), in tokens.
export interface ReplyWindow {
  high: number;
  low: number;
}

// The two lines for a whole request, in real tokens (or the calibrated
// estimate when no real count is known yet): past the start line, items start
// to be left out; they are cut back until the request is under the cut-back
// line. One measure, the whole request against the window, instead of a gate
// on message text plus separate marks on the items: the items' marks follow
// from these lines minus the fixed part of the request. The gap between the
// lines means the cut moves rarely (fewer cache rewrites), and the caps keep a
// big window from carrying more than a request is worth paying for. With no
// known window the lines are the caps themselves. The start line is high (80%)
// so a request whose fixed part alone is large still has room before cutting:
// at 60% a third of a heavy chat's requests were past it with no items at all.
export const START_LINE_SHARE = 0.8;
export const START_LINE_CAP_TOKENS = 160_000;
export const CUT_BACK_LINE_SHARE = 0.4;
export const CUT_BACK_LINE_CAP_TOKENS = 80_000;
export interface RequestLines {
  start: number;
  cutBack: number;
}
export function requestLines(contextSize?: number): RequestLines {
  if (typeof contextSize !== "number" || !Number.isFinite(contextSize) || contextSize <= 0) {
    return { start: START_LINE_CAP_TOKENS, cutBack: CUT_BACK_LINE_CAP_TOKENS };
  }
  return {
    start: Math.min(Math.floor(contextSize * START_LINE_SHARE), START_LINE_CAP_TOKENS),
    cutBack: Math.min(Math.floor(contextSize * CUT_BACK_LINE_SHARE), CUT_BACK_LINE_CAP_TOKENS),
  };
}

// What the items may take in a request, in real tokens, once the fixed part is
// known (nonResultReal: system, tools, step instructions, the model's own text
// and calls): the start line minus it (high) and the cut-back line minus it
// (low), so the whole request starts to be cut past the start line and is cut
// back under the cut-back line. Never below `floor` (real tokens), the least
// ever kept. Real tokens, not the estimate: the caller scales its estimates
// first. With no known window the lines are their caps (requestLines); a fixed
// part that isn't a number counts as none.
export function replyBudget({ window, nonResultReal, floor = 0 }: { window?: number; nonResultReal?: number; floor?: number }): ReplyWindow {
  const usable = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  const least = usable(floor) ? Math.max(0, Math.floor(floor)) : 0;
  const rest = usable(nonResultReal) ? Math.max(0, nonResultReal) : 0;
  const lines = requestLines(window);
  return {
    high: Math.max(Math.floor(lines.start - rest), least),
    low: Math.max(Math.floor(lines.cutBack - rest), least),
  };
}

// The marks when nothing is known (no window, no fixed part): the lines' caps.
// What cutWithinReply, heavyCount and requestCount use when not given marks.
export const DEFAULT_REPLY_WINDOW: ReplyWindow = replyBudget({});

// The least a reply keeps of its own results, in real tokens: the last three
// results, or this many, whichever is more.
export const RESULTS_FLOOR_TOKENS = 8_000;
export const RESULTS_FLOOR_KEPT = 3;

// The budget for a fixed part of `rest` real tokens, as marks in estimated
// tokens (what cutWithinReply counts): divided by `scale`, the real tokens per
// estimated one. The floor is the newest items of the reply (`resultSizes`, in
// characters) or RESULTS_FLOOR_TOKENS, whichever is more.
function marksFor(contextSize: number | undefined, rest: number, scale: number, resultSizes: number[]): ReplyWindow {
  const budget = replyBudget({ window: contextSize, nonResultReal: rest, floor: Math.max(RESULTS_FLOOR_TOKENS, newestReal(resultSizes, scale)) });
  return { high: Math.floor(budget.high / scale), low: Math.floor(budget.low / scale) };
}

// What a reply's first request knows of its fixed part: no real count yet, so
// it is estimated from the request itself. `messages` as sent (system prompt
// included), `items` as the request counts them, the tool definitions (or
// their size from an earlier request, `toolsTokens`), and `scale`, the real
// tokens per estimated one from an earlier real count when the caller has one.
export interface FixedPart {
  messages: Message[];
  items?: CutItems;
  tools?: unknown[];
  toolsTokens?: number;
  scale?: number;
}

// The fixed part of a request, in estimated tokens: every message's text and
// tool calls except the items (tool results, and thinking items), and the
// tools.
// Counted the way countBuckets counts (about four characters to a token).
export function fixedEstimate({ messages, items = RESULTS_ONLY, tools, toolsTokens }: FixedPart): number {
  const chars = messages.reduce((n, m) => {
    if (m.role === "tool") return n;
    const calls = (m.toolCalls ?? []).reduce((c, t) => c + t.name.length + (t.arguments ?? "").length, 0);
    const reasoning = items.thinking && !isThinkingItem(m, items) ? (m.reasoning?.length ?? 0) : 0;
    return n + m.content.length + calls + reasoning;
  }, 0);
  const toolDefs = typeof toolsTokens === "number" && Number.isFinite(toolsTokens) ? Math.max(0, toolsTokens) : tools?.length ? tokensOf(JSON.stringify(tools).length) : 0;
  return tokensOf(chars) + toolDefs;
}

// The marks for a reply's first request, before any real count: the same lines
// as every later request (replyBudget), with the fixed part estimated from the
// request (fixedEstimate) and calibrated by `fixed.scale` when the caller has
// one (an earlier request's real tokens per estimated one); with none, the
// estimate is taken as real. The floor is the current reply's own items (after
// its user message), so a first request, which has none yet, keeps
// RESULTS_FLOOR_TOKENS. Without `fixed` the fixed part counts as none, and
// without a window the lines are their caps. Never looks at which vendor it is.
export function replyWindow(contextSize?: number, fixed?: FixedPart): ReplyWindow {
  if (!fixed) return marksFor(contextSize, 0, 1, []);
  const scale = typeof fixed.scale === "number" && Number.isFinite(fixed.scale) && fixed.scale > 0 ? fixed.scale : 1;
  const users = userIndices(fixed.messages);
  const reply = fixed.messages.slice(users.length ? users[users.length - 1] + 1 : 0);
  return marksFor(contextSize, fixedEstimate(fixed) * scale, scale, itemSizes(reply, fixed.items));
}

// The marks for a reply's next request, in estimated tokens (what cutWithinReply
// counts), from what its last request really cost. `usage` is that request's
// usage: contextTokens is its real prompt plus the reply, so everything of it
// that is not a kept result (system, tools, instructions, the model's own text
// and calls, and the reply just made) is what can't be left out. The kept
// results are estimated (keptResultTokens) and scaled by `scale` to real tokens;
// replyBudget turns the lines minus that fixed part into marks (the same lines
// as a first request, replyWindow), and they are divided by the same scale to
// be in estimates again. `resultSizes` are this reply's
// items in characters, oldest first (itemSizes, with the same CutItems the cut
// uses: the floor is the newest items whatever their kind). Without a window, or
// without a real count, undefined: the caller keeps the first request's marks
// (replyWindow). Never looks at which vendor it is.
// `newestThinkingChars`: the reasoning of the reply just made, in characters,
// when it is an item (thinkingItemChars), else 0. contextTokens already holds
// that reply, so without taking it off here its thinking would count once in
// what can't be left out and again as an item of the next request. With results
// only it is 0, and nothing changes.
export function nextResultsWindow({ contextSize, usage, resultSizes, newestThinkingChars = 0 }: { contextSize?: number; usage?: Pick<Usage, "contextTokens" | "scale" | "keptResultTokens">; resultSizes: number[]; newestThinkingChars?: number }): ReplyWindow | undefined {
  const split = realSplit(contextSize, usage, newestThinkingChars);
  if (!split) return undefined;
  return marksFor(contextSize, split.rest, split.scale, resultSizes);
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
  return fullAt(contextSize!, split.rest, split.scale, resultSizes);
}

// The projection both tests share: `rest` real tokens that can't be left out
// plus the results at their floor, above WINDOW_FULL_SHARE of the window.
function fullAt(contextSize: number, rest: number, scale: number, resultSizes: number[]): boolean {
  const all = resultSizes.reduce((n, chars) => n + tokensOf(chars), 0) * scale;
  const atFloor = Math.min(all, Math.max(RESULTS_FLOOR_TOKENS, newestReal(resultSizes, scale)));
  return rest + atFloor > WINDOW_FULL_SHARE * contextSize;
}

// The same test for a request with no real count of its own yet (a stopped
// plan step picked up, runTurn's `pickUpFull`): what can't be left out is the
// request's fixed part estimated (fixedEstimate: no tool results, no thinking
// items) and calibrated by `fixed.scale`, and `resultSizes` are all its items.
// False when the window is unknown (never decides on a guess of the window).
export function estimateIsFull({ contextSize, fixed, resultSizes }: { contextSize?: number; fixed: FixedPart; resultSizes: number[] }): boolean {
  if (typeof contextSize !== "number" || !Number.isFinite(contextSize) || contextSize <= 0) return false;
  const scale = typeof fixed.scale === "number" && Number.isFinite(fixed.scale) && fixed.scale > 0 ? fixed.scale : 1;
  return fullAt(contextSize, fixedEstimate(fixed) * scale, scale, resultSizes);
}

type Message = { role: string; content: string; reasoning?: string; toolCalls?: { id: string; name: string; arguments?: string }[]; toolCallId?: string; planStep?: string; outline?: string; checkIn?: true; retryNote?: true; update?: string };

export const tokensOf = (chars: number) => Math.ceil(chars / 4);

// What the cut works over: an ordered list of items, oldest first. Each tool
// result is one. When the connection sends earlier thinking back as plain text
// (the connector's thinkingBack form 'plain'; the caller asks it and passes
// `thinking: true`, this file never looks at the vendor), each assistant
// reply's reasoning is one too, placed where that reply is, before its own
// results. They share one budget and one rule: the start line, the moments the
// cut moves, the within-reply marks and the floor all count items, and the
// oldest go first whatever their kind and size, so a cut drops results and
// thinking together in message order. A reply with no reasoning has no
// thinking item. With `thinking` off, the items are the tool results alone.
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
const isThinkingItem = (m: Message, items: CutItems) => !!items.thinking && m.role === "assistant" && (m.reasoning?.length ?? 0) > 0;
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

// Whether the whole request, with nothing left out, reaches the start line: the
// only gate on leaving items out at all, in chats and plan steps alike. The
// marks are the start line minus the request's fixed part, in estimated tokens
// (calibrated: replyWindow, nextResultsWindow), so the items at full size
// passing the high mark is the request passing the start line. Decided for
// every connection, from the history as sent (which only grows until a
// compaction moves contextStart), so once reached it stays reached.
export const reachesStart = (messages: Message[], window: ReplyWindow = DEFAULT_REPLY_WINDOW, items: CutItems = RESULTS_ONLY) =>
  itemSizes(messages, items).reduce((n, chars) => n + tokensOf(chars), 0) > window.high;

// Where replies start. A check-in (checkIn.ts) and the note after a round that
// ended with no text and no tool call (runTurn) are user messages inside a
// reply, not the start of a new one: the reply's results keep being cut as one.
const userIndices = (messages: Message[]) => messages.flatMap((m, i) => (m.role === "user" && !m.checkIn && !m.retryNote ? [i] : []));
const itemsBefore = (messages: Message[], index: number, items: CutItems) => itemIndices(messages, items).filter((i) => i < index).length;

// How many of the oldest items the replies before the last one hold:
// what the cut would leave out if it moved now. 0 until the request reaches
// the start line (reachesStart, with `window` the reply's marks).
export function crossReplyCount(messages: Message[], window: ReplyWindow = DEFAULT_REPLY_WINDOW, items: CutItems = RESULTS_ONLY): number {
  if (!reachesStart(messages, window, items)) return 0;
  const users = userIndices(messages);
  return users.length >= 2 ? itemsBefore(messages, users[users.length - 2], items) : 0;
}

// For a turn whose own items are heavy: everything before the turn, and its
// oldest items by weight (cutWithinReply). 0 when the turn isn't heavy: its
// items alone past the high mark, so the request is past the start line too.
export function heavyCount(messages: Message[], window: ReplyWindow = DEFAULT_REPLY_WINDOW, items: CutItems = RESULTS_ONLY): number {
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
// from what the history proposes, never from a misread number. `window` is the
// turn's first request's marks (replyWindow), which say when the request
// reaches the start line; left out, the fixed ones.
export function turnCount(messages: Message[], saved: CutState | undefined, from: number, now: number, items: CutItems = RESULTS_ONLY, window: ReplyWindow = DEFAULT_REPLY_WINDOW): number {
  const proposal = crossReplyCount(messages, window, items);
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
  if (turn === undefined) return Math.max(crossReplyCount(messages, window, items), heavyCount(messages, window, items), wholeCount(messages, window, items));
  return Math.max(turn, heavyCount(messages, window, items));
}

// Without a turn's count, the oldest items of the whole history by weight
// (cutWithinReply) once the request reaches the start line. A plan step's
// history starts at its own message, so after a retry note crossReplyCount
// leaves nothing out and heavyCount only cuts a heavy newest reply: the step's
// earlier replies were never cut and the request could pass the window.
function wholeCount(messages: Message[], window: ReplyWindow, items: CutItems): number {
  if (!reachesStart(messages, window, items)) return 0;
  return cutWithinReply(itemSizes(messages, items), window);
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
export function clearedBy(messages: Message[], count: number, { outlines = false, items = RESULTS_ONLY }: { outlines?: boolean; items?: CutItems } = {}): Cleared {
  const calls = new Map<string, { name: string; arguments: string }>();
  for (const m of messages) for (const c of m.toolCalls ?? []) calls.set(c.id, { name: c.name, arguments: c.arguments ?? "" });
  const out: Cleared = { results: 0, tokens: 0, calls: [] };
  for (const i of oldResults(messages, count, items)) {
    const m = messages[i];
    if (m.role !== "tool") continue;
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
// by a stub, short ones too. A reasoning item's text stays here
// (withoutOldThinking takes it off).
export function clearOldToolResults<M extends Message>(messages: M[], count: number, items: CutItems = RESULTS_ONLY): M[] {
  const old = new Set(oldResults(messages, count, items));
  if (!old.size) return messages;
  const names = new Map<string, string>();
  for (const m of messages) for (const c of m.toolCalls ?? []) names.set(c.id, c.name);
  return messages.map((m, i) => {
    if (!old.has(i) || m.role !== "tool") return m;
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
// cut keeps it (the wires format whatever reasoning is left). With thinking
// off, reasoning is not an item and stays. Each one taken off leaves exactly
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
