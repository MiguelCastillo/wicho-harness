import { describe, expect, it } from "vitest";
import {
  IDLE_MS,
  clearOldToolResults,
  clearedBy,
  crossReplyCount,
  cutWithinReply,
  heavyCount,
  justFinishedPlan,
  nextResultsWindow,
  replyBudget,
  tokensOf,
  replyWindow,
  requestCount,
  rereads,
  toolResultStub,
  turnCount,
  windowIsFull,
} from "../toolResults.ts";

type M = { role: string; content: string; toolCalls?: { id: string; name: string; arguments: string }[]; toolCallId?: string; planStep?: string };

// A chat: one entry per reply, the number of tool calls it made. Each result
// is `size` characters. The last reply is still going when `open` is set (no
// closing text yet).
function chat(replies: number[], { size = 20_000, open = false } = {}): M[] {
  const out: M[] = [];
  let id = 0;
  replies.forEach((calls, r) => {
    out.push({ role: "user", content: `message ${r}` });
    for (let i = 0; i < calls; i++, id++) {
      out.push({ role: "assistant", content: "", toolCalls: [{ id: `c${id}`, name: "read_file", arguments: `{"path":"f${id}"}` }] });
      out.push({ role: "tool", content: `${id}:`.padEnd(size, "x"), toolCallId: `c${id}` });
    }
    if (!(open && r === replies.length - 1)) out.push({ role: "assistant", content: `reply ${r}` });
  });
  return out;
}
const results = (ms: M[]) => ms.filter((m) => m.role === "tool").map((m) => m.content);
const sent = (ms: M[], turn?: number) => clearOldToolResults(ms, requestCount(ms, turn));
// Light results (about 1.5k tokens each), so no reply is heavy on its own.
const LIGHT = { size: 6_000 };

describe("what the cut would leave out now", () => {
  it("nothing while the chat is short", () => {
    expect(crossReplyCount(chat([3, 3, 3], { size: 100 }))).toBe(0);
  });

  it("past the threshold, the results of the replies before the last one", () => {
    expect(crossReplyCount(chat([3, 3, 2, 1], { open: true }))).toBe(6);
    const out = results(sent(chat([3, 3, 2, 1], { open: true })));
    expect(out.slice(0, 6)).toEqual(Array.from({ length: 6 }, () => toolResultStub("read_file", 20_000)));
    expect(out.slice(6).every((r) => r.length === 20_000)).toBe(true);
    expect(out[0]).toMatch(/a new call returns current content, not what was here before/);
  });

  it("never changes the messages it was given (the saved chat)", () => {
    const ms = chat([3, 3, 3]);
    const before = JSON.stringify(ms);
    sent(ms);
    expect(JSON.stringify(ms)).toBe(before);
  });

  it("keeps short results whole: a stub in their place would save nothing", () => {
    const ms = chat([3, 3, 3]);
    ms[2] = { ...ms[2], content: "short output ".repeat(50) };
    expect(results(clearOldToolResults(ms, 3))[0]).toBe("short output ".repeat(50));
  });
});

describe("when the cut moves: once per turn, from what the chat saved", () => {
  const now = 1_000_000_000;
  const at = (minutesAgo: number) => now - minutesAgo * 60_000;
  const ms = chat([10, 10, 3, 0], { ...LIGHT, open: true });

  it("the first time a chat is long, it starts where the rule says", () => {
    expect(turnCount(ms, undefined, 0, now)).toBe(20);
  });

  it("stays where it was while the cache is warm (answered within five minutes)", () => {
    expect(turnCount(ms, { from: 0, count: 10, lastRequestAt: at(2) }, 0, now)).toBe(10);
  });

  it("moves once the cache has gone (idle five minutes or more)", () => {
    expect(turnCount(ms, { from: 0, count: 10, lastRequestAt: now - IDLE_MS }, 0, now)).toBe(20);
  });

  it("moves while warm too when enough has piled up behind it", () => {
    const heavy = chat([10, 10, 10, 3, 0], { size: 20_000, open: true });
    // 20 results of about 5k tokens each wait behind a cut at 10: past 50k.
    expect(turnCount(heavy, { from: 0, count: 10, lastRequestAt: at(1) }, 0, now)).toBe(30);
  });

  it("never moves back", () => {
    expect(turnCount(chat([10, 3, 0], { ...LIGHT, open: true }), { from: 0, count: 10, lastRequestAt: at(10) }, 0, now)).toBe(10);
  });

  it("starts afresh when the history start has moved, as after a compaction", () => {
    // The saved cut was made from the old history start (0). A compaction moves
    // the start to the request for the summary (here 5) and keeps every message,
    // so the saved cut belongs to another start and is ignored, even while warm.
    expect(turnCount(ms, { from: 0, count: 3, lastRequestAt: at(1) }, 5, now)).toBe(20);
    // The same saved cut still holds while the history start has not moved.
    expect(turnCount(ms, { from: 0, count: 3, lastRequestAt: at(1) }, 0, now)).toBe(3);
  });

  it("within a turn, each request starts exactly as the one before it did", () => {
    for (let calls = 1; calls < 6; calls++) {
      const before = sent(chat([10, 10, calls], { ...LIGHT, open: true }), 10);
      const after = sent(chat([10, 10, calls + 1], { ...LIGHT, open: true }), 10);
      expect(JSON.stringify(after.slice(0, before.length))).toBe(JSON.stringify(before));
    }
  });
});

