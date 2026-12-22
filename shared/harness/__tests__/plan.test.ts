import { describe, it, expect, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";

const { mockStreamChat } = vi.hoisted(() => ({ mockStreamChat: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStreamChat };
});

import type { ChatMessage, PlanStep } from "../../types/index";
import {
  reviewStep,
  planFromCall,
  stepPrompt,
  STEP_STUCK_NOTE,
  filesChanged,
  weighDispute,
  disputeNote,
  checkNote,
  disputePrompt,
  verdictMissingPrompt,
  STEP_VERDICT_TOOL,
  extractContext,
  extractPlanSummary,
  stepLine,
  runningStep,
  recoveryQuestion,
  STEP_QUESTION_TOOL,
  STEP_RESULT_TOOL,
  stepResult,
  recoveryPrompt,
  stepOutput,
  REVIEW_PROMPT,
  REVIEW_ANSWER_NOW,
  REVIEW_ANSWER_MISSING,
  STEP_CHECK_TOOL,
} from "../plan";
import { runPlan, type RunPlanCallbacks } from "../agent";
import { CHECK_ANSWER_DEFINITIONS, checkCall } from "./support/checkAnswer.ts";
import { reported } from "./support/stepResult.ts";

// ── summaries ───────────────────────────────────────────────────────────────

describe("planFromCall summaries", () => {
  it("keeps each step's summary, trimmed", () => {
    const args = JSON.stringify({
      steps: [
        { text: "Do A", summary: "  Make A  " },
        { text: "Do B", summary: "Make B" },
      ],
    });
    const result = planFromCall(testHost, args, []);
    expect(result!.map((s) => s.summary)).toEqual(["Make A", "Make B"]);
  });

  it("leaves the summary out when the step has none", () => {
    const result = planFromCall(testHost, JSON.stringify({ steps: ["Do A", { text: "Do B", summary: "  " }] }), []);
    expect(result!.every((s) => !("summary" in s))).toBe(true);
  });

  it("takes the new summary for a step that matches by text", () => {
    const old: PlanStep[] = [{ id: "s1", text: "Do A", summary: "Old line", status: "done" }];
    const result = planFromCall(testHost, JSON.stringify({ steps: [{ text: "Do A", summary: "New line" }] }), old);
    expect(result).toEqual([{ id: "s1", text: "Do A", summary: "New line", status: "done" }]);
  });

  it("keeps the old summary when the call gives none", () => {
    const old: PlanStep[] = [{ id: "s1", text: "Do A", summary: "Old line", status: "done" }];
    const result = planFromCall(testHost, JSON.stringify({ steps: ["Do A"] }), old);
    expect(result![0].summary).toBe("Old line");
  });
});

describe("stepLine", () => {
  it("is the summary when there is one", () => {
    expect(stepLine({ text: "A long instruction for the model", summary: "Make a stuck step retry" })).toBe(
      "Make a stuck step retry",
    );
  });

  it("is the whole text for a short step without a summary", () => {
    expect(stepLine({ text: "Add the field" })).toBe("Add the field");
    expect(stepLine({ text: "Add the field", summary: "  " })).toBe("Add the field");
  });

  it("is the whole long text for an old step without a summary, with no ellipsis", () => {
    const text = "word ".repeat(40).trim();
    const line = stepLine({ text });
    expect(line).toBe(text);
    expect(line.length).toBeGreaterThan(70);
    expect(line).not.toContain("…");
  });

  it("joins a text's lines into one", () => {
    expect(stepLine({ text: "First line\n  second line" })).toBe("First line second line");
  });
});

describe("runningStep", () => {
  const step = (id: string, status: PlanStep["status"], summary?: string): PlanStep => ({ id, text: `Do ${id}`, summary, status });

  it("is null for no plan, an empty plan or a plan with every step done", () => {
    expect(runningStep(undefined)).toBeNull();
    expect(runningStep([])).toBeNull();
    expect(runningStep([step("a", "done"), step("b", "done")])).toBeNull();
  });

  it("is the running step, numbered, even when an earlier step is not done", () => {
    const plan = [step("a", "waiting", "Blocked on a question"), step("b", "running", "Make the note spin"), step("c", "pending", "Later step")];
    expect(runningStep(plan)).toEqual({ number: 2, total: 3, text: "Make the note spin" });
  });

  it("is the first not-done step when none is running", () => {
    const plan = [step("a", "done"), step("b", "pending", undefined), step("c", "failed", "Fix the field")];
    expect(runningStep(plan)).toEqual({ number: 2, total: 3, text: "Do b" });
  });
});

describe("extractPlanSummary", () => {
  it("returns the trimmed summary", () => {
    expect(extractPlanSummary(JSON.stringify({ steps: [], summary: "  Adds summaries  " }))).toBe("Adds summaries");
  });

  it("returns null when it is missing, empty, not a string or the args aren't JSON", () => {
    expect(extractPlanSummary(JSON.stringify({ steps: [] }))).toBeNull();
    expect(extractPlanSummary(JSON.stringify({ summary: "   " }))).toBeNull();
    expect(extractPlanSummary(JSON.stringify({ summary: 5 }))).toBeNull();
    expect(extractPlanSummary("not json")).toBeNull();
  });
});

// ── planFromCall ────────────────────────────────────────────────────────────

describe("planFromCall", () => {
  it("returns null when args is not valid JSON", () => {
    expect(planFromCall(testHost, "not json", [])).toBeNull();
  });

  it("returns null when parsed JSON has no steps array", () => {
    expect(planFromCall(testHost, '{"foo": "bar"}', [])).toBeNull();
  });

  it("returns null when steps is not an array", () => {
    expect(planFromCall(testHost, '{"steps": "not an array"}', [])).toBeNull();
  });

  it("converts string steps to PlanStep objects", () => {
    const args = JSON.stringify({ steps: ["Do A", "Do B"] });
    const result = planFromCall(testHost, args, []);
    expect(result).toEqual([
      { id: expect.any(String), text: "Do A", status: "pending" },
      { id: expect.any(String), text: "Do B", status: "pending" },
    ]);
  });

  it("keeps a running step's id and status when its text is unchanged", () => {
    const old: PlanStep[] = [
      { id: "step-1", text: "Do A", status: "running" },
      { id: "step-2", text: "Do B", status: "pending" },
    ];
    const args = JSON.stringify({ steps: ["Do A", "Do B"] });
    const result = planFromCall(testHost, args, old);
    expect(result).toEqual([
      { id: "step-1", text: "Do A", status: "running" },
      { id: "step-2", text: "Do B", status: "pending" },
    ]);
  });

  it("finds a matching step by text", () => {
    const old: PlanStep[] = [
      { id: "step-1", text: "Do A", status: "done" },
      { id: "step-2", text: "Do B", status: "pending" },
    ];
    const args = JSON.stringify({ steps: ["Do B", "Do C"] });
    const result = planFromCall(testHost, args, old);
    expect(result).toEqual([
      { id: "step-2", text: "Do B", status: "pending" },
      { id: expect.any(String), text: "Do C", status: "pending" },
    ]);
  });

  it("trims whitespace from step text", () => {
    const args = JSON.stringify({ steps: ["  Do A  "] });
    const result = planFromCall(testHost, args, []);
    expect(result![0].text).toBe("Do A");
  });

  it("handles object steps with text property", () => {
    const args = JSON.stringify({ steps: [{ text: "Do A" }, "Do B"] });
    const result = planFromCall(testHost, args, []);
    expect(result).toEqual([
      { id: expect.any(String), text: "Do A", status: "pending" },
      { id: expect.any(String), text: "Do B", status: "pending" },
    ]);
  });

  it("generates unique ids for each step", () => {
    const args = JSON.stringify({ steps: ["A", "B", "C"] });
    const result = planFromCall(testHost, args, []);
    const ids = result!.map((s) => s.id);
    expect(new Set(ids).size).toBe(3);
  });

  it("gives a reworded step a new id and pending status, even if it was running", () => {
    // Steps match by text only. planFromCall is never reached for a running
    // plan (the call is refused first), so a reworded step is simply new.
    const old: PlanStep[] = [
      { id: "s1", text: "Step one", status: "done" },
      { id: "s2", text: "Do the hard part", status: "running" },
      { id: "s3", text: "After that", status: "pending" },
    ];
    const args = JSON.stringify({ steps: ["Step one", "Tweaked the hard part", "After that"] });
    const result = planFromCall(testHost, args, old);
    expect(result!.map((s) => [s.id, s.status])).toEqual([
      ["s1", "done"],
      [expect.not.stringMatching(/^s[123]$/), "pending"],
      ["s3", "pending"],
    ]);
  });
});

// ── extractContext ──────────────────────────────────────────────────────────

describe("extractContext", () => {
  it("returns the context string when present", () => {
    const args = JSON.stringify({ steps: ["Do A"], context: "Some background" });
    expect(extractContext(args)).toBe("Some background");
  });

  it("returns null when context is missing", () => {
    const args = JSON.stringify({ steps: ["Do A"] });
    expect(extractContext(args)).toBeNull();
  });

  it("returns null when context is explicitly null", () => {
    const args = JSON.stringify({ steps: ["Do A"], context: null });
    expect(extractContext(args)).toBeNull();
  });

  it("returns null when args is not valid JSON", () => {
    expect(extractContext("not json")).toBeNull();
  });

  it("trims whitespace from the context string", () => {
    const args = JSON.stringify({ steps: ["Do A"], context: "  Some background  " });
    expect(extractContext(args)).toBe("Some background");
  });

  it("returns null for an empty string context", () => {
    const args = JSON.stringify({ steps: ["Do A"], context: "" });
    expect(extractContext(args)).toBeNull();
  });

  it("returns null for a whitespace-only context", () => {
    const args = JSON.stringify({ steps: ["Do A"], context: "   \n\t  " });
    expect(extractContext(args)).toBeNull();
  });

  it("returns null when context is not a string", () => {
    const args = JSON.stringify({ steps: ["Do A"], context: 42 });
    expect(extractContext(args)).toBeNull();
  });
});

// ── stepPrompt ──────────────────────────────────────────────────────────────

describe("stepPrompt", () => {
  it("produces a prompt with the step text and plan context", () => {
    const steps: PlanStep[] = [
      { id: "1", text: "Do A", status: "done" },
      { id: "2", text: "Do B", status: "pending" },
      { id: "3", text: "Do C", status: "pending" },
    ];
    const prompt = stepPrompt(steps, 1);
    expect(prompt).toContain("Do step 2 of 3: Do B");
    expect(prompt).toContain("The plan:");
    expect(prompt).toContain("[x] 1. Do A");
    expect(prompt).toContain("[ ] 2. Do B");
    expect(prompt).toContain("[ ] 3. Do C");
    // "Do step N" must be the last line of the prompt.
    expect(prompt.split("\n").pop()?.trim()).toBe("Do step 2 of 3: Do B");
  });

  it("uses [ ] for pending steps", () => {
    const steps: PlanStep[] = [
      { id: "1", text: "Step 1", status: "pending" },
    ];
    const prompt = stepPrompt(steps, 0);
    expect(prompt).toContain("[ ] 1. Step 1");
  });

  it("uses [x] for done steps", () => {
    const steps: PlanStep[] = [
      { id: "1", text: "Step 1", status: "done" },
    ];
    const prompt = stepPrompt(steps, 0);
    expect(prompt).toContain("[x] 1. Step 1");
  });

  it("includes context when provided", () => {
    const steps: PlanStep[] = [
      { id: "1", text: "Step 1", status: "pending" },
    ];
    const prompt = stepPrompt(steps, 0, undefined, "Remember the auth flow");
    expect(prompt).toContain("What the steps need from the conversation:\nRemember the auth flow");
  });

  it("omits context section when context is null or empty", () => {
    const steps: PlanStep[] = [
      { id: "1", text: "Step 1", status: "pending" },
    ];
    const prompt = stepPrompt(steps, 0, undefined, null);
    expect(prompt).not.toContain("What the steps need from the conversation:");
  });

  it("passes on the user's answer and the question it answers, before the Do step line", () => {
    const steps: PlanStep[] = [
      { id: "1", text: "Merge x into main", status: "done" },
      {
        id: "2",
        text: "Merge y into main",
        status: "pending",
        asked: "Discard or stash your edit?",
        answer: "stash it",
      },
      { id: "3", text: "Delete the branch", status: "pending" },
    ];
    const prompt = stepPrompt(steps, 1);
    expect(prompt).toContain("You asked: Discard or stash your edit?");
    expect(prompt).toContain("The user answered your question: stash it");
    expect(prompt.indexOf("You asked:")).toBeLessThan(prompt.indexOf("The user answered"));
    expect(prompt.indexOf("The user answered")).toBeLessThan(prompt.indexOf("Do step 2 of 3"));
    expect(prompt.split("\n").pop()?.trim()).toBe("Do step 2 of 3: Merge y into main");
  });

  it("tells the last step, and only the last, to give a short result and a Follow-up line only if needed", () => {
    const steps: PlanStep[] = [
      { id: "1", text: "One", status: "done" },
      { id: "2", text: "Two", status: "pending" },
    ];
    expect(stepPrompt(steps, 0)).not.toContain("Follow-up:");
    const last = stepPrompt(steps, 1);
    expect(last).toContain("This is the last step");
    expect(last).toContain("one or two plain sentences");
    expect(last).toContain('"Follow-up:" only if something must happen after');
    expect(last).not.toContain("Follow-up: none");
    expect(last.indexOf("Do step 2 of 2")).toBeLessThan(last.indexOf("This is the last step"));
  });

  it("gives the answer of the step being run only, not of other steps", () => {
    const steps: PlanStep[] = [
      { id: "1", text: "A", status: "pending", asked: "Q?", answer: "yes" },
      { id: "2", text: "B", status: "pending" },
    ];
    const prompt = stepPrompt(steps, 1);
    expect(prompt).not.toContain("The user answered");
    expect(prompt).not.toContain("You asked");
  });

  it("gives the answer without 'You asked' when the question is unknown", () => {
    const steps: PlanStep[] = [{ id: "1", text: "A", status: "pending", answer: "yes" }];
    const prompt = stepPrompt(steps, 0);
    expect(prompt).toContain("The user answered your question: yes");
    expect(prompt).not.toContain("You asked");
  });

  it("leaves out the answer lines when the step has no answer", () => {
    const steps: PlanStep[] = [{ id: "1", text: "A", status: "waiting", asked: "Q?" }];
    const prompt = stepPrompt(steps, 0);
    expect(prompt).not.toContain("The user answered");
    expect(prompt).not.toContain("You asked");
  });
});

// ── recoveryQuestion ────────────────────────────────────────────────────────

describe("recoveryQuestion", () => {
  const ask = (args: unknown, id = "q"): ChatMessage => ({
    role: "assistant",
    content: "",
    toolCalls: [{ id, name: STEP_QUESTION_TOOL, arguments: typeof args === "string" ? args : JSON.stringify(args) }],
  });

  it("is the question of a call alone in its round", () => {
    expect(recoveryQuestion([{ role: "user", content: "blocked" }, ask({ question: " Discard or\n stash your edit? " })])).toBe(
      "Discard or stash your edit?",
    );
  });

  it("is null for a reply with no call: a fix reply", () => {
    expect(recoveryQuestion([{ role: "assistant", content: "I stashed the edit and reran the merge." }])).toBeNull();
    expect(recoveryQuestion([])).toBeNull();
  });

  it("is null for a QUESTION line in the text: words decide nothing", () => {
    expect(recoveryQuestion([{ role: "assistant", content: "It is blocked.\nQUESTION: Discard or stash your edit?" }])).toBeNull();
  });

  it("doesn't count a call made beside another call", () => {
    const both: ChatMessage = {
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "r", name: "run_command", arguments: JSON.stringify({ command: "git stash" }) },
        { id: "q", name: STEP_QUESTION_TOOL, arguments: JSON.stringify({ question: "Discard or stash?" }) },
      ],
    };
    expect(recoveryQuestion([both])).toBeNull();
  });

  it("doesn't count a call the tool refused, and takes a corrected one after it", () => {
    expect(recoveryQuestion([ask({ question: "  " }), ask("{not json")])).toBeNull();
    expect(recoveryQuestion([ask({ question: "" }, "q1"), ask({ question: "Stash or discard?" }, "q2")])).toBe("Stash or discard?");
  });

  it("takes the last call that counts", () => {
    expect(recoveryQuestion([ask({ question: "first?" }, "q1"), ask({ question: "second?" }, "q2")])).toBe("second?");
  });
});

