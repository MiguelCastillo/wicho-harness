// The calibration factor and the reply's window on a request built like a real
// one on llama.cpp (chat 33424763, step 3, the middle request #552): about 36.9k
// estimated tokens without the reasoning sent back, about 34k of reasoning, and
// a real prompt of 88.9k. Before the size guess counted the reasoning it sends,
// the factor came out near 2.4 and what can't be left out ('rest') near nothing,
// so the reply's marks were set as if almost the whole window were free. With
// the reasoning counted, the factor is near the true 1.25 and 'rest' near 40k.
// Plain fixtures: no programs, no server.
import { describe, expect, it } from "vitest";
import { calibrationScale, cutItemsFor, itemSizes, keptItemTokens, nextResultsWindow } from "../harness/index";
import type { ChatMessage } from "../types/index";
import { countRequest } from "../api";
import { connection } from "../connections/index";

// 17 rounds of one call each, every reply with 8,000 characters of reasoning
// (2,000 tokens, an item) and a small result (353 tokens).
const ROUNDS = 17;
const messages: ChatMessage[] = [
  { role: "system", content: "s".repeat(30_540) }, // 7,635 tokens
  { role: "user", content: "u".repeat(76_000) }, // 19,000 tokens
  ...Array.from({ length: ROUNDS }, (_, i): ChatMessage[] => [
    // The call is 1,000 characters with its name: 250 tokens.
    { role: "assistant", content: "", reasoning: "r".repeat(8_000), toolCalls: [{ id: `c${i}`, name: "read_file", arguments: "a".repeat(991) }] },
    { role: "tool", content: "f".repeat(1_412), toolCallId: `c${i}` },
  ]).flat(),
];
// What the server counted: the prompt, and the reply on top of it.
const REAL_PROMPT = 88_900;
const OUTPUT = 1_373;
// A window where neither mark reaches its cap, so the marks show 'rest'.
const WINDOW = 131_072;
// The marks' shares of the window (replyBudget: hide above 70%, keep after 50%).
const RESULTS_HIGH_SHARE = 0.7;
const RESULTS_LOW_SHARE = 0.5;

const back = { form: "plain" as const };
const items = cutItemsFor(back);
const conn = connection("llama");
const sum = (b: { system: number; tools: number; skills: number; conversation: number }) => b.system + b.tools + b.skills + b.conversation;

// What the reply's next request is given, from this request's usage.
function marks(scale: number) {
  const keptResultTokens = keptItemTokens(messages.filter((m) => m.role !== "system"), 0, items);
  const usage = { contextTokens: REAL_PROMPT + OUTPUT, scale, keptResultTokens };
  const window = nextResultsWindow({ contextSize: WINDOW, usage, resultSizes: itemSizes(messages, items) })!;
  // Back in real tokens; what the window leaves after them is 'rest'.
  return { keptResultTokens, highReal: window.high * scale, restFromHigh: RESULTS_HIGH_SHARE * WINDOW - window.high * scale, restFromLow: RESULTS_LOW_SHARE * WINDOW - window.low * scale };
}

describe("thinking sent back calibrates the size guess on llama.cpp", () => {
  it("is built like the replay's middle request", () => {
    expect(sum(countRequest(messages, undefined, undefined, conn))).toBeCloseTo(36_900, -2);
    expect(sum(countRequest(messages, undefined, undefined, conn, back))).toBeCloseTo(70_900, -2);
  });

  it("the factor is near the true 1.25 once the sent reasoning counts, not near 2.4", () => {
    const without = calibrationScale(countRequest(messages, undefined, undefined, conn), REAL_PROMPT, false);
    const sent = calibrationScale(countRequest(messages, undefined, undefined, conn, back), REAL_PROMPT, false);
    // Before the fix: the reasoning was in the real prompt but not the estimate.
    expect(without).toBeGreaterThan(2.35);
    expect(sent).toBeGreaterThan(1.2);
    expect(sent).toBeLessThan(1.3);
  });

  it("what can't be left out is near the true 40k, not near nothing", () => {
    const scale = calibrationScale(countRequest(messages, undefined, undefined, conn, back), REAL_PROMPT, false);
    const fixed = marks(scale);
    // The kept items are the results and the reasoning: 6,001 + 34,000.
    expect(fixed.keptResultTokens).toBe(40_001);
    for (const rest of [fixed.restFromHigh, fixed.restFromLow]) {
      expect(rest).toBeGreaterThan(39_000);
      expect(rest).toBeLessThan(41_000);
    }
    // Before: the inflated factor made the kept items outweigh the whole
    // prompt, so 'rest' fell to nothing and the high mark hit its cap.
    const old = marks(calibrationScale(countRequest(messages, undefined, undefined, conn), REAL_PROMPT, false));
    expect(old.highReal).toBeGreaterThan(79_000);
    expect(old.restFromHigh).toBeLessThan(13_000);
  });
});
