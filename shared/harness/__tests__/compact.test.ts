import { describe, expect, it } from "vitest";
import type { ChatMessage, Model, Usage } from "../../types/index";
import { CHAT_CONTINUE_NOTE, chatHistory, COMPACT_PROMPT_ROOM, COMPACT_REPLY_CAP, COMPACT_REPLY_FLOOR, COMPACT_REPLY_NEEDS, COMPACT_SHARE, compactReplyLimit, MAX_COMPACT_TRIES, mustCompactFirst, nextRequestFull, summaryOf } from "../compact";
import { contextShare } from "../contextShare";
import { WINDOW_FULL_SHARE } from "../toolResults";

const usage = (contextTokens: number): Usage => ({ contextTokens }) as Usage;
const models = [{ id: "m", contextSize: 1000 }, { id: "unknown" }] as Model[];
const user = (content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ role: "user", content, ...extra });
const reply = (content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ role: "assistant", content, ...extra });

describe("contextShare", () => {
  it("is the tokens in context over the window, or 0 when either is unknown", () => {
    expect(contextShare(usage(250), 1000)).toBe(0.25);
    expect(contextShare(null, 1000)).toBe(0);
    expect(contextShare(usage(250), undefined)).toBe(0);
  });
});

describe("the compaction line", () => {
  it("is the window-full line, 92% of the window", () => {
    expect(COMPACT_SHARE).toBe(0.92);
    expect(COMPACT_SHARE).toBe(WINDOW_FULL_SHARE);
  });
});

describe("the compaction reply's output limit", () => {
  it("on a 196,608-token window at 92%, leaves the reply enough room and still fits the window", () => {
    const window = 196_608;
    const limit = compactReplyLimit(window);
    // The prompt at the line, the instruction's room and the reply, thinking
    // included, all fit in the window.
    expect(Math.ceil(COMPACT_SHARE * window) + COMPACT_PROMPT_ROOM + limit).toBeLessThanOrEqual(window);
    expect(limit).toBeGreaterThanOrEqual(COMPACT_REPLY_NEEDS);
    expect(limit).toBe(14_704);
  });

  it("is the cap for an unknown or bigger window, and the floor for a tiny one", () => {
    expect(compactReplyLimit(undefined)).toBe(COMPACT_REPLY_CAP);
    expect(compactReplyLimit(0)).toBe(COMPACT_REPLY_CAP);
    expect(compactReplyLimit(1_000_000)).toBe(COMPACT_REPLY_CAP);
    expect(compactReplyLimit(4_096)).toBe(COMPACT_REPLY_FLOOR);
  });
});

describe("mustCompactFirst", () => {
  it("is for a chat whose last request reached 92% of the window", () => {
    expect(mustCompactFirst(usage(919), models, "m")).toBe(false);
    expect(mustCompactFirst(usage(920), models, "m")).toBe(true);
    expect(mustCompactFirst(usage(1200), models, "m")).toBe(true);
  });

  it("does not guess when the model's window or the usage is unknown", () => {
    expect(mustCompactFirst(usage(10_000), models, "unknown")).toBe(false);
    expect(mustCompactFirst(usage(10_000), models, "gone")).toBe(false);
    expect(mustCompactFirst(null, models, "m")).toBe(false);
    expect(mustCompactFirst(undefined, models, "m")).toBe(false);
  });
});

