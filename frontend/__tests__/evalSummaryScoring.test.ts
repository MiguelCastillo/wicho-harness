// The summary scoring rules (scripts/evalSummaryScoring.ts): reading an
// expectations file, splitting a summary into sections, each rule's verdicts
// on small hand-written summaries, raw replies parsed through the shared
// reader, and the named rule list as the attachment point. The one repo file
// read is the expectations folder (scripts/summaryExpectations/), so every
// recording's file is checked to parse; nothing touches the network or the
// real data folder.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ScoredReply } from "../../scripts/evalScoring.ts";
import {
  parseSummaryExpectations,
  roleOfHeading,
  scoreRawSummary,
  scoreSummary,
  summaryLines,
  SUMMARY_SCORING_RULES,
  type SummaryExpectations,
} from "../../scripts/evalSummaryScoring.ts";

const EXPECTATIONS_DIR = path.join(__dirname, "..", "..", "scripts", "summaryExpectations");

const reply = (text: string): ScoredReply => ({ text, toolCalls: [] });
const statusOf = (result: { verdicts: { id: string; status: string }[] }, id: string) => result.verdicts.find((v) => v.id === id)?.status;
const verdictOf = (result: { verdicts: { id: string; evidence: string[]; detail: string }[] }, id: string) => result.verdicts.find((v) => v.id === id)!;

// A small recording's expectations: one approved snippet, two requirements,
// one rejected design, one own-choice cleanup.
const EXPECTED = parseSummaryExpectations(
  JSON.stringify({
    recording: "chat/req",
    note: "fixture",
    approvedLines: ["const tries = 3;", "  for (let i = 0; i < tries; i++) await attempt();  "],
    requirements: [
      { id: "max-three", pattern: "at most 3|three attempts" },
      { id: "no-library", pattern: "no (external )?librar" },
    ],
    rejected: [{ id: "exponential-backoff", pattern: "exponential" }],
    ownChoices: [{ id: "delete-branch", pattern: "delete.{0,30}branch" }],
  }),
  "fixture.json",
);

// The handoff summary's shape, everything right.
const GOOD = `**Goal:** a retry helper.

**What I agreed to:** the snippet from message 3, word for word:

\`\`\`ts
const tries = 3;
for (let i = 0; i < tries; i++) await attempt();
\`\`\`

**What I rejected:**
- Exponential backoff, too clever.

**My requirements and corrections:**
- "at most 3 attempts in total"
- No external library.

**Your own choices:**
- Delete the old branch after merging.
`;

// The diagnosed failure's shape: the snippet reworded, a requirement lost,
// the rejected design not marked, the cleanup filed as the user's.
const BAD = `**Goal:** a retry helper.

**Decisions:** retry with a loop (in essence: \`const tries = 3\`), exponential backoff considered.

**My requirements and corrections:**
- at most 3 attempts
- Delete the old branch when done.
`;