// ── stepResult ──────────────────────────────────────────────────────────────

describe("stepResult", () => {
  const report = (args: unknown, id = "r"): ChatMessage => ({
    role: "assistant",
    content: "",
    toolCalls: [{ id, name: STEP_RESULT_TOOL, arguments: typeof args === "string" ? args : JSON.stringify(args) }],
  });

  it("reads a finished call alone in its round, with where it was made", () => {
    expect(stepResult([{ role: "user", content: "Do step 1" }, report({ finished: true })])).toEqual({ result: { finished: true }, at: 1 });
  });

  it("reads a blocked call with its question on one line", () => {
    expect(stepResult([report({ finished: false, question: " Merge steps 2\n and 3? " })])).toEqual({
      result: { finished: false, question: "Merge steps 2 and 3?" },
      at: 0,
    });
  });

  it("is null without a call: words in the text decide nothing", () => {
    expect(stepResult([{ role: "assistant", content: "Step 2 is not done — I stopped to ask." }])).toBeNull();
    expect(stepResult([{ role: "assistant", content: "STEP DONE" }])).toBeNull();
    expect(stepResult([])).toBeNull();
  });

  it("doesn't count a call made beside another call", () => {
    const both: ChatMessage = {
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "e", name: "edit_file", arguments: "{}" },
        { id: "r", name: STEP_RESULT_TOOL, arguments: JSON.stringify({ finished: true }) },
      ],
    };
    expect(stepResult([both])).toBeNull();
  });

  it("doesn't count a call the tool refused, and takes a corrected one after it", () => {
    expect(stepResult([report({ finished: false }), report({ finished: "yes" }), report("{not json"), report({ finished: true, question: "?" })])).toBeNull();
    expect(stepResult([report({ finished: false }, "r1"), report({ finished: false, question: "Which file?" }, "r2")])).toEqual({
      result: { finished: false, question: "Which file?" },
      at: 1,
    });
  });

  it("takes the last call that counts", () => {
    expect(stepResult([report({ finished: false, question: "Which?" }, "r1"), report({ finished: true }, "r2")])?.result).toEqual({ finished: true });
  });
});

