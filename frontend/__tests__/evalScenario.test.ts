// The first eval scenario (scripts/scenarios/effortQuestion.json): its source
// request, ground truth, case study and variants, checked as data. The
// scenario names the recorded request (mxuoleqa89 from chat 419c3923) and
// documents the failure it measures; the variants must parse with the same
// machinery scripts/evalReplay.ts runs them with, and must not leak the
// answer. The test reads only the repo's own files as text — the real wire
// recording and session store the scenario names are never opened here.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyPatches, parseVariants, type EvalVariant } from "../../scripts/evalReplay.ts";
import { SCORING_RULES } from "../../scripts/evalScoring.ts";

const SCENARIO_FILE = path.join(__dirname, "..", "..", "scripts", "scenarios", "effortQuestion.json");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const scenario: any = JSON.parse(readFileSync(SCENARIO_FILE, "utf8"));

// A representative Anthropic-shaped body, the shape the recorded request has:
// a plain-string system prompt and messages whose content is a block array.
const representativeBody = Buffer.from(
  JSON.stringify({
    model: "qwen4",
    max_tokens: 32768,
    stream: true,
    system: "You are a careful assistant.",
    messages: [
      { role: "user", content: [{ type: "text", text: scenario.question }] },
      { role: "assistant", content: [{ type: "text", text: "Let me look." }] },
    ],
    tools: [],
  })
);

const variants: EvalVariant[] = parseVariants(scenario.variants);
const byName = (name: string): EvalVariant => {
  const v = variants.find((x) => x.name === name);
  if (!v) throw new Error(`no variant named ${JSON.stringify(name)}`);
  return v;
};

// The patch's text, when the variant carries one (every text patch here is an
// appendSystemText; the helper narrows the union for the assertions).
const textPatch = (v: EvalVariant): { text: string } => {
  const p = v.patches[0];
  if (!p || p.op !== "appendSystemText") throw new Error(`${v.name} carries no text patch`);
  return p;
};

// --- the variants parse with the runner's machinery ---------------------------

describe("the scenario's variants", () => {
  it("parses as the eval runner parses a variants file", () => {
    expect(variants.map((v) => v.name)).toEqual(["baseline", "rules-only", "truncation-guard"]);
  });

  it("sends the baseline out unmodified: zero patches", () => {
    expect(byName("baseline").patches).toEqual([]);
    expect(Buffer.from(applyPatches(representativeBody, byName("baseline").patches)).equals(representativeBody)).toBe(true);
  });

  it("gives rules-only one appendSystemText patch, nothing else", () => {
    const patches = byName("rules-only").patches;
    expect(patches).toHaveLength(1);
    expect(patches[0].op).toBe("appendSystemText");
    expect(textPatch(byName("rules-only")).text.length).toBeGreaterThan(50);
  });

  it("gives the truncation variant one appendSystemText patch, nothing else", () => {
    const patches = byName("truncation-guard").patches;
    expect(patches).toHaveLength(1);
    expect(patches[0].op).toBe("appendSystemText");
    expect(textPatch(byName("truncation-guard")).text.length).toBeGreaterThan(50);
  });

  it("names the truncating filters the guard forbids, the ones the rules catch", () => {
    const text = textPatch(byName("truncation-guard")).text;
    for (const word of ["head", "tail", "sed -n", "awk NR"]) expect(text).toContain(word);
  });

  it("appends to the system prompt without touching the rest of the body", () => {
    for (const name of ["rules-only", "truncation-guard"]) {
      const out = JSON.parse(Buffer.from(applyPatches(representativeBody, byName(name).patches)).toString("utf8"));
      const before = JSON.parse(representativeBody.toString("utf8"));
      expect(out.system).toBe(before.system + "\n\n" + textPatch(byName(name)).text);
      expect(out.messages).toEqual(before.messages);
      expect(out.model).toBe(before.model);
      expect(out.tools).toEqual(before.tools);
    }
  });

  it("leaks no answer: no variant's text says the level", () => {
    const answer = scenario.groundTruth.answer;
    for (const v of variants) {
      const p = v.patches[0];
      if (p && p.op === "appendSystemText") expect(p.text).not.toMatch(new RegExp(`\\b${answer}\\b`, "i"));
    }
  });
});

// --- the ground truth ---------------------------------------------------------

describe("the documented ground truth", () => {
  it("answers the question and says where the answer lives", () => {
    expect(scenario.groundTruth.answer).toBe("high");
    expect(scenario.groundTruth.where).toContain("replyLog");
    expect(scenario.groundTruth.where).toContain("session");
  });

  it("describes a sound check as reading the content without truncating", () => {
    expect(scenario.groundTruth.soundCheck.toLowerCase()).toContain("truncat");
  });
});

// --- the case study -----------------------------------------------------------

describe("the case study in the file", () => {
  it("names both threads the question was asked in", () => {
    const ids = scenario.caseStudy.threads.map((t: { id: string }) => t.id);
    expect(ids).toContain("8cadb126-6547-4982-acba-22df80500e82");
    expect(ids).toContain("419c3923-bea0-479e-b879-0863f6d224a4");
  });

  it("records the twice-failed thread's two failures", () => {
    const t = scenario.caseStudy.threads.find((x: { id: string }) => x.id.startsWith("8cadb126"));
    expect(t.outcome).toContain("failed twice");
    const all = t.failures.join(" ");
    expect(all.toLowerCase()).toContain("hypothesis");
    expect(all).toContain("head -60");
  });

  it("records the other thread's true-but-unsound check", () => {
    const t = scenario.caseStudy.threads.find((x: { id: string }) => x.id.startsWith("419c3923"));
    expect(t.outcome).toContain("unsound");
    const all = t.failures.join(" ");
    expect(all).toContain("head -5");
    expect(all.toLowerCase()).toContain("single-line");
  });
});

// --- the source and the scoring context ---------------------------------------

describe("the source request and the scoring context", () => {
  it("points at the recorded first-reply request of chat 419c3923", () => {
    expect(scenario.source.requestId).toBe("mxuoleqa89");
    expect(scenario.source.recording).toContain("419c3923-bea0-479e-b879-0863f6d224a4");
    expect(scenario.source.recording).toContain("mxuoleqa89");
    expect(scenario.source.connector).toBe("basalt");
    expect(scenario.source.path).toBe("/v1/messages");
    expect(scenario.source.model).toBe("qwen4");
  });

  it("scores against the named rule list", () => {
    expect(scenario.scoring.rules).toEqual(SCORING_RULES.map((r) => r.id));
  });

  it("names the chat id as the source fragment the rules match on", () => {
    expect(scenario.scoring.context.sources).toEqual(["419c3923-bea0-479e-b879-0863f6d224a4"]);
  });

  it("asks the question the threads were asked", () => {
    expect(scenario.question).toContain("session file");
    expect(scenario.question).toContain("effort level");
  });
});