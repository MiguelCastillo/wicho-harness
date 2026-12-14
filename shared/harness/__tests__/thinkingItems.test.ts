import { describe, expect, it } from "vitest";
import {
  RESULTS_FLOOR_TOKENS,
  clearOldToolResults,
  crossReplyCount,
  cutState,
  heavyCount,
  itemSizes,
  nextResultsWindow,
  oldResults,
  requestCount,
  resultCount,
  THINKING_TOOL,
  thinkingId,
  thinkingItemChars,
  thinkingNote,
  thinkingReadBacks,
  toolResultStub,
  turnCount,
  windowIsFull,
  withoutOldThinking,
} from "../toolResults.ts";

// Thinking sent back counts in the same budget as tool results: the cut works
// over items (each result, and each reply's reasoning when thinking is on).
type M = { role: string; content: string; reasoning?: string; toolCalls?: { id: string; name: string; arguments: string }[]; toolCallId?: string };

// A chat: one entry per reply, the number of tool calls it made. Each call's
// assistant message carries `thinking` characters of reasoning (none at 0),
// each result is `size` characters.
function chat(replies: number[], { size = 20_000, thinking = 20_000, open = false } = {}): M[] {
  const out: M[] = [];
  let id = 0;
  replies.forEach((calls, r) => {
    out.push({ role: "user", content: `message ${r}` });
    for (let i = 0; i < calls; i++, id++) {
      out.push({ role: "assistant", content: "", ...(thinking ? { reasoning: `r${id}:`.padEnd(thinking, "t") } : {}), toolCalls: [{ id: `c${id}`, name: "read_file", arguments: `{"path":"f${id}"}` }] });
      out.push({ role: "tool", content: `${id}:`.padEnd(size, "x"), toolCallId: `c${id}` });
    }
    if (!(open && r === replies.length - 1)) out.push({ role: "assistant", content: `reply ${r}` });
  });
  return out;
}
const ON = { thinking: true };
// The marks of a request whose start line leaves 30k tokens for the items:
// the items at full size passing 30k is the request reaching the start line.
const W30 = { high: 30_000, low: 10_000 };

describe("with thinking off, the items are the results alone", () => {
  it("reasoning neither counts as an item nor toward the start line", () => {
    const ms = chat([3, 3, 1], { open: true });
    // The replies before the last one: the first, with three results.
    expect(crossReplyCount(ms, W30)).toBe(3);
    expect(crossReplyCount(ms, W30, { thinking: false })).toBe(3);
    expect(resultCount(ms)).toBe(7);
    expect(itemSizes(ms)).toEqual(Array(7).fill(20_000));
    // Small results, big reasoning: not at the start line without the reasoning.
    expect(crossReplyCount(chat([3, 3, 1], { size: 1_000, open: true }), W30)).toBe(0);
  });
});

describe("with thinking on, reasoning is cut with the results, oldest first", () => {
  it("each reply's reasoning is an item, placed before its own result", () => {
    const ms = chat([3, 3, 1], { open: true });
    // The reply before the last two: three calls, a reasoning and a result per call.
    expect(crossReplyCount(ms, W30, ON)).toBe(6);
    expect(resultCount(ms, ON)).toBe(14);
    const old = oldResults(ms, 3, ON);
    expect(old.map((i) => ms[i].role)).toEqual(["assistant", "tool", "assistant"]);
    expect(old).toEqual([1, 2, 3]);
  });

  it("the start line counts the reasoning the request carries", () => {
    // 7 results of 1,000 characters are far under 30k tokens; 7 reasonings of 20,000 pass it.
    const ms = chat([3, 3, 1], { size: 1_000, open: true });
    expect(crossReplyCount(ms, W30)).toBe(0);
    expect(crossReplyCount(ms, W30, ON)).toBe(6);
  });

  it("one heavy turn is cut by the weight of both, and only results get a stub here", () => {
    // Four calls of 5k tokens of reasoning and 5k of result: 40k, past the 30k mark.
    const ms = chat([4], { open: true });
    expect(heavyCount(ms, W30)).toBe(0);
    expect(heavyCount(ms, W30, ON)).toBe(5);
    expect(requestCount(ms, 0, W30, ON)).toBe(5);
    const sent = clearOldToolResults(ms, 5, ON);
    // Items r0 t0 r1 t1 r2: the two results go, the reasoning text is left to its own note.
    expect(sent.filter((m) => m.role === "tool").map((m) => m.content.startsWith("[Removed"))).toEqual([true, true, false, false]);
    expect(sent[2].content).toBe(toolResultStub("read_file", 20_000));
    expect(sent[1].reasoning).toBe(ms[1].reasoning);
  });

  it("the cut moves while warm when reasoning piles up behind it", () => {
    const now = 1_000_000_000;
    const ms = chat([10, 10, 3, 0], { size: 6_000, open: true });
    // Results alone: 10 results of 1.5k tokens wait behind the cut, under 50k.
    expect(turnCount(ms, cutState(0, 10, now - 60_000), 0, now, undefined, W30)).toBe(10);
    // With reasoning: 30 items, 15 of them 5k tokens of reasoning, pass 50k.
    expect(turnCount(ms, cutState(0, 10, now - 60_000, ON), 0, now, ON, W30)).toBe(40);
  });
});