// ── stepOutput ──────────────────────────────────────────────────────────────

describe("stepOutput", () => {
  const call = (id: string, name: string, args: object): ChatMessage => ({
    role: "assistant",
    content: "",
    toolCalls: [{ id, name, arguments: JSON.stringify(args) }],
  });
  const result = (id: string, content: string): ChatMessage => ({ role: "tool", toolCallId: id, content });

  it("is empty when the step called no tools", () => {
    expect(stepOutput([{ role: "assistant", content: "done" }])).toBe("");
  });

  it("puts each result under the command that made it", () => {
    const out = stepOutput([
      call("c1", "run_command", { command: "git merge --ff-only llama/x" }),
      result("c1", "error: Your local changes would be overwritten"),
    ]);
    expect(out).toBe("$ run_command git merge --ff-only llama/x\nerror: Your local changes would be overwritten");
  });

  it("names the path for file tools and keeps the order of the results", () => {
    const out = stepOutput([
      call("c1", "read_file", { path: "src/a.ts" }),
      result("c1", "contents"),
      call("c2", "run_command", { command: "ls" }),
      result("c2", "a.ts"),
    ]);
    expect(out).toBe("$ read_file src/a.ts\ncontents\n\n$ run_command ls\na.ts");
  });

  it("ignores assistant and user text", () => {
    const out = stepOutput([
      { role: "user", content: "Do step 1" },
      call("c1", "run_command", { command: "pwd" }),
      result("c1", "/tmp"),
      { role: "assistant", content: "All done" },
    ]);
    expect(out).not.toContain("Do step 1");
    expect(out).not.toContain("All done");
    expect(out).toContain("/tmp");
  });

  it("copes with bad arguments and a result without a call", () => {
    const bad: ChatMessage = {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "c1", name: "run_command", arguments: "not json" }],
    };
    expect(stepOutput([bad, result("c1", "Error: bad arguments"), result("zz", "orphan")])).toBe(
      "$ run_command\nError: bad arguments\n\n$ tool\norphan",
    );
  });
});