describe("one heavy turn", () => {
  it("is cut by weight: past 30k tokens kept, down to under 10k", () => {
    // 20k characters is about 5k tokens: the seventh result passes 30k.
    expect(cutWithinReply(Array(6).fill(20_000))).toBe(0);
    expect(cutWithinReply(Array(7).fill(20_000))).toBe(5);
    expect(cutWithinReply(Array(200).fill(400))).toBe(0);
    expect(cutWithinReply([20_000, 20_000, 400_000])).toBe(2);
  });

  it("leaves out everything before the turn too, and goes further than the turn's count", () => {
    const ms = chat([2, 7], { open: true });
    expect(heavyCount(ms)).toBe(2 + 5);
    expect(requestCount(ms, 0)).toBe(7);
  });

  it("moves rarely: each request starts as the last one did, but at a handful of moves", () => {
    let moves = 0;
    for (let calls = 1; calls < 30; calls++) {
      const a = requestCount(chat([calls], { open: true }), 0);
      const b = requestCount(chat([calls + 1], { open: true }), 0);
      if (a !== b) moves++;
      else {
        const before = clearOldToolResults(chat([calls], { open: true }), a);
        const after = clearOldToolResults(chat([calls + 1], { open: true }), b);
        expect(JSON.stringify(after.slice(0, before.length))).toBe(JSON.stringify(before));
      }
    }
    expect(moves).toBeLessThanOrEqual(7);
  });
});

describe("the results budget is what the window has left after what can't be hidden", () => {
  const W = 196_608;

  it("is the two caps when nothing else is held", () => {
    expect(replyBudget({ window: W, nonResultReal: 0, floor: 8_000 })).toEqual({ high: 80_000, low: 40_000 });
  });

  it("shrinks with what can't be hidden: 70% and 50% of the window minus it", () => {
    expect(replyBudget({ window: W, nonResultReal: 75_000, floor: 8_000 })).toEqual({ high: 62_625, low: 23_304 });
  });

  it("the failed run's 69,000 real tokens of fixed parts leave far less than the old 112,000", () => {
    // system 11.2k + tools 5.8k + the model's own 58k.
    const b = replyBudget({ window: W, nonResultReal: 75_000, floor: 8_000 });
    expect(b.high).toBeLessThan(112_000);
    expect(75_000 + b.high).toBeLessThan(0.92 * W);
  });

  it("never goes below the floor, however much can't be hidden", () => {
    expect(replyBudget({ window: W, nonResultReal: 150_000, floor: 8_000 })).toEqual({ high: 8_000, low: 8_000 });
    expect(replyBudget({ window: W, nonResultReal: 500_000, floor: 12_345 })).toEqual({ high: 12_345, low: 12_345 });
    // A bigger floor wins over a smaller share too.
    expect(replyBudget({ window: W, nonResultReal: 100_000, floor: 30_000 })).toEqual({ high: 37_625, low: 30_000 });
  });

  it("is the fixed 30,000 and 10,000 with no window or no count", () => {
    expect(replyBudget({ nonResultReal: 5_000, floor: 8_000 })).toEqual({ high: 30_000, low: 10_000 });
    expect(replyBudget({ window: 0, nonResultReal: 5_000 })).toEqual({ high: 30_000, low: 10_000 });
    expect(replyBudget({ window: NaN, nonResultReal: 5_000 })).toEqual({ high: 30_000, low: 10_000 });
    expect(replyBudget({ window: W })).toEqual({ high: 30_000, low: 10_000 });
    expect(replyBudget({ window: W, nonResultReal: NaN })).toEqual({ high: 30_000, low: 10_000 });
    expect(replyBudget({ window: W, nonResultReal: 5_000 }).high).toBeGreaterThan(30_000);
  });
});

