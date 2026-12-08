import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  IDLE_MS,
  clearOldToolResults,
  clearedBy,
  crossReplyCount,
  cutAfterFinishedPlan,
  cutWithinReply,
  heavyCount,
  justFinishedPlan,
  requestCount,
  rereads,
  toolResultStub,
  turnCount,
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

  it("never moves back, and a Clear context starts afresh", () => {
    expect(turnCount(chat([10, 3, 0], { ...LIGHT, open: true }), { from: 0, count: 10, lastRequestAt: at(10) }, 0, now)).toBe(10);
    expect(turnCount(ms, { from: 5, count: 3, lastRequestAt: at(1) }, 0, now)).toBe(20);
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

describe("a plan that just finished", () => {
  const now = 1_000_000_000;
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

  it("its tool results are cut at once, warm or not, past what the turn's rules would cut", () => {
    const ms = finished();
    // Warm: answered a minute ago, the cut stood at 0 — the rules would keep everything.
    const warm = { from: 0, count: 0, lastRequestAt: now - 60_000 };
    expect(turnCount(ms, warm, 0, now)).toBe(0);
    const count = cutAfterFinishedPlan(ms, steps("done"), turnCount(ms, warm, 0, now));
    expect(count).toBe(20);
    const out = results(clearOldToolResults(ms, count));
    expect(out.slice(0, 20).every((r) => r === toolResultStub("read_file", 6_000))).toBe(true);
    // The user messages and reply text stay whole.
    expect(clearOldToolResults(ms, count).filter((m) => m.role !== "tool" && !m.toolCalls).map((m) => m.content)).toEqual([
      "plan please",
      "Do step s1",
      "done s1",
      "Do step s2",
      "done s2",
      "The plan is done.",
      "what next?",
    ]);
  });

  it("never moves the saved messages", () => {
    const ms = finished();
    const before = JSON.stringify(ms);
    cutAfterFinishedPlan(ms, steps("done"), 0);
    expect(JSON.stringify(ms)).toBe(before);
  });

  it("a running plan's results are not touched: the turn's rules stand", () => {
    const ms = finished();
    const warm = { from: 0, count: 0, lastRequestAt: now - 60_000 };
    const turn = turnCount(ms, warm, 0, now);
    expect(justFinishedPlan(ms, steps("running"))).toBe(false);
    expect(cutAfterFinishedPlan(ms, steps("running"), turn)).toBe(turn);
    // Nothing is cuttable yet, so the stubs don't appear either.
    expect(results(clearOldToolResults(ms, cutAfterFinishedPlan(ms, steps("running"), turn)))).not.toContain(toolResultStub("read_file", 6_000));
  });

  it("a plan the history doesn't belong to counts as nothing finished", () => {
    const ms = chat([3, 3, 3]);
    expect(justFinishedPlan(ms, steps("done"))).toBe(false);
    expect(cutAfterFinishedPlan(ms, steps("done"), 6)).toBe(6);
  });

  // The chat that started this rule: a real, tool-heavy finished plan (10
  // steps, 536 results, 1.68M characters — 94% tool results) copied into
  // fixtures/. After it finished, the next message failed with context-too-big
  // because the whole history went out. The cut must bring it well under, so
  // the user has room to run compaction by hand when a plan is done.
  it("the real tool-heavy chat: the post-plan request drops from ~420k to ~50k tokens", () => {
    const saved = JSON.parse(readFileSync(new URL("./fixtures/toolHeavyPlanSession.json", import.meta.url), "utf8"));
    const ms: M[] = saved.messages;
    // The shape the failure was about: huge, almost all tool results, plan finished.
    const chars = ms.reduce((n, m) => n + (m.content?.length ?? 0), 0);
    const toolChars = ms.filter((m) => m.role === "tool").reduce((n, m) => n + (m.content?.length ?? 0), 0);
    expect(chars).toBeGreaterThan(1_600_000);
    expect(toolChars / chars).toBeGreaterThan(0.9);
    expect(justFinishedPlan(ms, saved.plan)).toBe(true);
    // Every result in this chat belongs to a finished step, so the cut takes them all.
    expect(cutAfterFinishedPlan(ms, saved.plan, 0)).toBe(ms.filter((m) => m.role === "tool").length);
    const sentMs = clearOldToolResults(ms, cutAfterFinishedPlan(ms, saved.plan, 0));
    const sentChars = sentMs.reduce((n, m) => n + (m.content?.length ?? 0), 0);
    // ~50k tokens: the ~25k of plain text, plus stubs and the small results
    // kept whole. Well under the ~420k the failing request carried.
    expect(sentChars).toBeLessThan(250_000);
    expect(sentChars).toBeGreaterThan(150_000);
    // Text and user messages survive the cut intact.
    const textBefore = ms.filter((m) => m.role !== "tool").map((m) => m.content).join("");
    expect(sentMs.filter((m) => m.role !== "tool").map((m) => m.content).join("")).toBe(textBefore);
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