describe("a saved cut state says what it counts", () => {
  const now = 1_000_000_000;
  const warm = now - 60_000;

  it("is marked items only with thinking on", () => {
    expect(cutState(0, 4, warm).unit).toBeUndefined();
    expect(cutState(0, 4, warm, { thinking: false }).unit).toBeUndefined();
    expect(cutState(0, 4, warm, ON).unit).toBe("items");
  });

  it("an old state (a count of results) is kept with thinking off and ignored with it on", () => {
    // Saved before units existed: 2 results left out, the cache still warm.
    const old = { from: 0, count: 2, lastRequestAt: warm };
    const ms = chat([3, 3, 1], { open: true });
    // Off: the old count is still a count of results, and warm keeps it.
    expect(crossReplyCount(ms, W30)).toBe(3);
    expect(turnCount(ms, old, 0, now, undefined, W30)).toBe(2);
    // On: 2 would be misread as 2 items (one reasoning, one result); it is
    // treated as no saved count, so the cut is what the history proposes.
    expect(crossReplyCount(ms, W30, ON)).toBe(6);
    expect(turnCount(ms, old, 0, now, ON, W30)).toBe(6);
  });

  it("a state in items is ignored with thinking off", () => {
    const ms = chat([3, 3, 1], { open: true });
    expect(turnCount(ms, cutState(0, 2, warm, ON), 0, now, undefined, W30)).toBe(3);
    expect(turnCount(ms, cutState(0, 2, warm, ON), 0, now, ON, W30)).toBe(2);
  });

  it("an unknown field in a saved state is ignored", () => {
    const ms = chat([3, 3, 1], { open: true });
    const later = { from: 0, count: 2, lastRequestAt: warm, someday: "x" } as Parameters<typeof turnCount>[1];
    expect(turnCount(ms, later, 0, now, undefined, W30)).toBe(2);
  });
});

describe("the floor is the newest items, whatever their kind", () => {
  const W = 196_608;
  // The last request: 190k real, of which 10k estimated kept items at 1.0.
  const full = { contextTokens: 190_000, scale: 1, keptResultTokens: 10_000 };

  it("big reasoning among the last three raises the floor", () => {
    // One open reply: reasoning 40k, result 4k, reasoning 40k, result 4k characters.
    const ms: M[] = [
      { role: "user", content: "go" },
      { role: "assistant", content: "", reasoning: "t".repeat(40_000), toolCalls: [{ id: "a", name: "grep", arguments: "{}" }] },
      { role: "tool", content: "x".repeat(4_000), toolCallId: "a" },
      { role: "assistant", content: "", reasoning: "t".repeat(40_000), toolCalls: [{ id: "b", name: "grep", arguments: "{}" }] },
      { role: "tool", content: "x".repeat(4_000), toolCallId: "b" },
    ];
    // Off: the last three results are 2k tokens, so the floor is 8,000.
    expect(nextResultsWindow({ contextSize: W, usage: full, resultSizes: itemSizes(ms) })).toEqual({ high: RESULTS_FLOOR_TOKENS, low: RESULTS_FLOOR_TOKENS });
    // On: the last three items are 1k + 10k + 1k tokens.
    expect(itemSizes(ms, ON)).toEqual([40_000, 4_000, 40_000, 4_000]);
    expect(nextResultsWindow({ contextSize: W, usage: full, resultSizes: itemSizes(ms, ON) })).toEqual({ high: 12_000, low: 12_000 });
    // And the projection keeps that floor: 180k that can't go + 12k passes 92%.
    expect(windowIsFull({ contextSize: W, usage: { ...full, contextTokens: 172_000 + 10_000 }, resultSizes: itemSizes(ms) })).toBe(false);
    expect(windowIsFull({ contextSize: W, usage: { ...full, contextTokens: 172_000 + 10_000 }, resultSizes: itemSizes(ms, ON) })).toBe(true);
  });
});