describe("the window of one reply follows the model's context size", () => {
  it("is 40% and 20% of a known size, held under 80,000 and 40,000", () => {
    expect(replyWindow(64_000)).toEqual({ high: 25_600, low: 12_800 });
    expect(replyWindow(128_000)).toEqual({ high: 51_200, low: 25_600 });
    expect(replyWindow(196_608)).toEqual({ high: 78_643, low: 39_321 });
    expect(replyWindow(200_000)).toEqual({ high: 80_000, low: 40_000 });
    expect(replyWindow(1_000_000)).toEqual({ high: 80_000, low: 40_000 });
  });

  it("is the fixed 30,000 and 10,000 when the size is missing, zero or not a number", () => {
    expect(replyWindow(undefined)).toEqual({ high: 30_000, low: 10_000 });
    expect(replyWindow()).toEqual({ high: 30_000, low: 10_000 });
    for (const bad of [0, -5, NaN, Infinity]) expect(replyWindow(bad)).toEqual({ high: 30_000, low: 10_000 });
  });

  it("a big window keeps what the fixed one would have left out", () => {
    const big = replyWindow(196_608);
    // 20k characters is about 5k tokens: 7 of them pass 30k but not 78,643.
    expect(cutWithinReply(Array(7).fill(20_000))).toBe(5);
    expect(cutWithinReply(Array(7).fill(20_000), big)).toBe(0);
    const ms = chat([2, 7], { open: true });
    expect(heavyCount(ms)).toBe(7);
    expect(heavyCount(ms, big)).toBe(0);
    expect(requestCount(ms, 0, big)).toBe(0);
    // Left out, the window is the fixed one, as before.
    expect(requestCount(ms, 0, undefined)).toBe(requestCount(ms, 0));
  });

  it("the cut moves only when the high mark is passed, and then back to the low mark", () => {
    const big = replyWindow(196_608);
    // 5k tokens each: 15 results are 75k (under 78,643), the sixteenth passes it.
    expect(cutWithinReply(Array(15).fill(20_000), big)).toBe(0);
    // 16 x 5k = 80k kept, cut back to under 39,321: 9 go, 7 (35k) stay.
    expect(cutWithinReply(Array(16).fill(20_000), big)).toBe(9);
    // The seventeenth result doesn't move it: 8 of them + 7 more are under the high mark again.
    expect(cutWithinReply(Array(17).fill(20_000), big)).toBe(9);
    expect(cutWithinReply(Array(23).fill(20_000), big)).toBe(9);
  });
});

describe("a plan that just finished", () => {
  // One finished plan: the user message, two steps of ten 6k-character reads
  // each, the plan's closing message, then the next user message.
  const finished = () => {
    const ms: M[] = [{ role: "user", content: "plan please" }];
    let id = 0;
    for (const step of ["s1", "s2"]) {
      ms.push({ role: "user", content: `Do step ${step}`, planStep: step });
      for (let i = 0; i < 10; i++, id++) {
        ms.push({ role: "assistant", content: "", toolCalls: [{ id: `c${id}`, name: "read_file", arguments: "{}" }], planStep: step });
        ms.push({ role: "tool", content: "x".repeat(6_000), toolCallId: `c${id}`, planStep: step });
      }
      ms.push({ role: "assistant", content: `done ${step}`, planStep: step });
    }
    ms.push({ role: "assistant", content: "The plan is done." });
    ms.push({ role: "user", content: "what next?" });
    return ms;
  };
  const steps = (status: "done" | "running") => [
    { id: "s1", text: "One", status },
    { id: "s2", text: "Two", status },
  ];

  it("all steps done and their messages in the history: finished", () => {
    expect(justFinishedPlan(finished(), steps("done"))).toBe(true);
  });

  it("a running plan has not finished", () => {
    expect(justFinishedPlan(finished(), steps("running"))).toBe(false);
  });

  it("a plan the history doesn't belong to counts as nothing finished", () => {
    expect(justFinishedPlan(chat([3, 3, 3]), steps("done"))).toBe(false);
  });
});