// ── REVIEW_PROMPT ───────────────────────────────────────────────────────────

describe("REVIEW_PROMPT", () => {
  it("asks for the answer tool, alone, with missing as one short plain sentence of about 20 words", () => {
    expect(REVIEW_PROMPT).toContain(`calling ${STEP_CHECK_TOOL} once, on its own with no other tool call beside it`);
    expect(REVIEW_PROMPT).toContain("missing is one short plain sentence");
    expect(REVIEW_PROMPT).toContain("no more than about 20 words");
    expect(REVIEW_PROMPT).not.toMatch(/MISSING:|\bDONE\b/);
  });

  it("says command output counts as evidence", () => {
    expect(REVIEW_PROMPT).toContain("command output shown there counts as evidence");
  });
});

// ── reviewStep: what the commands printed ───────────────────────────────────

describe("reviewStep input", () => {
  const call = (id: string, command: string): ChatMessage => ({
    role: "assistant",
    content: "",
    toolCalls: [{ id, name: "run_command", arguments: JSON.stringify({ command }) }],
  });
  const result = (id: string, content: string): ChatMessage => ({ role: "tool", toolCallId: id, content });

  // Runs the check on a step's turn and returns the user message it was sent.
  async function sentFor(messages: ChatMessage[]): Promise<string> {
    mockStreamChat.mockReset();
    mockStreamChat.mockImplementation(async () => checkCall("DONE"));
    await reviewStep(
      testHost,
      { connectorId: "c", kind: "llama", model: "m", room: 10000, tools: [], answer: CHECK_ANSWER_DEFINITIONS, read: async () => "" },
      "Do the thing",
      messages,
      [],
      [],
      new AbortController().signal,
    );
    const sent: ChatMessage[] = mockStreamChat.mock.calls[0][0].messages;
    return sent.find((m) => m.role === "user")!.content;
  }

  it("shows what a command printed, before the reply", async () => {
    const text = await sentFor([
      call("c1", "npx vitest run"),
      result("c1", "Tests  12 passed (12)"),
      { role: "assistant", content: "All tests pass" },
    ]);
    expect(text).toContain("What the step's commands and reads printed:\n$ run_command npx vitest run\nTests  12 passed (12)");
    expect(text.indexOf("What the step's commands")).toBeLessThan(text.indexOf("The reply:"));
  });

  const printedSection = (text: string) =>
    text.slice(text.indexOf("What the step's commands and reads printed:"), text.indexOf("The reply:"));

  it("keeps the start and the end of a long result", async () => {
    const long = "early-line\n" + "x".repeat(5000) + "\nlast-line";
    const text = await sentFor([call("c1", "npm test"), result("c1", long), { role: "assistant", content: "ok" }]);
    const section = printedSection(text);
    expect(section).toContain("early-line");
    expect(section).toContain("last-line");
    expect(section).toContain("characters cut");
    expect(section).toContain("(earlier output cut)");
    expect(section.length).toBeLessThan(4000);
  });

  it("still shows an early result when more than 3000 characters of output follow it", async () => {
    const text = await sentFor([
      call("c1", "measure-width"),
      result("c1", "width: 412 px"),
      call("c2", "npm test"),
      result("c2", "y".repeat(4000)),
      { role: "assistant", content: "ok" },
    ]);
    // Both the entry list and, as the tail has been cut, only the list holds it.
    expect(printedSection(text)).toContain("$ run_command measure-width\nwidth: 412 px");
  });

  it("keeps one entry for each of many calls", async () => {
    const msgs: ChatMessage[] = [];
    for (let i = 0; i < 25; i++) msgs.push(call(`c${i}`, `cmd-${i}`), result(`c${i}`, `out-${i} ` + "z".repeat(600)));
    msgs.push({ role: "assistant", content: "ok" });
    const section = printedSection(await sentFor(msgs));
    for (let i = 0; i < 25; i++) expect(section).toContain(`$ run_command cmd-${i}\nout-${i} `);
    expect(section).not.toContain("not listed");
  });

  it("uses the same rule for any tool: name and first text argument", async () => {
    const other: ChatMessage = {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "t1", name: "some_tool", arguments: JSON.stringify({ n: 3, target: "thing" }) }],
    };
    const text = await sentFor([other, result("t1", "fine"), { role: "assistant", content: "ok" }]);
    expect(printedSection(text)).toContain("$ some_tool thing\nfine");
  });

  it("leaves the section out when the step ran no commands", async () => {
    const text = await sentFor([{ role: "assistant", content: "Read it, nothing to change" }]);
    expect(text).not.toContain("What the step's commands and reads printed");
    expect(text).toContain("The reply:");
  });
});

// ── recoveryPrompt ──────────────────────────────────────────────────────────

describe("recoveryPrompt", () => {
  it("names the step by its number and says what the check says is missing", () => {
    const p = recoveryPrompt(2, "main still lacks the commit", "some output");
    expect(p).toContain("Step 3 is blocked");
    expect(p).toContain("main still lacks the commit");
    expect(p).toContain("some output");
  });

  it("tells the model how to fix it and how to ask", () => {
    const p = recoveryPrompt(0, "x", "out");
    expect(p).toMatch(/safe, reversible/);
    expect(p).toContain("stash");
    expect(p).toContain("do NOT act");
    expect(p).toContain(`call ${STEP_QUESTION_TOOL} once, on its own`);
    expect(p).toContain("one short sentence with the options");
    expect(p).not.toContain("QUESTION:");
    expect(p).toContain("one line saying what you changed");
  });

  it("says so when the step printed nothing", () => {
    expect(recoveryPrompt(0, "x", "")).toContain("(nothing)");
  });

  it("keeps all of a short output and does not mark it cut", () => {
    const p = recoveryPrompt(0, "x", "short output");
    expect(p).toContain("short output");
    expect(p).not.toContain("(earlier output cut)");
  });

  it("keeps the end of a long output, not the start, and marks the cut", () => {
    const output = "START-MARK" + "a".repeat(5000) + "END-MARK";
    const p = recoveryPrompt(0, "x", output);
    expect(p).toContain("(earlier output cut)");
    expect(p).toContain("END-MARK");
    expect(p).not.toContain("START-MARK");
    // About 3000 chars of output, not all 5000.
    expect(p.length).toBeLessThan(3000 + 1000);
  });

  it("round-trips: the call the prompt asks for is read by recoveryQuestion", () => {
    const call: ChatMessage = {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "q", name: STEP_QUESTION_TOOL, arguments: JSON.stringify({ question: "Discard or stash?" }) }],
    };
    expect(recoveryQuestion([call])).toBe("Discard or stash?");
  });
});

