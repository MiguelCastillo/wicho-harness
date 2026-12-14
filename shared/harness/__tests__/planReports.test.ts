import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ChatMessage, PlanStep } from "../../types/index.ts";
import { STEP_REPORTS_INTRO, stepReports, withStepReports } from "../planReports.ts";

const steps = (status: PlanStep["status"] = "done"): PlanStep[] => [
  { id: "s1", text: "Read the files and work out the layout", summary: "Read the files", status: "done" },
  { id: "s2", text: "Change the code", status, note: "Check said it passed" },
];

// One step's turn: its prompt, a tool call and result, and its closing words.
const stepTurn = (id: string, n: number): ChatMessage[] => [
  { role: "user", content: `Do step ${n}`, planStep: id },
  { role: "assistant", content: "", toolCalls: [{ id: `c-${id}`, name: "read_file", arguments: `{"path":"f${n}"}` }], planStep: id },
  { role: "tool", content: `file ${n}`, toolCallId: `c-${id}`, planStep: id },
  { role: "assistant", content: `Step ${n} finished.`, planStep: id },
];

const history = (): ChatMessage[] => [
  { role: "user", content: "Make a plan" },
  { role: "assistant", content: "", toolCalls: [{ id: "p", name: "create_plan", arguments: "{}" }] },
  { role: "tool", content: "Plan saved", toolCallId: "p" },
  { role: "assistant", content: "See the plan." },
  ...stepTurn("s1", 1),
  { role: "user", content: "a side question" },
  { role: "assistant", content: "a side answer" },
  ...stepTurn("s2", 2),
  { role: "user", content: "Notes from the plan: ..." },
  { role: "user", content: "What changed?" },
];

describe("stepReports", () => {
  it("gives nothing while the plan is unfinished", () => {
    expect(stepReports(history(), steps("running"))).toEqual([]);
    expect(stepReports(history(), steps("waiting"))).toEqual([]);
    expect(stepReports(history(), null)).toEqual([]);
  });

  it("gives nothing when no step's messages are in the history", () => {
    expect(stepReports([{ role: "user", content: "hi" }], steps())).toEqual([]);
  });

  it("reports each step's number, line, status, note and last words", () => {
    const reports = stepReports(history(), steps());
    expect(reports.map((r) => r.stepId)).toEqual(["s1", "s2"]);
    expect(reports[0].text).toBe("Step 1 (done): Read the files\nLast words: Step 1 finished.");
    expect(reports[1].text).toBe("Step 2 (done): Change the code\nNote: Check said it passed\nLast words: Step 2 finished.");
  });
});

describe("stepReports for past plans", () => {
  const pending = (): PlanStep[] => [{ id: "n1", text: "Next thing", status: "pending" }];

  it("reports a past plan while the current plan is pending with no messages", () => {
    const reports = stepReports(history(), pending(), [{ steps: steps(), summary: "Fix the bug" }]);
    expect(reports.map((r) => r.stepId)).toEqual(["s1", "s2"]);
    expect(reports[0].text).toBe('Earlier plan ("Fix the bug"), step 1 (done): Read the files\nLast words: Step 1 finished.');
    expect(reports[1].text).toBe(
      'Earlier plan ("Fix the bug"), step 2 (done): Change the code\nNote: Check said it passed\nLast words: Step 2 finished.',
    );
  });

  it("leaves out the summary when the past plan has none", () => {
    const reports = stepReports(history(), null, [{ steps: steps() }]);
    expect(reports[0].text).toBe("Earlier plan, step 1 (done): Read the files\nLast words: Step 1 finished.");
  });

  it("reports a past plan while the current plan runs, but not the current plan's steps", () => {
    const current: PlanStep[] = [
      { id: "n1", text: "Next thing", status: "done" },
      { id: "n2", text: "Then this", status: "running" },
    ];
    const messages = [...history(), ...stepTurn("n1", 1), { role: "user", content: "Do step 2", planStep: "n2" } as ChatMessage];
    const reports = stepReports(messages, current, [{ steps: steps(), summary: "Fix the bug" }]);
    expect(reports.map((r) => r.stepId)).toEqual(["s1", "s2"]);
  });

  it("reports past plans oldest first, then the finished current plan", () => {
    const older: PlanStep[] = [{ id: "o1", text: "Oldest", status: "done" }];
    const messages = [...stepTurn("o1", 1), ...history(), ...stepTurn("n1", 1)];
    const current: PlanStep[] = [{ id: "n1", text: "Newest", status: "done" }];
    const reports = stepReports(messages, current, [{ steps: older }, { steps: steps(), summary: "Fix the bug" }]);
    expect(reports.map((r) => r.stepId)).toEqual(["o1", "s1", "s2", "n1"]);
    expect(reports[3].text).toBe("Step 1 (done): Newest\nLast words: Step 1 finished.");
  });

  it("leaves out past-plan steps with no messages in the history", () => {
    const past: PlanStep[] = [...steps(), { id: "s3", text: "Never ran", status: "pending" }];
    const reports = stepReports(history(), null, [{ steps: past }]);
    expect(reports.map((r) => r.stepId)).toEqual(["s1", "s2"]);
    expect(stepReports([{ role: "user", content: "hi" }], null, [{ steps: past }])).toEqual([]);
  });
});

