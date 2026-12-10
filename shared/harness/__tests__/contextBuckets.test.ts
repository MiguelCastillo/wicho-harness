import { describe, expect, it } from "vitest";
import { countBuckets } from "../contextBuckets";
import { toolResultStub, tokensOf } from "../toolResults";

const tools = [{ name: "read_file", description: "Read a file" }];
const skillChat = [
  { role: "user", content: "use the skill" },
  { role: "assistant", content: "", toolCalls: [{ id: "a", name: "load_skill", arguments: '{"name":"x"}' }] },
  { role: "tool", content: "s".repeat(400), toolCallId: "a" },
  { role: "assistant", content: "", toolCalls: [{ id: "b", name: "read_file", arguments: "{}" }] },
  { role: "tool", content: "f".repeat(800), toolCallId: "b" },
];

describe("countBuckets", () => {
  it("puts each piece in exactly one bucket", () => {
    const b = countBuckets("p".repeat(40), tools, skillChat);
    expect(b.system).toBe(10);
    expect(b.tools).toBe(tokensOf(JSON.stringify(tools).length));
    expect(b.skills).toBe(100);
    expect(b.conversation).toBe(
      tokensOf("use the skill".length) + tokensOf("load_skill".length + '{"name":"x"}'.length) + tokensOf("read_file".length + 2) + 200,
    );
  });

  it("counts a skill replaced by the removed note as the note's size", () => {
    const note = toolResultStub("load_skill", 400);
    const chat = skillChat.map((m) => (m.toolCallId === "a" ? { ...m, content: note } : m));
    expect(countBuckets("", undefined, chat).skills).toBe(tokensOf(note.length));
  });

  it("gives tools 0 for none or an empty list", () => {
    expect(countBuckets("s", undefined, []).tools).toBe(0);
    expect(countBuckets("s", [], []).tools).toBe(0);
  });

  it("gives skills 0 when no skill was opened", () => {
    expect(countBuckets("s", tools, skillChat.slice(0, 1).concat(skillChat.slice(3))).skills).toBe(0);
  });

  it("sums to the sum of the parts", () => {
    const system = "p".repeat(40);
    const b = countBuckets(system, tools, skillChat);
    const parts =
      tokensOf(system.length) +
      tokensOf(JSON.stringify(tools).length) +
      skillChat.reduce((n, m) => n + tokensOf(m.content.length + (m.toolCalls ?? []).reduce((k, c) => k + c.name.length + c.arguments.length, 0)), 0);
    expect(b.system + b.tools + b.skills + b.conversation).toBe(parts);
  });
});

import { scaleBuckets } from "../contextBuckets.ts";

