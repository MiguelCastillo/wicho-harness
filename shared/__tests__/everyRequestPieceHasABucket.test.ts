// Guard: every piece of a request belongs to exactly one of the four buckets,
// and the four estimates plus the leftover always equal the server's total.
// If a new kind of text is added to the request (a new message role, a new
// bucket) without being assigned, this fails.
import { describe, expect, it } from "vitest";
import { breakdownRows, countBuckets, scaleBuckets, SKILL_TOOL } from "../harness/index";
import type { Buckets, ChatMessage } from "../types/index";
import { countRequest } from "../api";
import { connection } from "../connections/index";

const BUCKETS = ["system", "tools", "skills", "conversation"] as const;
// Every role a message can have (the role type in api.ts). A new role must be
// added here, and so must be given a bucket in countBuckets.
const ROLES: ChatMessage["role"][] = ["system", "user", "assistant", "tool"];
const sum = (b: Buckets) => BUCKETS.reduce((n, k) => n + b[k], 0);

describe("every request piece has a bucket", () => {
  it("the counter answers with exactly the four named buckets", () => {
    const b = countBuckets("s", [{ name: "t" }], [{ role: "user", content: "hi" }]);
    expect(Object.keys(b).sort()).toEqual([...BUCKETS].sort());
  });

  it.each(ROLES)("a %s message of 400 characters is counted in exactly one bucket", (role) => {
    const before = countBuckets("", undefined, []);
    const msg = { role, content: "x".repeat(400), toolCallId: "c1" };
    const after = countBuckets("", undefined, [msg]);
    const grown = BUCKETS.filter((k) => after[k] > before[k]);
    expect(grown).toHaveLength(1);
  });

  it("a tool result goes to skills only when its call was load_skill", () => {
    const calls = (name: string) => [
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name, arguments: "{}" }] },
      { role: "tool", content: "y".repeat(400), toolCallId: "c1" },
    ];
    expect(countBuckets("", undefined, calls(SKILL_TOOL)).skills).toBeGreaterThan(90);
    expect(countBuckets("", undefined, calls("read_file")).skills).toBe(0);
  });

  it("an assistant reply that kept its blocks is counted as they are sent, in conversation", () => {
    const blocks = [
      { type: "thinking", thinking: "t".repeat(4000), signature: "sig" },
      { type: "text", text: "x".repeat(400) },
    ];
    const msg = { role: "assistant", content: "x".repeat(400), blocks } as ChatMessage;
    const asked = (kind: "anthropic" | "llama") => countRequest([msg], undefined, undefined, connection(kind));
    // Claude sends the blocks, so the 4,000 thinking characters count too.
    expect(asked("anthropic").conversation).toBeGreaterThan(1000);
    // llama.cpp never sends blocks: only the text counts.
    expect(asked("llama").conversation).toBeLessThan(200);
    const b = asked("anthropic");
    expect(BUCKETS.filter((k) => b[k] > 0)).toEqual(["conversation"]);
  });

  it("scaled rows add up to the real prompt, and the rows plus the leftover equal the server's total", () => {
    const b = countBuckets("system text ".repeat(50), [{ name: "t", description: "d".repeat(200) }], [
      { role: "user", content: "hello there ".repeat(80) },
    ]);
    const outputTokens = 40;
    const realPrompt = Math.round(sum(b) * 1.8);
    const { buckets, scale } = scaleBuckets(b, realPrompt, false);
    expect(scale).toBeCloseTo(1.8, 1);
    expect(sum(buckets)).toBe(realPrompt);
    // The server's total holds the reply too, so the leftover is the reply tokens.
    const rows = breakdownRows(realPrompt + outputTokens, buckets);
    expect(rows.find((r) => r.key === "leftover")?.tokens).toBe(outputTokens);
    expect(rows.reduce((n, r) => n + r.tokens, 0)).toBe(realPrompt + outputTokens);
  });

  it("a carried tools figure is not rescaled and stays out of the sum", () => {
    const b = countBuckets("system text ".repeat(50), [{ name: "t" }], [{ role: "user", content: "hello ".repeat(100) }]);
    const realPrompt = Math.round((sum(b) - b.tools) * 2);
    const { buckets } = scaleBuckets(b, realPrompt, true);
    expect(buckets.tools).toBe(b.tools);
    expect(sum(buckets) - buckets.tools).toBe(realPrompt);
  });

  it("the estimates plus the leftover equal the server's total, whatever the total", () => {
    const b = countBuckets("system text", [{ name: "t" }], [{ role: "user", content: "hello there" }]);
    for (const total of [0, 1, sum(b), sum(b) + 500]) {
      const rows = breakdownRows(total, b);
      expect(rows.map((r) => r.key)).toEqual([...BUCKETS, "leftover"]);
      // Below the estimates the leftover is 0 and the rows show the estimates.
      expect(rows.reduce((n, r) => n + r.tokens, 0)).toBe(Math.max(total, sum(b)));
    }
  });
});