describe("nextRequestFull", () => {
  const W = 100_000;
  const fixed = { messages: [{ role: "user", content: "x".repeat(400) }] }; // 100 estimated tokens

  it("trimming off: the last real count plus what the round added, against 92%", () => {
    const at = (contextTokens: number, addedChars: number) =>
      nextRequestFull({ contextSize: W, trims: false, usage: { contextTokens, scale: 1 }, addedChars, resultSizes: [], fixed });
    expect(at(91_975, 100)).toBe(true); // 91,975 + 25
    expect(at(91_974, 100)).toBe(false);
  });

  it("trimming off, no real count: the whole request estimated, scaled", () => {
    const est = (resultSizes: number[], scale?: number) => nextRequestFull({ contextSize: W, trims: false, addedChars: 0, resultSizes, fixed: { ...fixed, scale } });
    expect(est([4 * 91_900])).toBe(true); // 100 + 91,900
    expect(est([4 * 91_899])).toBe(false);
    expect(est([4 * 65_700], 1.4)).toBe(true); // (100 + 65,700) × 1.4 = 92,120
    expect(est([4 * 65_600], 1.4)).toBe(false); // (100 + 65,600) × 1.4 = 91,980
  });

  it("trimming on: only when the request, cut to its floor, still passes the line (the window-full test)", () => {
    // Everything that can't be left out is 90,000; the floor here is all of a few small items.
    const on = (contextTokens: number) =>
      nextRequestFull({ contextSize: W, trims: true, usage: { contextTokens, scale: 1, keptResultTokens: 0 }, addedChars: 0, resultSizes: [400, 400], fixed });
    expect(on(91_800)).toBe(false); // 91,800 + 200
    expect(on(91_801)).toBe(true);
    // Heavy items that can be cut don't count past their floor.
    expect(nextRequestFull({ contextSize: W, trims: true, usage: { contextTokens: 150_000, scale: 1, keptResultTokens: 100_000 }, addedChars: 0, resultSizes: Array(50).fill(8_000), fixed })).toBe(false);
    // With no real count the request is cut on its estimate first: never full on a guess.
    expect(nextRequestFull({ contextSize: W, trims: true, addedChars: 0, resultSizes: [4 * 200_000], fixed })).toBe(false);
  });

  it("never decides without a known window", () => {
    for (const trims of [true, false]) {
      expect(nextRequestFull({ trims, usage: { contextTokens: 10_000_000, keptResultTokens: 0 }, addedChars: 0, resultSizes: [], fixed })).toBe(false);
      expect(nextRequestFull({ contextSize: 0, trims, usage: { contextTokens: 10_000_000, keptResultTokens: 0 }, addedChars: 0, resultSizes: [], fixed })).toBe(false);
    }
  });
});

describe("chatHistory", () => {
  const before = [user("old question"), reply("old answer")];
  const open = user("Fix it");
  const round = (id: string): ChatMessage[] => [
    reply("", { toolCalls: [{ id, name: "read_file", arguments: "{}" }] }),
    { role: "tool", content: `r ${id}`, toolCallId: id },
  ];

  it("no compaction in the reply: the messages as they are", () => {
    const ms = [...before, open, ...round("a")];
    expect(chatHistory(ms, 2)).toBe(ms);
  });

  it("after one: the opening message, the request, the summary, the note, then what came after", () => {
    const ms = [
      ...before, open, ...round("a"),
      user("Summarize.", { compaction: true }),
      reply("", { compaction: true, toolCalls: [{ id: "x", name: "read_file", arguments: "{}" }] }),
      { role: "tool", content: "Error: refused", toolCallId: "x", compaction: true },
      reply("The summary.", { compaction: true }),
      ...round("b"),
    ] as ChatMessage[];
    const sent = chatHistory(ms, 2);
    expect(sent.map((m) => m.content)).toEqual(["Fix it", "Summarize.", "The summary.", CHAT_CONTINUE_NOTE, "", "r b"]);
    expect(sent[2].toolCalls).toBeUndefined();
  });

  it("ignores a compaction before the opening message, a step's, and one with no summary", () => {
    const earlier = [user("S", { compaction: true }), reply("old summary", { compaction: true }), open, ...round("a")];
    expect(chatHistory(earlier, 2)).toBe(earlier);
    const step = [open, user("S", { compaction: true, planStep: "s1" }), reply("x", { compaction: true, planStep: "s1" })];
    expect(chatHistory(step, 0)).toBe(step);
    const empty = [open, user("S", { compaction: true }), reply("  ", { compaction: true })];
    expect(chatHistory(empty, 0)).toBe(empty);
  });
});

describe("summaryOf", () => {
  it("finds the request and the reply that follows it", () => {
    const m = [user("a"), reply("b"), user("please summarize", { compaction: true }), reply("the summary", { compaction: true })];
    expect(summaryOf(m)).toEqual({ at: 2, summary: "the summary" });
  });

  it("uses the latest request when there were several", () => {
    const m = [
      user("x", { compaction: true }),
      reply("old", { compaction: true }),
      user("more"),
      user("y", { compaction: true }),
      reply("new", { compaction: true }),
    ];
    expect(summaryOf(m)).toEqual({ at: 3, summary: "new" });
  });

  it("is null when there is no request, or the reply has no text", () => {
    expect(summaryOf([user("a"), reply("b")])).toBeNull();
    expect(summaryOf([user("x", { compaction: true }), reply("  ", { compaction: true })])).toBeNull();
    expect(summaryOf([user("x", { compaction: true })])).toBeNull();
  });

  it("ignores a reply that is only tool calls and the model's other replies", () => {
    const calls = reply("", { compaction: true, toolCalls: [{ id: "c", name: "read_file", arguments: "{}" }] });
    expect(summaryOf([user("x", { compaction: true }), calls])).toBeNull();
    expect(summaryOf([user("x", { compaction: true }), reply("plain")])).toBeNull();
  });
});

describe("retries", () => {
  it("are limited", () => {
    expect(MAX_COMPACT_TRIES).toBe(2);
  });
});