describe("the newest reply's thinking is counted once", () => {
  const W = 196_608;
  // The reply just made: 40,000 characters (10k tokens) of reasoning and a call.
  const reply: M = { role: "assistant", content: "", reasoning: "t".repeat(40_000), toolCalls: [{ id: "b", name: "grep", arguments: "{}" }] };
  const before: M[] = [
    { role: "user", content: "go" },
    { role: "assistant", content: "", toolCalls: [{ id: "a", name: "grep", arguments: "{}" }] },
    { role: "tool", content: "x".repeat(4_000), toolCallId: "a" },
  ];

  it("is an item whenever thinking counts and there is reasoning, whatever its size", () => {
    expect(thinkingItemChars(reply, ON)).toBe(40_000);
    expect(thinkingItemChars(reply)).toBe(0);
    expect(thinkingItemChars({ ...reply, reasoning: "t".repeat(999) }, ON)).toBe(999);
    expect(thinkingItemChars({ ...reply, reasoning: "" }, ON)).toBe(0);
  });

  it("the next request's marks take it off what can't be left out", () => {
    // 100k real, of which 10k kept items: 90k fixed, or 80k once the 10k of
    // the newest thinking (already in the count, and an item next) is taken off.
    const usage = { contextTokens: 100_000, scale: 1, keptResultTokens: 10_000 };
    const on = nextResultsWindow({ contextSize: W, usage, resultSizes: itemSizes(before, ON), newestThinkingChars: thinkingItemChars(reply, ON) });
    // The start line (157,286) minus the fixed part; the cut-back line (78,643)
    // minus it is under the floor, so the floor (8,000).
    expect(on).toEqual({ high: 157_286 - 80_000, low: RESULTS_FLOOR_TOKENS });
    // Results only: the same marks as before, with the thinking left in.
    const off = { high: 157_286 - 90_000, low: RESULTS_FLOOR_TOKENS };
    expect(nextResultsWindow({ contextSize: W, usage, resultSizes: itemSizes(before), newestThinkingChars: thinkingItemChars(reply) })).toEqual(off);
    expect(nextResultsWindow({ contextSize: W, usage, resultSizes: itemSizes(before) })).toEqual(off);
  });

  it("the full check does not count it in the fixed part and again as an item", () => {
    // 180k real, 10k kept items. Its items now: the 1k result and the 10k thinking.
    const usage = { contextTokens: 180_000, scale: 1, keptResultTokens: 10_000 };
    const ms = [...before, reply, { role: "tool", content: "x".repeat(4_000), toolCallId: "b" }];
    // 170k + 11k would pass 92%; counted once it is 160k + 11k, which fits.
    expect(windowIsFull({ contextSize: W, usage, resultSizes: itemSizes(ms, ON), newestThinkingChars: thinkingItemChars(reply, ON) })).toBe(false);
    // Results only: unchanged, 170k + the 2k results at their floor.
    expect(windowIsFull({ contextSize: W, usage, resultSizes: itemSizes(ms), newestThinkingChars: thinkingItemChars(reply) })).toBe(windowIsFull({ contextSize: W, usage, resultSizes: itemSizes(ms) }));
    expect(windowIsFull({ contextSize: W, usage: { ...usage, contextTokens: 190_000 }, resultSizes: itemSizes(ms) })).toBe(true);
  });
});

describe("every reasoning is an item whatever its size; none is not", () => {
  it("absent reasoning counts as nothing, small reasoning counts like big", () => {
    const none = chat([3, 3, 1], { thinking: 0, open: true });
    expect(crossReplyCount(none, W30, ON)).toBe(3);
    expect(resultCount(none, ON)).toBe(7);
    expect(itemSizes(none, ON)).toEqual(Array(7).fill(20_000));
    for (const thinking of [1, 500, 999, 1_000]) {
      const ms = chat([3, 3, 1], { thinking, open: true });
      expect(resultCount(ms, ON)).toBe(14);
      expect(crossReplyCount(ms, W30, ON)).toBe(6);
    }
  });
});