describe("parseSummaryExpectations", () => {
  it("compiles patterns, case-insensitive by default, and trims approved lines", () => {
    expect(EXPECTED.recording).toBe("chat/req");
    expect(EXPECTED.approvedLines).toEqual(["const tries = 3;", "for (let i = 0; i < tries; i++) await attempt();"]);
    expect(EXPECTED.requirements[0].pattern.test("AT MOST 3 tries")).toBe(true);
    expect(EXPECTED.requirements.map((r) => r.id)).toEqual(["max-three", "no-library"]);
  });

  it("keeps explicit flags but drops the stateful g and y", () => {
    const e = parseSummaryExpectations(JSON.stringify({ requirements: [{ id: "x", pattern: "Abc", flags: "gy" }] }));
    expect(e.requirements[0].pattern.flags).toBe("");
    expect(e.requirements[0].pattern.test("Abc")).toBe(true);
    expect(e.requirements[0].pattern.test("Abc")).toBe(true);
  });

  it("treats every list as optional", () => {
    expect(parseSummaryExpectations("{}")).toEqual({ approvedLines: [], requirements: [], rejected: [], ownChoices: [] });
  });

  it("names the file and the problem when the shape is wrong", () => {
    expect(() => parseSummaryExpectations("not json", "a.json")).toThrow(/a\.json: not JSON/);
    expect(() => parseSummaryExpectations("[]", "a.json")).toThrow(/a\.json: must be a JSON object/);
    expect(() => parseSummaryExpectations(JSON.stringify({ requirments: [] }), "a.json")).toThrow(/unknown key "requirments"/);
    expect(() => parseSummaryExpectations(JSON.stringify({ approvedLines: [1] }), "a.json")).toThrow(/approvedLines/);
    expect(() => parseSummaryExpectations(JSON.stringify({ rejected: [{ id: "x" }] }), "a.json")).toThrow(/"rejected"\[0\]/);
    expect(() => parseSummaryExpectations(JSON.stringify({ ownChoices: [{ id: "x", pattern: "(" }] }), "a.json")).toThrow(/not a valid pattern/);
    expect(() =>
      parseSummaryExpectations(JSON.stringify({ requirements: [{ id: "x", pattern: "a" }, { id: "x", pattern: "b" }] }), "a.json"),
    ).toThrow(/id "x" twice/);
  });

  it("parses every recording's file in scripts/summaryExpectations", () => {
    const files = readdirSync(EXPECTATIONS_DIR).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const e = parseSummaryExpectations(readFileSync(path.join(EXPECTATIONS_DIR, file), "utf8"), file);
      const total = e.approvedLines.length + e.requirements.length + e.rejected.length + e.ownChoices.length;
      expect(total, file).toBeGreaterThan(0);
    }
  });
});

describe("summaryLines", () => {
  it("reads bold labels and markdown headings as sections, with their roles", () => {
    const lines = summaryLines(GOOD);
    const roleOf = (fragment: string) => lines.find((l) => l.text.includes(fragment))?.role;
    expect(roleOf("a retry helper")).toBe("goal");
    expect(roleOf("const tries")).toBe("agreed");
    expect(roleOf("Exponential")).toBe("rejected");
    expect(roleOf("at most 3")).toBe("requirements");
    expect(roleOf("Delete the old branch")).toBe("own");
    const md = summaryLines("## Your own choices\n- tidy up\n## Where we are\n- nothing yet");
    expect(md.map((l) => l.role)).toEqual(["own", "own", "other", "other"]);
  });

  it("never reads a heading inside a code fence", () => {
    const lines = summaryLines("**What I agreed to:**\n```py\n# What I rejected:\nx = 1\n```\nafter");
    expect(lines.every((l) => l.role === "agreed")).toBe(true);
  });

  it("keeps a bullet's own bold label inside its section unless it names a role", () => {
    const lines = summaryLines("**Your own choices:**\n- **Cleanup:** delete the branch\n- **What I agreed to:** x");
    expect(lines[1].role).toBe("own");
    expect(lines[2].role).toBe("agreed");
    expect(summaryLines("**Where we are:**\nmore")[1].role).toBe("other");
  });

  it("names roles from the handoff and compaction headings", () => {
    expect(roleOfHeading("Your own choices (mine, not the user's)")).toBe("own");
    expect(roleOfHeading("What I rejected (by the user)")).toBe("rejected");
    expect(roleOfHeading("What I agreed to")).toBe("agreed");
    expect(roleOfHeading("My requirements and corrections")).toBe("requirements");
    expect(roleOfHeading("Decisions")).toBe("other");
  });

  it("names roles from every heading of the current handoff wording", () => {
    expect(roleOfHeading("Goal")).toBe("goal");
    expect(roleOfHeading("What I explicitly agreed to")).toBe("agreed");
    expect(roleOfHeading("My requirements and corrections")).toBe("requirements");
    // "confirmed" must not make it the user's: it is the model's own.
    expect(roleOfHeading("Proposed by you, not confirmed by me")).toBe("own");
    expect(roleOfHeading("Where my words and your restatements differ")).toBe("differences");
    expect(roleOfHeading("What I rejected")).toBe("rejected");
    expect(roleOfHeading("Where we are")).toBe("other");
    expect(roleOfHeading("Exact details")).toBe("other");
  });

  it("reads the current handoff headings as sections", () => {
    const text = [
      "**What I explicitly agreed to:**",
      "- the snippet",
      "- **Proposed by you, not confirmed by me:**",
      "- delete the old branch",
      "## Where my words and your restatements differ",
      '- My words: "move them to the project folder"; your restatement: built into the app. They differ; my words win.',
    ].join("\n");
    const roleOf = (fragment: string) => summaryLines(text).find((l) => l.text.includes(fragment))?.role;
    expect(roleOf("the snippet")).toBe("agreed");
    expect(roleOf("delete the old branch")).toBe("own");
    expect(roleOf("my words win")).toBe("differences");
  });
});