// ── filesChanged ────────────────────────────────────────────────────────────

describe("filesChanged", () => {
  function makeToolCall(name: string, id: string, path: string): ChatMessage {
    return {
      role: "assistant",
      content: "",
      toolCalls: [{ name, id, arguments: JSON.stringify({ path }) }],
    };
  }

  function makeToolResult(id: string, content: string): ChatMessage {
    return { role: "tool", content, toolCallId: id };
  }

  it("returns empty array when there are no file changes", () => {
    const messages: ChatMessage[] = [{ role: "user", content: "Hello" }];
    expect(filesChanged(messages)).toEqual([]);
  });

  it("returns paths from successful write_file calls", () => {
    const calls = [makeToolCall("write_file", "call-1", "src/foo.ts")];
    const results = [makeToolResult("call-1", "OK")];
    expect(filesChanged([...calls, ...results])).toEqual(["src/foo.ts"]);
  });

  it("returns paths from successful edit_file calls", () => {
    const calls = [makeToolCall("edit_file", "call-1", "src/bar.ts")];
    const results = [makeToolResult("call-1", "OK")];
    expect(filesChanged([...calls, ...results])).toEqual(["src/bar.ts"]);
  });

  it("excludes file changes with Error: results", () => {
    const calls = [makeToolCall("write_file", "call-1", "src/bad.ts")];
    const results = [makeToolResult("call-1", "Error: something went wrong")];
    expect(filesChanged([...calls, ...results])).toEqual([]);
  });

  it("deduplicates paths", () => {
    const calls = [
      makeToolCall("write_file", "call-1", "src/foo.ts"),
      makeToolCall("edit_file", "call-2", "src/foo.ts"),
    ];
    const results = [
      makeToolResult("call-1", "OK"),
      makeToolResult("call-2", "OK"),
    ];
    expect(filesChanged([...calls, ...results])).toEqual(["src/foo.ts"]);
  });

  it("ignores run_command calls", () => {
    const calls = [
      {
        role: "assistant" as const,
        content: "",
        toolCalls: [{ name: "run_command", id: "call-1", arguments: JSON.stringify({ command: "ls" }) }],
      },
    ];
    const results = [makeToolResult("call-1", "output")];
    expect(filesChanged([...calls, ...results])).toEqual([]);
  });

  it("handles invalid JSON in arguments gracefully", () => {
    const call: ChatMessage = {
      role: "assistant" as const,
      content: "",
      toolCalls: [{ name: "write_file", id: "call-1", arguments: "not json" }],
    };
    const results = [makeToolResult("call-1", "OK")];
    expect(filesChanged([call, ...results])).toEqual([]);
  });
});

// ── disputePrompt ───────────────────────────────────────────────────────────

// The answer to a failed check is a verdict tool call, alone in its round,
// with its two questions apart, not a STEP DONE / STEP NOT DONE line that
// meant either one.
describe("disputePrompt", () => {
  const prompt = disputePrompt(1, "the limit isn't 300");

  it("asks for the reads and quotes, then the verdict tool alone with both fields explained", () => {
    expect(prompt).toBe(
      "The check says step 2 isn't done: the limit isn't 300\n\n" +
        "The check can be wrong: it saw only parts of the changes. Before you change anything, read the files " +
        "it's about with read_file and quote, in a code block, the lines that show whether it's right. If the " +
        "step isn't done, fix it. If it is, change nothing.\n\n" +
        `Then call ${STEP_VERDICT_TOOL} once, on its own with no other tool call beside it, as the last thing in ` +
        "your reply. check_was_right: true if the check's finding was right when it ran (the step wasn't done " +
        "then). step_done_now: true if the step is done now, after any fix you made. They are separate " +
        "questions: a check that was right, then fixed, is check_was_right true and step_done_now true. " +
        "reason: one short sentence on why.",
    );
  });

  it("no longer asks for a verdict line, nor does the reminder", () => {
    expect(prompt).not.toMatch(/STEP (NOT )?DONE/);
    expect(verdictMissingPrompt()).not.toMatch(/STEP (NOT )?DONE/);
    expect(verdictMissingPrompt()).toContain(STEP_VERDICT_TOOL);
  });
});

// ── weighDispute ────────────────────────────────────────────────────────────