describe("counting what was left out, for the usage log", () => {
  it("counts the results and roughly the tokens left out, net of their stubs", () => {
    const c = clearedBy(chat([3, 3, 2]), 3, { skipSmall: true });
    expect(c.results).toBe(3);
    // 20k characters is 5,000 tokens; a stub is a few dozen.
    expect(c.tokens).toBeGreaterThan(3 * 4_900);
    expect(c.tokens).toBeLessThan(3 * 5_000);
    expect(c.calls[0]).toEqual({ name: "read_file", arguments: '{"path":"f0"}' });
  });

  it("on llama.cpp, a short result kept whole isn't counted; Anthropic clears it, so it is there", () => {
    const ms = chat([3, 3, 2]);
    ms[2] = { ...ms[2], content: "short" };
    expect(clearedBy(ms, 3, { skipSmall: true }).results).toBe(2);
    expect(clearedBy(ms, 3, { skipSmall: false }).results).toBe(3);
  });

  it("a re-read is the same tool with the same arguments as one left out, whatever the spacing", () => {
    const c = clearedBy(chat([3, 3, 2]), 3, { skipSmall: true });
    expect(
      rereads(c, [
        { name: "read_file", arguments: '{ "path": "f1" }' },
        { name: "read_file", arguments: '{"path":"f9"}' },
        { name: "grep", arguments: '{"path":"f1"}' },
      ]),
    ).toBe(1);
  });
});

describe("the marks for a reply's next request, from what its last one really cost", () => {
  const W = 196_608;
  // A reply of `n` results of 1,000 estimated tokens each (4,000 characters).
  const sizes = (n: number) => Array.from({ length: n }, () => 4_000);
  const keptAfter = (sz: number[], window: { high: number; low: number }) => sz.slice(cutWithinReply(sz, window)).reduce((n, c) => n + tokensOf(c), 0);

  it("works out nothing without a window, a real count, or the kept-results figure", () => {
    const usage = { contextTokens: 150_000, scale: 1.4, keptResultTokens: 50_000 };
    expect(nextResultsWindow({ usage, resultSizes: [] })).toBeUndefined();
    expect(nextResultsWindow({ contextSize: 0, usage, resultSizes: [] })).toBeUndefined();
    expect(nextResultsWindow({ contextSize: W, resultSizes: [] })).toBeUndefined();
    expect(nextResultsWindow({ contextSize: W, usage: { ...usage, contextTokens: 0 }, resultSizes: [] })).toBeUndefined();
    expect(nextResultsWindow({ contextSize: W, usage: { contextTokens: 150_000, scale: 1.4 }, resultSizes: [] })).toBeUndefined();
  });

  it("counts everything that is not a kept result as what can't be hidden, and gives the marks in estimates", () => {
    // 75,000 real that can't go: 140,000 real prompt with 50,000 estimated results at 1.3.
    const w = nextResultsWindow({ contextSize: W, usage: { contextTokens: 75_000 + 65_000, scale: 1.3, keptResultTokens: 50_000 }, resultSizes: sizes(50) })!;
    // The budget is 62,625 / 23,304 real tokens, divided by the scale to estimates.
    expect(w).toEqual({ high: Math.floor(62_625 / 1.3), low: Math.floor(23_304 / 1.3) });
  });

  it("with no scale reported the estimate is taken as real", () => {
    expect(nextResultsWindow({ contextSize: W, usage: { contextTokens: 75_000 + 50_000, keptResultTokens: 50_000 }, resultSizes: [] })).toEqual({ high: 62_625, low: 23_304 });
  });

  it("never goes below the floor: the last three results, or 8,000 real tokens", () => {
    const full = { contextTokens: 190_000, scale: 1.4, keptResultTokens: 10_000 };
    // Nothing can be kept by the budget; the floor is 8,000 real, 5,714 estimated.
    expect(nextResultsWindow({ contextSize: W, usage: full, resultSizes: sizes(10) })).toEqual({ high: Math.floor(8_000 / 1.4), low: Math.floor(8_000 / 1.4) });
    // Three results of 10,000 estimated tokens are 42,000 real, more than 8,000.
    expect(nextResultsWindow({ contextSize: W, usage: full, resultSizes: [40_000, 40_000, 40_000, 40_000] })).toEqual({ high: 30_000, low: 30_000 });
  });

  // The failed run on chat 0b56dd84: system 11.2k, tools 5.8k, the model's own
  // text 58k, results kept by the fixed marks about 112k real, at a scale of 1.414.
  describe("the run that was refused", () => {
    const keptEst = 78_000;
    const kept = Math.round(keptEst * 1.414);
    const usage = { contextTokens: 11_200 + 5_800 + 58_000 + kept, scale: 1.414, keptResultTokens: keptEst };
    const rest = usage.contextTokens - kept;

    it("the fixed marks leave the next request above 92% of the window", () => {
      const left = keptAfter(sizes(78), replyWindow(W));
      expect(rest + left * 1.414).toBeGreaterThan(0.92 * W);
    });

    it("the marks from the real count leave it well under 92%", () => {
      const w = nextResultsWindow({ contextSize: W, usage, resultSizes: sizes(78) })!;
      const left = keptAfter(sizes(78), w);
      expect(left).toBeLessThan(keptAfter(sizes(78), replyWindow(W)));
      expect(rest + left * 1.414).toBeLessThan(0.92 * W);
    });
  });

  it("code-heavy content (scale 1.4) hides more than prose (1.1) and both stay under the window", () => {
    const run = (scale: number) => {
      const w = nextResultsWindow({ contextSize: W, usage: { contextTokens: 75_000 + Math.round(50_000 * scale), scale, keptResultTokens: 50_000 }, resultSizes: sizes(50) })!;
      const cut = cutWithinReply(sizes(50), w);
      return { cut, total: 75_000 + keptAfter(sizes(50), w) * scale };
    };
    const code = run(1.4);
    const prose = run(1.1);
    expect(code.cut).toBeGreaterThan(prose.cut);
    expect(code.total).toBeLessThan(W);
    expect(prose.total).toBeLessThan(W);
  });
});