describe("a cut drops results and thinking together, in message order", () => {
  it("a small result and a small thinking block older than the cut both leave their note", () => {
    // Items in order: r0 (small), t0 (small), r1, t1 | r2, t2.
    const ms = chat([2, 1], { open: true });
    ms[1] = { ...ms[1], reasoning: "tiny thought" };
    ms[2] = { ...ms[2], content: "ok" };
    const count = 2;
    expect(oldResults(ms, count, ON)).toEqual([1, 2]);
    // In the order a request is built (shared/api.ts): results, then thinking.
    const thinking = withoutOldThinking(clearOldToolResults(ms, count, ON), count, ON);
    const sent = thinking.messages;
    expect(thinking.dropped).toBe(1);
    expect(thinking.ids).toEqual([thinkingId("tiny thought")]);
    expect(sent[1].reasoning).toBeUndefined();
    // The small result: its own stub, after the small thinking's note.
    expect(sent[2].content).toBe(`${thinkingNote(thinkingId("tiny thought"))}\n\n${toolResultStub("read_file", 2)}`);
    // Everything newer is sent whole.
    expect(sent[3].reasoning).toBe(ms[3].reasoning);
    expect(sent[4].content).toBe(ms[4].content);
  });
});

describe("the reasoning sent is the reasoning the cut keeps", () => {
  it("takes the reasoning off the replies among the oldest items, and says how many", () => {
    const ms = chat([2, 1], { open: true });
    // Items: r0, c0, r1, c1 | r2, c2. The 3 oldest: r0, c0, r1.
    const { messages, dropped } = withoutOldThinking(ms, 3, ON);
    expect(dropped).toBe(2);
    expect(messages.filter((m) => m.reasoning).map((m) => m.reasoning!.slice(0, 3))).toEqual(["r2:"]);
    // Only the notes are added, and the dropped ones are no longer items.
    const unnoted = messages.map((m) => m.content.replace(/^\[App note[^\n]*\]\n\n/, ""));
    expect(unnoted).toEqual(ms.map((m) => m.content));
    expect(resultCount(messages, ON)).toBe(resultCount(ms, ON) - dropped);
    expect(ms.filter((m) => m.reasoning)).toHaveLength(3);
  });

  it("changes nothing with thinking off, or a count of 0", () => {
    const ms = chat([2, 1], { open: true });
    expect(withoutOldThinking(ms, 3)).toEqual({ messages: ms, dropped: 0, ids: [], stayedTokens: 0 });
    expect(withoutOldThinking(ms, 0, ON)).toEqual({ messages: ms, dropped: 0, ids: [], stayedTokens: 0 });
  });

  it("an old reasoning with no spot for its note stays, is not reported dropped, and is weighed as kept", () => {
    // The reply's only result is a skill's, and nothing comes after: no spot.
    const ms: M[] = [
      { role: "user", content: "q" },
      { role: "assistant", content: "", reasoning: "n".padEnd(8_000, "t"), toolCalls: [{ id: "k", name: "load_skill", arguments: "{}" }] },
      { role: "tool", content: "skill text", toolCallId: "k" },
    ];
    const { messages, dropped, ids, stayedTokens } = withoutOldThinking(ms, 1, ON);
    expect(messages).toBe(ms);
    expect(dropped).toBe(0);
    expect(ids).toEqual([]);
    expect(stayedTokens).toBe(2_000);
    // One with a spot beside it: only that one is dropped and named.
    const both: M[] = [
      { role: "user", content: "q" },
      { role: "assistant", content: "", reasoning: "a".padEnd(4_000, "t"), toolCalls: [{ id: "r", name: "read_file", arguments: "{}" }] },
      { role: "tool", content: "file text", toolCallId: "r" },
      ...ms.slice(1),
    ];
    const out = withoutOldThinking(both, 3, ON);
    expect(out.dropped).toBe(1);
    expect(out.ids).toEqual([thinkingId(both[1].reasoning!)]);
    expect(out.messages[3].reasoning).toBe(both[3].reasoning);
    expect(out.stayedTokens).toBe(2_000);
  });
});