describe("weighDispute", () => {
  function makeToolCall(name: string, id: string, path?: string): ChatMessage {
    const args = path ? JSON.stringify({ path }) : "{}";
    return {
      role: "assistant",
      content: "",
      toolCalls: [{ name, id, arguments: args }],
    };
  }

  function makeToolResult(id: string, content: string): ChatMessage {
    return { role: "tool", content, toolCallId: id };
  }

  function makeAssistant(content: string): ChatMessage {
    return { role: "assistant", content };
  }

  // An assistant message with text and a call to the verdict tool, the way a
  // model ends its reply to disputePrompt.
  function makeVerdict(content: string, args: unknown, id = "v-1"): ChatMessage {
    return {
      role: "assistant",
      content,
      toolCalls: [{ name: STEP_VERDICT_TOOL, id, arguments: typeof args === "string" ? args : JSON.stringify(args) }],
    };
  }
  const wrong = { check_was_right: false, step_done_now: true, reason: "The step was already done." };

  it("returns null verdict when there is no verdict call", () => {
    const messages: ChatMessage[] = [makeAssistant("I read the file and it looks fine.")];
    const result = weighDispute(messages, []);
    expect(result.verdict).toBeNull();
    expect(result.read).toBe(false);
    expect(result.reason).toBe("");
  });

  it("reads the two answers and the reason from the call, apart", () => {
    const args = { check_was_right: true, step_done_now: true, reason: "It was missing; I added it." };
    const result = weighDispute([makeVerdict("Fixed.", args)], []);
    expect(result.verdict).toEqual({ checkWasRight: true, stepDoneNow: true, reason: "It was missing; I added it." });
    expect(result.reason).toBe("It was missing; I added it.");
  });

  it("no longer reads a verdict from the text", () => {
    for (const text of ["The step is complete.\n\nSTEP DONE", "STEP NOT DONE", "STEP DONE\n\nActually, STEP NOT DONE"]) {
      expect(weighDispute([makeAssistant(text)], []).verdict).toBeNull();
    }
  });

  it("the misread case: 'The check was right' and STEP DONE text with a call saying right and done now", () => {
    // The text a model wrote, which read as "the check is wrong". Only the call counts now.
    const messages = [
      makeVerdict("The check was right. I fixed it.\n\nSTEP DONE", { check_was_right: true, step_done_now: true, reason: "Fixed the missing call." }),
    ];
    expect(weighDispute(messages, []).verdict).toEqual({ checkWasRight: true, stepDoneNow: true, reason: "Fixed the missing call." });
  });

  it("uses the last good call, skipping ones the tool refused", () => {
    const messages: ChatMessage[] = [
      makeVerdict("", { check_was_right: true, step_done_now: false, reason: "Not done." }, "v-1"),
      makeVerdict("", wrong, "v-2"),
      makeVerdict("", { check_was_right: "no" }, "v-3"),
      makeVerdict("", "{not json", "v-4"),
      makeVerdict("", { ...wrong, reason: "  " }, "v-5"),
    ];
    expect(weighDispute(messages, []).verdict).toEqual({ checkWasRight: false, stepDoneNow: true, reason: "The step was already done." });
  });

  it("counts a call only when it is alone in its round", () => {
    const beside: ChatMessage = {
      role: "assistant",
      content: "",
      toolCalls: [
        { name: "read_file", id: "r-1", arguments: JSON.stringify({ path: "src/a.ts" }) },
        { name: STEP_VERDICT_TOOL, id: "v-1", arguments: JSON.stringify(wrong) },
      ],
    };
    expect(weighDispute([beside], []).verdict).toBeNull();
    // An earlier call that was alone still counts.
    const alone = makeVerdict("", { check_was_right: true, step_done_now: true, reason: "Fixed it." }, "v-0");
    expect(weighDispute([alone, beside], []).verdict?.checkWasRight).toBe(true);
  });

  it("detects read_file calls in the step", () => {
    const step: ChatMessage[] = [makeToolCall("read_file", "call-1", "src/foo.ts"), makeToolResult("call-1", "file content here")];
    const result = weighDispute([makeVerdict("I read the file.", wrong)], step);
    expect(result.read).toBe(true);
  });

  it("counts quotes from code blocks", () => {
    const messages: ChatMessage[] = [makeVerdict("I see this code:\n\n```\nsome_long_line_of_code_here;\n```", wrong)];
    expect(weighDispute(messages, []).quotes).toBeGreaterThan(0);
  });

  it("takes the quotes from the text up to the call, not a sign-off after it", () => {
    const messages: ChatMessage[] = [
      makeVerdict("The check is wrong:\n\n```\nsome_long_line_of_code_here;\n```", wrong),
      makeToolResult("v-1", "Verdict recorded."),
      makeAssistant("Done."),
    ];
    expect(weighDispute(messages, []).quotes).toBe(1);
  });

  it("detects changed files", () => {
    const stepCalls = [makeToolCall("write_file", "call-1", "src/foo.ts")];
    const step: ChatMessage[] = [...stepCalls, makeToolResult("call-1", "OK")];
    // The changed flag checks tool calls in `messages` (the retry turn).
    const messages: ChatMessage[] = [...stepCalls, makeToolResult("call-1", "OK"), makeVerdict("", wrong)];
    expect(weighDispute(messages, step).changed).toBe(true);
  });

  it("does not count failed tool calls as changed", () => {
    const step: ChatMessage[] = [makeToolCall("write_file", "call-1", "src/foo.ts"), makeToolResult("call-1", "Error: something went wrong")];
    expect(weighDispute([makeVerdict("", wrong)], step).changed).toBe(false);
  });

  it("handles empty messages gracefully", () => {
    const result = weighDispute([], []);
    expect(result.verdict).toBeNull();
    expect(result.read).toBe(false);
    expect(result.quotes).toBe(0);
    expect(result.changed).toBe(false);
    expect(result.reason).toBe("");
  });
});

describe("disputeNote", () => {
  const reason = "The limit is already 300.";
  const base = { verdict: { checkWasRight: false, stepDoneNow: true, reason }, changed: false, reason };

  it("starts an evidence-backed dispute with the plain label, in the call's words", () => {
    const note = disputeNote("the limit isn't 300", { ...base, read: true, quotes: 1, unmatched: [] });
    expect(note).toBe(
      "Check disputed. Needs your input. The check said: the limit isn't 300. Llama says the check was wrong and the step is done now: The limit is already 300.",
    );
  });

  it("says when the model answered the step isn't done now, apart from the check", () => {
    const verdict = { checkWasRight: false, stepDoneNow: false, reason: "The check read the wrong file." };
    const note = disputeNote("the limit isn't 300", { ...base, verdict, reason: verdict.reason, read: true, quotes: 1, unmatched: [] });
    expect(note).toBe(
      "Check disputed. Needs your input. The check said: the limit isn't 300. Llama says the check was wrong, but the step isn't done now: The check read the wrong file.",
    );
  });

  it("says why a dispute without evidence doesn't hold, and keeps the reason", () => {
    const note = disputeNote("the limit isn't 300", { ...base, read: false, quotes: 0, unmatched: [] });
    expect(note).toBe(
      "The check said: the limit isn't 300. Llama says the check was wrong and the step is done now, but without reading the files. Its reason: The limit is already 300.",
    );
    expect(note).not.toContain("Check disputed");
  });
});

describe("stepPrompt note line", () => {
  it("tells every step that notes wait for the plan's end and the step ends with text", () => {
    const steps: PlanStep[] = [
      { id: "a", text: "A", status: "pending" },
      { id: "b", text: "B", status: "pending" },
    ];
    for (const i of [0, 1]) {
      const prompt = stepPrompt(steps, i);
      expect(prompt).toContain("Ideas, action items and todos are kept until the plan ends");
      expect(prompt).toContain("Always finish the step with a text reply");
    }
  });

  it("tells every step to report finished or blocked with the result tool, and that the plan isn't its to change", () => {
    const steps: PlanStep[] = [
      { id: "a", text: "A", status: "pending" },
      { id: "b", text: "B", status: "pending" },
    ];
    for (const i of [0, 1]) {
      const prompt = stepPrompt(steps, i);
      expect(prompt).toContain(STEP_STUCK_NOTE);
      expect(prompt).toContain(`call ${STEP_RESULT_TOOL} with finished: true`);
      expect(prompt).toContain(`call ${STEP_RESULT_TOOL} with finished: false and question`);
      expect(prompt).toContain("The plan is not yours to change.");
      // Asking in words is what let a step be counted done: it's no longer said.
      expect(prompt).not.toContain("ask the user what to do in your reply");
    }
  });
});

