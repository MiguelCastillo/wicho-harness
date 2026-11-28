import { describe, expect, it } from "vitest";
import { connection } from "../connections/index";
import { CLEARED_PLACEHOLDER_TOKENS } from "../connections/anthropic";
import { toolResultSizes } from "../state/contextBuckets";

// How each vendor's own clearing of old tool results comes off the context
// buckets. Shared code only asks the connection, handing it the request's tool
// results in sent order and how many the server said it cleared.

const P = CLEARED_PLACEHOLDER_TOKENS;
const claude = connection("anthropic");
const llama = connection("llama");

// Results in sent order: a conversation one, a skill, a conversation one.
const results = [
  { tokens: 100, skill: false },
  { tokens: 300, skill: true },
  { tokens: 50, skill: false },
];
const buckets = { system: 100, tools: 50, skills: 300, conversation: 400 };

describe("accountClearing", () => {
  it("llama.cpp clears nothing: buckets stay as counted", () => {
    expect(llama.accountClearing(buckets, results, 0)).toEqual(buckets);
    expect(llama.accountClearing(buckets, results, 3)).toEqual(buckets);
  });

  it("Claude takes a cleared result off its own bucket, by its own size", () => {
    const out = claude.accountClearing(buckets, results, 1);
    expect(out).toEqual({ system: 100, tools: 50, skills: 300, conversation: 400 - (100 - P) });
  });

  it("a cleared skill result comes off skills only", () => {
    const out = claude.accountClearing(buckets, results, 2);
    expect(out.skills).toBe(300 - (300 - P));
    expect(out.conversation).toBe(400 - (100 - P));
    expect(out.system).toBe(100);
    expect(out.tools).toBe(50);
  });

  it("clearing only the oldest results leaves the newer ones counted", () => {
    expect(claude.accountClearing(buckets, results, 1).skills).toBe(300);
  });

  it("N larger than the results clears them all and no more", () => {
    const out = claude.accountClearing(buckets, results, 50);
    expect(out).toEqual(claude.accountClearing(buckets, results, 3));
    expect(out.skills).toBe(P);
    expect(out.conversation).toBe(400 - (100 - P) - (50 - P));
  });

  it("N 0, negative or unreadable leaves the buckets alone", () => {
    expect(claude.accountClearing(buckets, results, 0)).toEqual(buckets);
    expect(claude.accountClearing(buckets, results, -4)).toEqual(buckets);
    expect(claude.accountClearing(buckets, results, NaN)).toEqual(buckets);
  });

  it("keeps a placeholder per cleared result, and a result smaller than it is not made bigger", () => {
    const tiny = [{ tokens: 2, skill: false }];
    expect(claude.accountClearing({ system: 0, tools: 0, skills: 0, conversation: 2 }, tiny, 1).conversation).toBe(2);
    const out = claude.accountClearing({ system: 0, tools: 0, skills: 0, conversation: 1000 }, [{ tokens: 1000, skill: false }], 1);
    expect(out.conversation).toBe(1000 - (1000 - P));
  });

  it("never goes below zero when the buckets hold less than the results say", () => {
    const out = claude.accountClearing({ system: 1, tools: 1, skills: 10, conversation: 10 }, results, 3);
    expect(out).toEqual({ system: 1, tools: 1, skills: 0, conversation: 0 });
  });

  it("no results to clear changes nothing", () => {
    expect(claude.accountClearing(buckets, [], 5)).toEqual(buckets);
  });
});

describe("toolResultSizes", () => {
  it("lists the tool results in sent order and marks the skills", () => {
    const sizes = toolResultSizes([
      { role: "user", content: "hi" },
      { role: "assistant", content: "", toolCalls: [{ id: "a", name: "read_file" }, { id: "b", name: "load_skill" }] },
      { role: "tool", toolCallId: "a", content: "x".repeat(400) },
      { role: "tool", toolCallId: "b", content: "y".repeat(800) },
    ]);
    expect(sizes).toEqual([{ tokens: 100, skill: false }, { tokens: 200, skill: true }]);
  });
});