describe("a dropped reasoning leaves one note naming its id", () => {
  // Every place a note can sit: a tool result's content, a user message's update.
  const notesIn = (m: M & { update?: string }) => [m.content, m.update ?? ""].join("\n").match(/\[App note/g)?.length ?? 0;
  const idsIn = (ms: (M & { update?: string })[]) => ms.flatMap((m) => [...[m.content, m.update ?? ""].join("\n").matchAll(/id (th-[0-9a-f]{16})\)/g)].map((x) => x[1]));

  it("each dropped block gets exactly one note, on its reply's first result; a kept one gets none", () => {
    const ms = chat([2, 1], { open: true });
    const { messages } = withoutOldThinking(ms, 3, ON);
    const dropped = ms.filter((m, i) => m.reasoning && !messages[i].reasoning);
    const kept = ms.filter((m, i) => m.reasoning && messages[i].reasoning);
    expect(dropped).toHaveLength(2);
    expect(kept).toHaveLength(1);
    const ids = idsIn(messages);
    for (const m of dropped) expect(ids.filter((id) => id === thinkingId(m.reasoning!))).toHaveLength(1);
    for (const m of kept) expect(ids).not.toContain(thinkingId(m.reasoning!));
    // Each note sits on the result right after its reply, never in the reply.
    ms.forEach((m, i) => {
      if (!dropped.includes(m)) return;
      expect(messages[i].content).toBe(m.content);
      expect(messages[i + 1].role).toBe("tool");
      expect(messages[i + 1].content.startsWith(thinkingNote(thinkingId(m.reasoning!)))).toBe(true);
    });
    expect(messages.reduce((n, m) => n + notesIn(m), 0)).toBe(2);
    expect(thinkingNote("th-x")).toContain(THINKING_TOOL);
  });

  it("a reply without calls gets its note in the next user message's update, not its text", () => {
    const reasoning = "a".padEnd(5_000, "t");
    const ms: (M & { update?: string })[] = [
      { role: "user", content: "q1" },
      { role: "assistant", content: "answer", reasoning },
      { role: "user", content: "q2", update: "Chat update: x" },
      { role: "assistant", content: "", reasoning: "b".padEnd(5_000, "t"), toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
      { role: "tool", content: "y".repeat(5_000), toolCallId: "c1" },
    ];
    const { messages, dropped } = withoutOldThinking(ms, 1, ON);
    expect(dropped).toBe(1);
    expect(messages[2].content).toBe("q2");
    expect(messages[2].update).toBe(`Chat update: x\n\n${thinkingNote(thinkingId(reasoning))}`);
    expect(messages.reduce((n, m) => n + notesIn(m), 0)).toBe(1);
  });

  it("a skill's result is passed over, so the note stays in the conversation bucket", () => {
    const reasoning = "s".padEnd(5_000, "t");
    const ms: M[] = [
      { role: "user", content: "q" },
      { role: "assistant", content: "", reasoning, toolCalls: [{ id: "k", name: "load_skill", arguments: "{}" }, { id: "r", name: "read_file", arguments: "{}" }] },
      { role: "tool", content: "skill text", toolCallId: "k" },
      { role: "tool", content: "file text", toolCallId: "r" },
    ];
    const { messages } = withoutOldThinking(ms, 1, ON);
    expect(messages[2].content).toBe("skill text");
    expect(messages[3].content).toBe(`${thinkingNote(thinkingId(reasoning))}\n\nfile text`);
  });

  it("the id comes from the saved text, not the position: the same after the chat's start moves", () => {
    const ms = chat([2, 1, 1], { open: true });
    const first = idsIn(withoutOldThinking(ms, 3, ON).messages);
    // The first reply's messages gone (a later history start): the same block, the same id.
    const later = ms.slice(5);
    const target = later.find((m) => m.reasoning)!;
    const id = thinkingId(target.reasoning!);
    expect(idsIn(withoutOldThinking(later, 1, ON).messages)).toEqual([id]);
    expect(first).toContain(thinkingId(ms[1].reasoning!));
    expect(thinkingId("a")).not.toBe(thinkingId("b"));
  });
});

describe("read-backs of dropped thinking are counted", () => {
  it("counts read_thinking calls naming a dropped id, and nothing else", () => {
    const ms = chat([2, 1], { open: true });
    // The two dropped reasonings' ids: the same ones the notes name.
    const { ids } = withoutOldThinking(ms, 3, ON);
    expect(ids).toHaveLength(2);
    const call = (name: string, args: unknown) => ({ name, arguments: JSON.stringify(args) });
    expect(thinkingReadBacks([call(THINKING_TOOL, { id: ids[0] }), call(THINKING_TOOL, { id: ids[1] })], ids)).toBe(2);
    expect(thinkingReadBacks([call(THINKING_TOOL, { id: ids[0] })], ids)).toBe(1);
    // A well-formed id the request did not drop, and another tool: not read-backs.
    expect(thinkingReadBacks([call(THINKING_TOOL, { id: "th-0000000000000000" })], ids)).toBe(0);
    expect(thinkingReadBacks([call("read_file", { path: ids[0] })], ids)).toBe(0);
    expect(thinkingReadBacks([], ids)).toBe(0);
    // Nothing dropped: nothing counts, whatever was called.
    expect(thinkingReadBacks([call(THINKING_TOOL, { id: ids[0] })], [])).toBe(0);
    // Malformed arguments do not match; the tool reports them itself.
    expect(thinkingReadBacks([{ name: THINKING_TOOL, arguments: "{oops" }], ids)).toBe(0);
  });
});