describe("withStepReports", () => {
  it("replaces each run of step messages with one report message, keeping asides in order", () => {
    const messages = history();
    const { messages: sent, removedItems } = withStepReports(messages, stepReports(messages, steps()));
    expect(sent.map((m) => m.content.split("\n")[0])).toEqual([
      "Make a plan",
      "",
      "Plan saved",
      "See the plan.",
      STEP_REPORTS_INTRO,
      "a side question",
      "a side answer",
      STEP_REPORTS_INTRO,
      "Notes from the plan: ...",
      "What changed?",
    ]);
    expect(sent[4]).toEqual({ role: "user", content: `${STEP_REPORTS_INTRO}\n\nStep 1 (done): Read the files\nLast words: Step 1 finished.` });
    expect(sent[7].content).toContain("Step 2 (done): Change the code");
    expect(sent.some((m) => m.planStep)).toBe(false);
    // Tool results: 0 = the plan's, 1 = step 1's, 2 = step 2's.
    expect(removedItems).toEqual([1, 2]);
  });

  it("leaves non-step messages as the same objects", () => {
    const messages = history();
    const { messages: sent } = withStepReports(messages, stepReports(messages, steps()));
    for (const m of messages.filter((x) => !x.planStep)) expect(sent).toContain(m);
  });

  it("lists a step split by an aside once", () => {
    const [a, b, c, d] = stepTurn("s1", 1);
    const messages: ChatMessage[] = [a, b, { role: "user", content: "aside" }, c, d];
    const reports = [{ stepId: "s1", text: "Step 1 (done): x" }];
    const { messages: sent, removedItems } = withStepReports(messages, reports);
    expect(sent.map((m) => m.content)).toEqual([`${STEP_REPORTS_INTRO}\n\nStep 1 (done): x`, "aside"]);
    expect(removedItems).toEqual([0]);
  });

  it("replaces a past plan's runs and the current plan's run in place", () => {
    const current: PlanStep[] = [{ id: "n1", text: "Newest", status: "done" }];
    const messages = [...history(), { role: "user", content: "between plans" } as ChatMessage, ...stepTurn("n1", 1), { role: "user", content: "And now?" } as ChatMessage];
    const reports = stepReports(messages, current, [{ steps: steps(), summary: "Fix the bug" }]);
    const { messages: sent, removedItems } = withStepReports(messages, reports);
    expect(sent.map((m) => m.content.split("\n")[0])).toEqual([
      "Make a plan",
      "",
      "Plan saved",
      "See the plan.",
      STEP_REPORTS_INTRO,
      "a side question",
      "a side answer",
      STEP_REPORTS_INTRO,
      "Notes from the plan: ...",
      "What changed?",
      "between plans",
      STEP_REPORTS_INTRO,
      "And now?",
    ]);
    expect(sent[4].content).toContain('Earlier plan ("Fix the bug"), step 1 (done): Read the files');
    expect(sent[7].content).toContain('Earlier plan ("Fix the bug"), step 2 (done): Change the code');
    expect(sent[11].content).toBe(`${STEP_REPORTS_INTRO}\n\nStep 1 (done): Newest\nLast words: Step 1 finished.`);
    expect(sent.some((m) => m.planStep)).toBe(false);
    // Tool results: 0 = the plan's, 1 = s1's, 2 = s2's, 3 = n1's.
    expect(removedItems).toEqual([1, 2, 3]);
  });

  // With thinking sent back as plain text the turn's count is in items (tool
  // results and each reply's reasoning, whatever its size), so the removed
  // positions are items too; with results only they stay results.
  describe("with thinking items", () => {
    const long = "t".repeat(1_500);
    const messages: ChatMessage[] = [
      { role: "user", content: "Make a plan" },
      { role: "assistant", content: "", toolCalls: [{ id: "p", name: "create_plan", arguments: "{}" }] },
      { role: "tool", content: "Plan saved", toolCallId: "p" }, // item 0, result 0
      { role: "user", content: "Do step 1", planStep: "s1" },
      { role: "assistant", content: "", reasoning: long, toolCalls: [{ id: "a", name: "read_file", arguments: "{}" }], planStep: "s1" }, // item 1
      { role: "tool", content: "file 1", toolCallId: "a", planStep: "s1" }, // item 2, result 1
      { role: "assistant", content: "Step 1 finished.", reasoning: long, planStep: "s1" }, // item 3
      { role: "user", content: "Do step 2", planStep: "s2" },
      { role: "assistant", content: "", reasoning: "short", toolCalls: [{ id: "b", name: "read_file", arguments: "{}" }], planStep: "s2" }, // item 4: short reasoning is an item too
      { role: "tool", content: "file 2", toolCallId: "b", planStep: "s2" }, // item 5, result 2
      { role: "user", content: "What changed?" },
      { role: "assistant", content: "Here is what changed.", reasoning: long }, // item 6
    ];
    const reports = [
      { stepId: "s1", text: "Step 1 (done): x" },
      { stepId: "s2", text: "Step 2 (done): y" },
    ];

    it("gives the removed positions among items, so a count of 6 of the 7 items shrinks to 1", () => {
      const { messages: sent, removedItems } = withStepReports(messages, reports, { thinking: true });
      expect(removedItems).toEqual([1, 2, 3, 4, 5]);
      const count = 6;
      expect(count - removedItems.filter((i) => i < count).length).toBe(1);
      expect(sent).toEqual(withStepReports(messages, reports).messages);
    });

    it("gives the removed positions among results when thinking does not count", () => {
      expect(withStepReports(messages, reports).removedItems).toEqual([1, 2]);
      expect(withStepReports(messages, reports, {}).removedItems).toEqual([1, 2]);
    });
  });

  it("does not change its input", () => {
    const messages = history();
    const before = JSON.parse(JSON.stringify(messages));
    withStepReports(messages, stepReports(messages, steps()));
    expect(messages).toEqual(before);
  });

  it("returns the messages unchanged with no reports", () => {
    const messages = history();
    expect(withStepReports(messages, [])).toEqual({ messages, removedItems: [] });
  });

  // A real, tool-heavy finished plan (10 steps, 536 results, 1.68M characters,
  // 94% tool results) copied into fixtures/. After it finished, the next
  // message failed with context-too-big because the whole history went out.
  // With reports it goes out small enough to chat on or compact.
  it("the real tool-heavy chat: the post-plan request drops from 1.68M characters to a small one", () => {
    const saved = JSON.parse(readFileSync(new URL("./fixtures/toolHeavyPlanSession.json", import.meta.url), "utf8"));
    const messages: ChatMessage[] = saved.messages;
    const size = (ms: ChatMessage[]) => ms.reduce((n, m) => n + (m.content?.length ?? 0), 0);
    expect(size(messages)).toBeGreaterThan(1_600_000);
    const reports = stepReports(messages, saved.plan);
    expect(reports).toHaveLength(saved.plan.length);
    const sent = withStepReports(messages, reports);
    expect(sent.removedItems).toHaveLength(messages.filter((m) => m.role === "tool").length);
    // About 6.4k characters measured: the plan's own messages and ten reports.
    expect(size(sent.messages)).toBeLessThan(20_000);
    // The messages outside the steps go whole.
    const outside = (ms: ChatMessage[]) => ms.filter((m) => !m.planStep && !m.content.startsWith(STEP_REPORTS_INTRO)).map((m) => m.content);
    expect(outside(sent.messages)).toEqual(outside(messages));
  });
});