describe("whether a reply's next request cannot fit", () => {
  const W = 196_608;
  const sizes = (n: number) => Array.from({ length: n }, () => 4_000);
  // 1,000 estimated tokens a result, at a scale of 1.414: 1,414 real each.
  const usage = (rest: number, results = 50) => ({ contextTokens: rest + Math.round(results * 1_000 * 1.414), scale: 1.414, keptResultTokens: results * 1_000 });

  it("the refused run (system 11.2k, tools 5.8k, the model's text 58k) fits once its results are left out", () => {
    expect(windowIsFull({ contextSize: W, usage: usage(11_200 + 5_800 + 58_000, 78), resultSizes: sizes(78) })).toBe(false);
  });

  it("fires when what can't be left out plus the results' floor passes 92% of the window", () => {
    // 0.92 × 196,608 = 180,879. The floor is the last three results, 4,242 real, but 8,000 at least.
    expect(windowIsFull({ contextSize: W, usage: usage(173_000), resultSizes: sizes(50) })).toBe(true);
    expect(windowIsFull({ contextSize: W, usage: usage(172_000), resultSizes: sizes(50) })).toBe(false);
  });

  it("counts the floor as the last three results when they are bigger than 8,000 real tokens", () => {
    const big = [40_000, 40_000, 40_000]; // 30,000 estimated, 42,420 real
    expect(windowIsFull({ contextSize: W, usage: usage(140_000, 1), resultSizes: big })).toBe(true);
    expect(windowIsFull({ contextSize: W, usage: usage(130_000, 1), resultSizes: big })).toBe(false);
  });

  it("counts no more than the results there are", () => {
    // One 400-character result is 100 estimated tokens: far under the 8,000 floor.
    expect(windowIsFull({ contextSize: W, usage: usage(178_000, 1), resultSizes: [400] })).toBe(false);
    expect(windowIsFull({ contextSize: W, usage: usage(178_000, 1), resultSizes: sizes(10) })).toBe(true);
  });

  it("never fires without a known window or a real count: the request goes as before", () => {
    const u = usage(190_000);
    expect(windowIsFull({ usage: u, resultSizes: sizes(50) })).toBe(false);
    expect(windowIsFull({ contextSize: 0, usage: u, resultSizes: sizes(50) })).toBe(false);
    expect(windowIsFull({ contextSize: W, resultSizes: sizes(50) })).toBe(false);
    expect(windowIsFull({ contextSize: W, usage: { contextTokens: 190_000, scale: 1.4 }, resultSizes: sizes(50) })).toBe(false);
  });
});