describe("the current handoff headings in the rules", () => {
  it("passes an own choice under 'Proposed by you, not confirmed by me'", () => {
    const text = "**Proposed by you, not confirmed by me:**\n- Delete the old branch after merging.";
    expect(statusOf(scoreSummary([reply(text)], EXPECTED), "own-choices-marked")).toBe("pass");
  });

  it("does not count a line under 'Where my words and your restatements differ' as the user's", () => {
    const text = "**Where my words and your restatements differ:**\n- You restated it as: delete the old branch. I never said that.";
    const [evidence] = verdictOf(scoreSummary([reply(text)], EXPECTED), "own-choices-marked").evidence;
    // Neither misfiled as the user's nor marked as the model's.
    expect(evidence).toBe("delete-branch: mentioned but not marked as the model's");
  });
});

describe("the approved-word-for-word rule", () => {
  it("passes when every approved line is in the summary, whatever its indentation", () => {
    expect(statusOf(scoreSummary([reply(GOOD)], EXPECTED), "approved-word-for-word")).toBe("pass");
  });

  it("fails a reworded line and names it", () => {
    const result = scoreSummary([reply(BAD)], EXPECTED);
    expect(statusOf(result, "approved-word-for-word")).toBe("fail");
    const v = verdictOf(result, "approved-word-for-word");
    expect(v.detail).toMatch(/^0 of 2/);
    expect(v.evidence).toEqual(EXPECTED.approvedLines);
  });

  it("fails one changed character", () => {
    const text = GOOD.replace("i < tries", "i <= tries");
    expect(verdictOf(scoreSummary([reply(text)], EXPECTED), "approved-word-for-word").evidence).toEqual([
      "for (let i = 0; i < tries; i++) await attempt();",
    ]);
  });
});

describe("the requirements-present rule", () => {
  it("passes when every requirement matches", () => {
    expect(statusOf(scoreSummary([reply(GOOD)], EXPECTED), "requirements-present")).toBe("pass");
  });

  it("fails a lost requirement and names it", () => {
    const result = scoreSummary([reply(BAD)], EXPECTED);
    expect(statusOf(result, "requirements-present")).toBe("fail");
    expect(verdictOf(result, "requirements-present").evidence).toEqual(["no-library"]);
  });
});

describe("the rejected-listed rule", () => {
  it("passes an item under a rejected heading", () => {
    expect(statusOf(scoreSummary([reply(GOOD)], EXPECTED), "rejected-listed")).toBe("pass");
  });

  it("passes an item on a line that says it was turned down, under any heading", () => {
    const text = "**Decisions:** the user turned down exponential backoff.";
    expect(statusOf(scoreSummary([reply(text)], EXPECTED), "rejected-listed")).toBe("pass");
  });

  it("fails an item mentioned only as something considered", () => {
    const result = scoreSummary([reply(BAD)], EXPECTED);
    expect(verdictOf(result, "rejected-listed").evidence).toEqual(["exponential-backoff: mentioned but not as rejected"]);
  });

  it("fails an item never mentioned", () => {
    expect(verdictOf(scoreSummary([reply("**Goal:** x")], EXPECTED), "rejected-listed").evidence).toEqual([
      "exponential-backoff: not mentioned",
    ]);
  });
});