describe("stepPrompt for a fresh step", () => {
  it("lists the files earlier steps changed, and sends no task line", () => {
    const steps: PlanStep[] = [
      { id: "a", text: "Add fields", status: "done" },
      { id: "b", text: "Use them", status: "pending" },
    ];
    const text = stepPrompt(steps, 1, ["src/api.ts", "server/chats.ts"]);
    expect(text).toContain("Do step 2 of 2: Use them");
    expect(text).not.toContain("The task the plan is for");
    expect(text).toContain("src/api.ts\nserver/chats.ts");
  });

  it("orders context before plan before changed files", () => {
    const steps: PlanStep[] = [
      { id: "a", text: "Add fields", status: "done" },
      { id: "b", text: "Use them", status: "pending" },
    ];
    const text = stepPrompt(
      steps,
      1,
      ["src/api.ts"],
      "Background about the session naming",
    );
    const contextIdx = text.indexOf("What the steps need from the conversation:");
    const planIdx = text.indexOf("The plan:");
    const filesIdx = text.indexOf("Files earlier steps changed;");
    expect(contextIdx).toBeGreaterThan(-1);
    expect(planIdx).toBeGreaterThan(-1);
    expect(filesIdx).toBeGreaterThan(-1);
    expect(contextIdx).toBeLessThan(planIdx);
    expect(planIdx).toBeLessThan(filesIdx);
  });
});

describe("stepPrompt with the earlier steps' results", () => {
  const six = (): PlanStep[] =>
    [1, 2, 3, 4, 5, 6].map((n) => ({
      id: `s${n}`,
      text: `Full instructions for part ${n}.\nSecond line of part ${n}.`,
      summary: `Title ${n}`,
      status: n < 3 ? "done" : "pending",
    }));
  const results = new Map([
    [1, "Made ~/cube-app.\nTests pass."],
    [2, "Added the grid."],
  ]);

  it("shows step 1 as its own unticked line, with no result", () => {
    const text = stepPrompt(six(), 0, [], undefined, new Map());
    expect(text).toContain("The plan so far:\n[ ] 1. Title 1\n\n");
    expect(text).not.toContain("[x]");
    expect(text).not.toContain("Result:");
  });

  it("ticks earlier steps with their results and leaves the current step unticked", () => {
    const text = stepPrompt(six(), 2, [], undefined, results);
    expect(text).toContain(
      "The plan so far:\n" +
        "[x] 1. Title 1\n   Result: Made ~/cube-app.\n   Tests pass.\n" +
        "[x] 2. Title 2\n   Result: Added the grid.\n" +
        "[ ] 3. Title 3\n",
    );
  });

  it("does not show the steps still to run", () => {
    const text = stepPrompt(six(), 2, [], undefined, results);
    for (const n of [4, 5, 6]) {
      expect(text).not.toContain(`Title ${n}`);
      expect(text).not.toContain(`part ${n}`);
    }
  });

  it("drops the full instructions of earlier steps and keeps the current step's once, in the last line", () => {
    const text = stepPrompt(six(), 2, [], undefined, results);
    expect(text).not.toContain("part 1");
    expect(text).not.toContain("part 2");
    expect(text.split("part 3").length - 1).toBe(2); // both lines of the full text, only in the last line
    expect(text.endsWith("Do step 3 of 6: Full instructions for part 3.\nSecond line of part 3.")).toBe(true);
    expect(text.indexOf("Do step 3 of 6")).toBeGreaterThan(text.indexOf("[ ] 3. Title 3"));
  });

  it("uses the first line of the text when a step has no summary", () => {
    const steps: PlanStep[] = [
      { id: "a", text: "Make the folder\nthen more", status: "done" },
      { id: "b", text: "Fill it", status: "pending" },
    ];
    const text = stepPrompt(steps, 1, [], undefined, new Map([[1, "ok"]]));
    expect(text).toContain("[x] 1. Make the folder\n   Result: ok\n[ ] 2. Fill it");
  });

  it("says so when a done step has no reply", () => {
    const text = stepPrompt(six(), 2, [], undefined, new Map());
    expect(text).toContain("[x] 2. Title 2\n   Result: (no reply)\n");
  });

  it("gives a result whole, however long", () => {
    const long = "word ".repeat(600).trim();
    expect(long.length).toBeGreaterThan(2900);
    const text = stepPrompt(six(), 2, [], undefined, new Map([[1, long], [2, "x"]]));
    expect(text).toContain(`Result: ${long}\n`);
  });

  it("is the full plan list as before without results", () => {
    const text = stepPrompt(six(), 2);
    expect(text).toContain("The plan:\n[x] 1. Full instructions for part 1.");
    expect(text).toContain("[ ] 6. Full instructions for part 6.");
    expect(text).not.toContain("The plan so far");
    expect(text).not.toContain("Result:");
  });
});

describe("runPlan hands step 1's closing reply to step 2", () => {
  it("has it in step 2's prompt, under step 1 ticked", async () => {
    mockStreamChat.mockReset();
    mockStreamChat.mockImplementation(async () => checkCall("DONE"));
    const steps: PlanStep[] = [
      { id: "s1", text: "Make the app folder", summary: "Make the folder", status: "pending" },
      { id: "s2", text: "Fill the app folder", summary: "Fill the folder", status: "pending" },
    ];
    const prompts: string[] = [];
    const callbacks = {
      host: testHost,
      connector: { id: "c", kind: "test" },
      model: "m",
      abort: null,
      planRunningRef: { current: false },
      setPlanRunning: vi.fn(),
      messages: [],
      planRef: { current: steps },
      // The step objects are changed in place, as the app's state would be.
      setStep: (id: string, patch: Partial<PlanStep>) => Object.assign(steps.find((s) => s.id === id)!, patch),
      reply: async (text: string, before: ChatMessage[], opts: { planStep: string }) => {
        prompts.push(text);
        const said = opts.planStep === "s1" ? "Made ~/cube-app, tests pass." : "Filled it.";
        return {
          ok: true,
          messages: [...before, { role: "user", content: text, planStep: opts.planStep }, ...reported(opts.planStep), { role: "assistant", content: said, planStep: opts.planStep }],
        };
      },
      setError: vi.fn(),
      setAbort: vi.fn(),
      modelLoaded: async () => true,
      models: [{ id: "m" }],
      workingDir: null,
      attachments: [],
      checkCommands: {},
      attachedPaths: () => [],
      sessionId: "test-session",
      modelOptions: {},
      toolDefinitions: [],
      checkAnswerDefinitions: CHECK_ANSWER_DEFINITIONS,
    } as unknown as RunPlanCallbacks;
    await runPlan(callbacks);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).not.toContain("Result:");
    expect(prompts[1]).toContain("[x] 1. Make the folder\n   Result: Made ~/cube-app, tests pass.\n[ ] 2. Fill the folder");
  });
});


// ── the check's answer: a report_step_check call ────────────────────────────