describe("scaleBuckets", () => {
  const sum = (b: { system: number; tools: number; skills: number; conversation: number }) => b.system + b.tools + b.skills + b.conversation;
  const est = { system: 100, tools: 200, skills: 50, conversation: 650 };

  it("adds up to the real prompt when the factor is above 1", () => {
    const r = scaleBuckets(est, 1800, false);
    expect(sum(r.buckets)).toBe(1800);
    expect(r.scale).toBeCloseTo(1.8);
  });
  it("adds up to the real prompt when the factor is below 1", () => {
    const r = scaleBuckets(est, 700, false);
    expect(sum(r.buckets)).toBe(700);
    expect(r.scale).toBeCloseTo(0.7);
  });
  it("clamps the factor and uses the clamped one", () => {
    const hi = scaleBuckets(est, 100000, false);
    expect(hi.scale).toBe(3);
    expect(hi.buckets).toEqual({ system: 300, tools: 600, skills: 150, conversation: 1950 });
    const lo = scaleBuckets(est, 100, false);
    expect(lo.scale).toBe(0.5);
    expect(sum(lo.buckets)).toBe(500);
  });
  it("returns the buckets unchanged with no basis", () => {
    for (const real of [undefined, 0, -5, NaN]) expect(scaleBuckets(est, real, false)).toEqual({ buckets: est });
    const zero = { system: 0, tools: 0, skills: 0, conversation: 0 };
    expect(scaleBuckets(zero, 500, false)).toEqual({ buckets: zero });
  });
  it("leaves a carried tools figure alone and out of the sum", () => {
    const r = scaleBuckets(est, 1600, true);
    expect(r.buckets.tools).toBe(200);
    expect(r.buckets.system + r.buckets.skills + r.buckets.conversation).toBe(1600);
    expect(r.scale).toBeCloseTo(2);
  });
  it("keeps skills at 0", () => {
    const r = scaleBuckets({ ...est, skills: 0 }, 1234, false);
    expect(r.buckets.skills).toBe(0);
    expect(sum(r.buckets)).toBe(1234);
  });
  it("never gives a negative bucket and always adds up", () => {
    for (let real = 1; real < 60; real++) {
      const r = scaleBuckets({ system: 3, tools: 1, skills: 0, conversation: 7 }, real, false);
      expect(Object.values(r.buckets).every((n) => n >= 0)).toBe(true);
      if (r.scale !== 0.5 && r.scale !== 3) expect(sum(r.buckets)).toBe(real);
    }
  });
  it("handles tiny buckets", () => {
    const r = scaleBuckets({ system: 1, tools: 0, skills: 0, conversation: 1 }, 5, false);
    expect(sum(r.buckets)).toBe(5);
    expect(r.buckets.tools).toBe(0);
  });
});

import { exactBuckets } from "../contextBuckets.ts";
describe("exactBuckets", () => {
  const stored = { system: 100, tools: 100, skills: 300, conversation: 700 };
  it("adds up to the real prompt and splits the rest by the stored ratio", () => {
    const r = exactBuckets(5000, 800, 600, stored, true);
    expect(r.system + r.tools + r.skills + r.conversation).toBe(5000);
    expect(r.skills).toBe(Math.round(3600 * 0.3));
  });
  it("leaves tools out of the subtraction when the request carried none", () => {
    const r = exactBuckets(5000, 800, 600, stored, false);
    expect(r.skills + r.conversation).toBe(4200);
    expect(r.tools).toBe(600);
  });
  it("never goes below zero", () => {
    expect(exactBuckets(100, 800, 600, stored, true)).toEqual({ system: 800, tools: 600, skills: 0, conversation: 0 });
  });
  it("puts it all in the conversation when the stored pair is empty", () => {
    expect(exactBuckets(1000, 100, 100, { system: 1, tools: 1, skills: 0, conversation: 0 }, true).conversation).toBe(800);
  });
});

import { calibrationScale, SCALE_MAX, SCALE_MIN } from "../contextBuckets.ts";
describe("calibrationScale", () => {
  // The estimate of the request that was sent, split the way countBuckets does.
  const est = (system: number, tools: number, conversation: number) => ({ system, tools, skills: 0, conversation });
  it("is about 1.414 for the run the server refused (real 196,772 against an estimate of 139,160)", () => {
    expect(calibrationScale(est(7_920, 4_100, 127_140), 196_772, false)).toBeCloseTo(1.414, 3);
  });
  it("is about 1.1 for prose-heavy content", () => {
    expect(calibrationScale(est(3_000, 2_000, 95_000), 110_000, false)).toBeCloseTo(1.1, 5);
  });
  it("is 1 when there is no real count or nothing was estimated", () => {
    for (const real of [undefined, 0, -5, NaN]) expect(calibrationScale(est(100, 200, 700), real, false)).toBe(1);
    expect(calibrationScale(est(0, 0, 0), 5_000, false)).toBe(1);
  });
  it("is kept between the lowest and highest factor", () => {
    expect(calibrationScale(est(100, 200, 700), 1_000_000, false)).toBe(SCALE_MAX);
    expect(calibrationScale(est(100, 200, 700), 10, false)).toBe(SCALE_MIN);
  });
  it("leaves a carried tools figure out of the estimate", () => {
    expect(calibrationScale(est(100, 200, 700), 1_600, true)).toBeCloseTo(2, 5);
  });
});