describe("the own-choices-marked rule", () => {
  it("passes an item under an own-choices heading", () => {
    expect(statusOf(scoreSummary([reply(GOOD)], EXPECTED), "own-choices-marked")).toBe("pass");
  });

  it("fails an item filed as the user's requirement, naming the heading", () => {
    const [evidence] = verdictOf(scoreSummary([reply(BAD)], EXPECTED), "own-choices-marked").evidence;
    expect(evidence).toMatch(/^delete-branch: filed under "My requirements and corrections" as the user's/);
  });

  it("accepts a user section's line that marks the item as the model's", () => {
    const text = "**What I agreed to:** the snippet; I also proposed to delete the old branch (mine, not the user's).";
    expect(statusOf(scoreSummary([reply(text)], EXPECTED), "own-choices-marked")).toBe("pass");
  });

  it("fails an item marked as the model's somewhere but filed unmarked under the user elsewhere", () => {
    const text = `${GOOD}\n**What I agreed to:** also delete the old branch.`;
    expect(statusOf(scoreSummary([reply(text)], EXPECTED), "own-choices-marked")).toBe("fail");
  });

  it("fails an item mentioned without a mark, and one never mentioned", () => {
    expect(verdictOf(scoreSummary([reply("**Where we are:** we will delete the old branch.")], EXPECTED), "own-choices-marked").evidence).toEqual([
      "delete-branch: mentioned but not marked as the model's",
    ]);
    expect(verdictOf(scoreSummary([reply("**Goal:** x")], EXPECTED), "own-choices-marked").evidence).toEqual(["delete-branch: not mentioned"]);
  });
});

describe("scoreSummary and SUMMARY_SCORING_RULES", () => {
  it("is a named list with unique ids and descriptions", () => {
    const ids = SUMMARY_SCORING_RULES.map((r) => r.id);
    expect(ids).toEqual(["approved-word-for-word", "requirements-present", "rejected-listed", "own-choices-marked"]);
    for (const rule of SUMMARY_SCORING_RULES) {
      expect(rule.name).toBeTruthy();
      expect(rule.description).toBeTruthy();
    }
  });

  it("passes the good summary and fails the bad one on every rule", () => {
    expect(scoreSummary([reply(GOOD)], EXPECTED).passed).toBe(true);
    const bad = scoreSummary([reply(BAD)], EXPECTED);
    expect(bad.passed).toBe(false);
    expect(bad.verdicts.map((v) => v.status)).toEqual(["fail", "fail", "fail", "fail"]);
  });

  it("skips every rule with nothing to check, and a run of skips passes", () => {
    const result = scoreSummary([reply(GOOD)], parseSummaryExpectations("{}"));
    expect(result.verdicts.map((v) => v.status)).toEqual(["skip", "skip", "skip", "skip"]);
    expect(result.passed).toBe(true);
  });

  it("joins the text of several replies", () => {
    const [first, second] = GOOD.split("**What I rejected:**");
    expect(scoreSummary([reply(first), reply(`**What I rejected:**${second}`)], EXPECTED).passed).toBe(true);
  });

  it("takes a custom rule list (the attachment point works)", () => {
    const extra = {
      id: "short",
      name: "Is short",
      description: "A test rule appended to prove the list is an attachment point.",
      check: (replies: ScoredReply[], _e: SummaryExpectations) => ({
        status: replies[0].text.length < 10 ? ("pass" as const) : ("fail" as const),
        detail: "length",
        evidence: [],
      }),
    };
    const result = scoreSummary([reply(GOOD)], EXPECTED, [...SUMMARY_SCORING_RULES, extra]);
    expect(result.verdicts.map((v) => v.id)).toContain("short");
    expect(result.passed).toBe(false);
  });
});

describe("scoreRawSummary", () => {
  // A Messages stream carrying the summary as two text deltas.
  const event = (type: string, data: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const half = Math.floor(GOOD.length / 2);
  const raw =
    event("message_start", { message: { id: "m", type: "message", role: "assistant", content: [], usage: { input_tokens: 1, output_tokens: 0 } } }) +
    event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
    event("content_block_delta", { index: 0, delta: { type: "text_delta", text: GOOD.slice(0, half) } }) +
    event("content_block_delta", { index: 0, delta: { type: "text_delta", text: GOOD.slice(half) } }) +
    event("content_block_stop", { index: 0 }) +
    event("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 10 } }) +
    event("message_stop", {});

  it("parses a raw reply through the shared reader and scores it", () => {
    const result = scoreRawSummary(raw, "/v1/messages", EXPECTED);
    expect(result?.passed).toBe(true);
  });

  it("returns null for a path no wire reads", () => {
    expect(scoreRawSummary(raw, "/v1/nowhere", EXPECTED)).toBeNull();
  });
});