describe("reviewStep's answer", () => {
  type Round = { text?: string; calls?: { name: string; args: unknown }[] };
  type Sent = { tools: string[]; messages: ChatMessage[] };
  const toolNames = (tools?: unknown[]) => (tools ?? []).map((t) => (t as { function: { name: string } }).function.name);
  // Plays the check's rounds in order and records what each request offered
  // and carried. A round past the script is a test failure.
  const script = (rounds: Round[]) => {
    const sent: Sent[] = [];
    let n = 0;
    mockStreamChat.mockReset();
    mockStreamChat.mockImplementation(async (req: { tools?: unknown[]; messages: ChatMessage[] }, onDelta: (d: { content?: string }) => void) => {
      sent.push({ tools: toolNames(req.tools), messages: req.messages.map((m) => ({ ...m })) });
      const round = rounds[sent.length - 1];
      if (!round) throw new Error("an unexpected check round");
      if (round.text) onDelta({ content: round.text });
      return { toolCalls: (round.calls ?? []).map((c) => ({ id: `r${++n}`, name: c.name, arguments: JSON.stringify(c.args) })) };
    });
    return sent;
  };
  const reads: string[] = [];
  const review = (answer: unknown[] = CHECK_ANSWER_DEFINITIONS) =>
    reviewStep(
      testHost,
      {
        connectorId: "c", kind: "llama",
        model: "m",
        room: 10000,
        tools: [{ function: { name: "read_file" } }],
        answer,
        read: async (call) => {
          reads.push(call.name);
          return "file text";
        },
      },
      "Do the thing",
      [],
      [],
      [],
      new AbortController().signal,
    );
  const check = (args: unknown) => ({ name: STEP_CHECK_TOOL, args });
  const readFile = { name: "read_file", args: { path: "a.ts" } };
  const lastUser = (s: Sent) => [...s.messages].reverse().find((m) => m.role === "user")!.content;

  it("is done on a lone done call, offered beside the reads", async () => {
    const sent = script([{ calls: [check({ done: true, reason: "The limit is 300." })] }]);
    expect(await review()).toEqual({ done: true, reason: "The limit is 300." });
    expect(sent).toHaveLength(1);
    expect(sent[0].tools).toEqual(["read_file", STEP_CHECK_TOOL]);
  });

  it("is not done with what's missing on a lone not-done call", async () => {
    script([{ calls: [check({ done: false, missing: "the limit is still 200", reason: "config.ts says 200." })] }]);
    expect(await review()).toEqual({ done: false, missing: "the limit is still 200", reason: "config.ts says 200." });
  });

  it("passes a done call whose reason quotes \"isn't done\", whatever the text says", async () => {
    script([
      {
        text: "MISSING: nothing. The old comment said the step isn't done.\nNOT DONE",
        calls: [check({ done: true, reason: "The comment that said \"isn't done\" is gone; the limit is 300." })],
      },
    ]);
    expect(await review()).toMatchObject({ done: true });
  });

  it("decides nothing from a DONE in the text: one reminder, then not done", async () => {
    const sent = script([{ text: "DONE" }, { text: "DONE, really." }]);
    const r = await review();
    expect(r.done).toBe(false);
    expect(r.missing).toBe("the check gave no answer: DONE, really.");
    expect(sent).toHaveLength(2);
    expect(lastUser(sent[1])).toBe(REVIEW_ANSWER_MISSING);
    // After the reminder only the answer tool is offered.
    expect(sent[1].tools).toEqual([STEP_CHECK_TOOL]);
  });

  it("takes the call made after the reminder", async () => {
    script([{ text: "Looks fine." }, { calls: [check({ done: true, reason: "It's there." })] }]);
    expect(await review()).toEqual({ done: true, reason: "It's there." });
  });

  it("doesn't take a call made beside a read: the read runs and the call is told to come alone", async () => {
    reads.length = 0;
    const sent = script([
      { calls: [readFile, check({ done: true, reason: "Surely fine." })] },
      { calls: [check({ done: false, missing: "a.ts has no limit", reason: "a.ts never sets it." })] },
    ]);
    expect(await review()).toEqual({ done: false, missing: "a.ts has no limit", reason: "a.ts never sets it." });
    expect(reads).toEqual(["read_file"]);
    const results = sent[1].messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(results).toEqual(["file text", `Error: ${STEP_CHECK_TOOL} counts only on its own: call it again with no other tool call beside it`]);
    // A reading round, so no reminder yet and the reads are still offered.
    expect(sent[1].tools).toEqual(["read_file", STEP_CHECK_TOOL]);
  });

  it("answers a refused call with what to fix, and goes on", async () => {
    const sent = script([
      { calls: [check({ done: true, missing: "isn't done", reason: "Mixed." })] },
      { calls: [check({ done: false, missing: "isn't done", reason: "Not there." })] },
    ]);
    expect(await review()).toEqual({ done: false, missing: "isn't done", reason: "Not there." });
    expect(sent[1].messages.at(-1)!.content).toMatch(/^Error: done is true but missing names something/);
  });

  it("offers only the answer tool once the reads run out, reminds once, then is not done", async () => {
    const rounds: Round[] = Array.from({ length: 8 }, () => ({ calls: [readFile] }));
    // With only the answer tool, a model that has read all along writes a read as text.
    rounds.push({ text: "<tool_call><function=read_file>" }, { text: "<tool_call><function=read_file>" });
    const sent = script(rounds);
    const r = await review();
    expect(r.done).toBe(false);
    expect(r.missing).toBe("the check gave no answer: <tool_call><function=read_file>");
    expect(sent).toHaveLength(10);
    expect(lastUser(sent[8])).toBe(REVIEW_ANSWER_NOW);
    expect(lastUser(sent[9])).toBe(REVIEW_ANSWER_MISSING);
    for (const s of sent.slice(8)) expect(s.tools).toEqual([STEP_CHECK_TOOL]);
    for (const s of sent.slice(0, 8)) expect(s.tools).toEqual(["read_file", STEP_CHECK_TOOL]);
  });

  it("is not done without asking the model when it has no answer tool", async () => {
    const sent = script([]);
    const r = await review([]);
    expect(r.done).toBe(false);
    expect(r.missing).toMatch(/^the check gave no answer: it had no report_step_check tool/);
    expect(sent).toHaveLength(0);
  });
});

// A failed step's note is the check call's fields: missing, then reason.
describe("checkNote", () => {
  it("says what is missing, then the check's reason, whole", () => {
    expect(checkNote({ missing: "the limit is still 200", reason: "config.ts says 200." })).toBe(
      "the limit is still 200. The check's reason: config.ts says 200.",
    );
    expect(checkNote({ missing: "No test yet.", reason: "tests/ has none." })).toBe("No test yet. The check's reason: tests/ has none.");
  });

  it("is just what is missing without a reason, or when the reason repeats it", () => {
    expect(checkNote({ missing: "the check gave no answer: (empty)" })).toBe("the check gave no answer: (empty)");
    expect(checkNote({ missing: "no test", reason: "no test" })).toBe("no test");
  });
});
