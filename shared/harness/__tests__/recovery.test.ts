import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { ChatMessage, PlanStep } from "../../types/index";

// vi.hoisted runs in the hoisted scope (same scope as vi.mock), so the
// variable is available when the mock factory is evaluated.
const { mockStreamChat } = vi.hoisted(() => ({
  mockStreamChat: vi.fn(),
}));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStreamChat };
});

import { runPlan, MAX_RECOVERY_ROUNDS, REASONING_ENDED_ERROR, REASONING_ENDED_STEP_NOTE, type RunPlanCallbacks } from "../agent";
import { NO_RESULT_STEP_NOTE, STEP_QUESTION_TOOL, STEP_RESULT_TOOL, STEP_VERDICT_TOOL, stepResultMissingPrompt, verdictMissingPrompt } from "../plan";
import { CHECK_ANSWER_DEFINITIONS, checkCall } from "./support/checkAnswer.ts";

// No real model: the check (checkStep → reviewStep → streamChat) answers from
// a script, one answer per check, and so does every reply of a step.

// The check's answers in order: "DONE" or "MISSING: ...", each given as a
// report_step_check call (checkCall). An empty script would mean a check
// nobody expected, so it fails the test.
function scriptChecks(answers: string[]) {
  const queue = [...answers];
  mockStreamChat.mockImplementation(async () => {
    const next = queue.shift();
    if (next === undefined) throw new Error("an unexpected check");
    return checkCall(next);
  });
}

interface Turn {
  text: string;
  // A command the turn ran, and what it printed. With tool "read_file", `run`
  // is the path and `printed` the file; with "write_file", `run` is the path
  // and `printed` the content written (the tool's result is the same text).
  command?: { run: string; printed: string; tool?: "run_command" | "read_file" | "write_file" };
  ok?: boolean;
  error?: string;
  // The step verdict tool's arguments: the turn's text ends with that call,
  // alone in its round.
  verdict?: { check_was_right: boolean; step_done_now: boolean; reason: string };
  // The step question tool's question: the turn's text ends with that call,
  // alone in its round.
  question?: string;
  // The step result tool's arguments, in its own round before the turn's
  // text. Left out: { finished: true }, as a step that finished reports; null:
  // no report at all.
  report?: { finished: boolean; question?: string } | null;
}

// A step reply's report that it finished, in its own round, for replies
// built by hand.
const reported = (planStep?: string, id = "done"): ChatMessage[] => [
  { role: "assistant", content: "", toolCalls: [{ id, name: STEP_RESULT_TOOL, arguments: JSON.stringify({ finished: true }) }], planStep },
  { role: "tool", toolCallId: id, content: "Result recorded.", planStep },
];

// Verdicts for the reply to a failed check.
const agrees = { check_was_right: true, step_done_now: false, reason: "The step isn't done yet." };
const fixed = { check_was_right: true, step_done_now: true, reason: "It wasn't done; I fixed it." };
const objects = { check_was_right: false, step_done_now: true, reason: "The limit is already 300." };

// A reply that plays the turns in order, appending the way chat does: the
// prompt, then the model's tool call and result and its text.
function scriptReplies(turns: Turn[]) {
  let n = 0;
  return vi.fn(async (prompt: string, before: ChatMessage[], opts?: { planStep?: string }) => {
    const turn = turns[n];
    if (!turn) throw new Error("an unexpected reply");
    const id = `call${n++}`;
    const planStep = opts?.planStep;
    const added: ChatMessage[] = [{ role: "user", content: prompt, planStep }];
    if (turn.command) {
      added.push({
        role: "assistant",
        content: "",
        toolCalls: [
          turn.command.tool === "read_file"
            ? { id, name: "read_file", arguments: JSON.stringify({ path: turn.command.run }) }
            : turn.command.tool === "write_file"
              ? { id, name: "write_file", arguments: JSON.stringify({ path: turn.command.run, content: turn.command.printed }) }
              : { id, name: "run_command", arguments: JSON.stringify({ command: turn.command.run }) },
        ],
        planStep,
      });
      added.push({ role: "tool", toolCallId: id, content: turn.command.printed, planStep });
    }
    const report = turn.report === undefined ? { finished: true } : turn.report;
    if (report && planStep) {
      added.push({ role: "assistant", content: "", toolCalls: [{ id: `r${n}`, name: STEP_RESULT_TOOL, arguments: JSON.stringify(report) }], planStep });
      added.push({ role: "tool", toolCallId: `r${n}`, content: "Result recorded.", planStep });
    }
    added.push({
      role: "assistant",
      content: turn.text,
      planStep,
      ...(turn.verdict && { toolCalls: [{ id: `v${n}`, name: STEP_VERDICT_TOOL, arguments: JSON.stringify(turn.verdict) }] }),
      ...(turn.question && { toolCalls: [{ id: `q${n}`, name: STEP_QUESTION_TOOL, arguments: JSON.stringify({ question: turn.question }) }] }),
    });
    if (turn.verdict) added.push({ role: "tool", toolCallId: `v${n}`, content: "Verdict recorded.", planStep });
    if (turn.question) added.push({ role: "tool", toolCallId: `q${n}`, content: "Question recorded.", planStep });
    return { ok: turn.ok !== false, messages: [...before, ...added], error: turn.error };
  });
}

function setup(steps: PlanStep[], reply: RunPlanCallbacks["reply"], overrides?: Partial<RunPlanCallbacks>) {
  const planRef = { current: steps as PlanStep[] | null };
  // Like Chat's: a patch replaces everything but the step's id and text.
  const setStep = vi.fn((id: string, patch: Omit<PlanStep, "id" | "text">) => {
    planRef.current = planRef.current!.map((s) => (s.id === id ? { id: s.id, text: s.text, ...patch } : s));
  });
  const cb: RunPlanCallbacks = {
    host: testHost,
    connector: { id: "test-connector" } as any,
    model: "test-model",
    abort: null,
    planRunningRef: { current: false },
    setPlanRunning: vi.fn(),
    messages: [],
    planRef,
    setStep,
    reply,
    setError: vi.fn(),
    setAbort: vi.fn(),
    modelLoaded: vi.fn().mockResolvedValue(true),
    models: [{ id: "test-model" }] as any[],
    workingDir: null,
    attachments: [],
    checkCommands: {},
    attachedPaths: () => [],
    sessionId: "test-session",
    modelOptions: {},
    toolDefinitions: [],
    checkAnswerDefinitions: CHECK_ANSWER_DEFINITIONS,
    ...overrides,
  };
  return { cb, planRef, setStep };
}

const twoSteps = (): PlanStep[] => [
  { id: "s1", text: "Merge llama/x into main", status: "pending" },
  { id: "s2", text: "Delete the branch", status: "pending" },
];
const statuses = (planRef: { current: PlanStep[] | null }) => planRef.current!.map((s) => s.status);
const blocked = { run: "git merge --ff-only llama/x", printed: "error: Your local changes would be overwritten by merge" };

beforeEach(() => {
  mockStreamChat.mockReset();
});

describe("runPlan recovery rounds", () => {
  it("allows two rounds", () => {
    expect(MAX_RECOVERY_ROUNDS).toBe(2);
  });

  it("recovers in round 1 and the plan continues", async () => {
    // Step 1: its turn, the dispute retry, one recovery round. Then step 2.
    const reply = scriptReplies([
      { text: "Merged.", command: blocked },
      { text: "I looked again.", verdict: agrees },
      { text: "I stashed your edit and merged.", command: { run: "git stash && git merge --ff-only llama/x", printed: "Fast-forward" } },
      { text: "Deleted." },
    ]);
    scriptChecks(["MISSING: main wasn't updated", "MISSING: main wasn't updated", "DONE", "DONE"]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);

    expect(statuses(planRef)).toEqual(["done", "done"]);
    expect(reply).toHaveBeenCalledTimes(4);
    // The round gets the check's words and what the step's commands printed.
    const prompt = reply.mock.calls[2][0];
    expect(prompt).toContain("Step 1 is blocked");
    expect(prompt).toContain("main wasn't updated");
    expect(prompt).toContain("$ run_command git merge --ff-only llama/x");
    expect(prompt).toContain("would be overwritten");
    // It's the same step's turn: its id, and the history from its start.
    expect(reply.mock.calls[2][2]).toMatchObject({ planStep: "s1", from: 0 });
    expect(cb.planRunningRef.current).toBe(false);
  });

  it("fails the step with the check's own note after two rounds and stops the loop", async () => {
    const long = "the branch still isn't merged because main has local edits ".repeat(8).trim();
    const reply = scriptReplies([
      { text: "Merged.", command: blocked },
      { text: "I looked again.", verdict: agrees },
      { text: "Tried again." },
      { text: "Tried once more." },
    ]);
    // After the step, the dispute retry and each of the two rounds.
    scriptChecks([`MISSING: ${long}`, `MISSING: ${long}`, `MISSING: ${long}`, `MISSING: ${long}`]);
    const { cb, planRef, setStep } = setup(twoSteps(), reply);
    await runPlan(cb);

    expect(statuses(planRef)).toEqual(["failed", "pending"]);
    expect(reply).toHaveBeenCalledTimes(2 + MAX_RECOVERY_ROUNDS);
    expect(mockStreamChat).toHaveBeenCalledTimes(2 + MAX_RECOVERY_ROUNDS);
    const note = planRef.current![0].note!;
    // The note is the check call's fields, whole: what is missing, then its
    // reason (checkAnswer's "It isn't there."), no cut, no ellipsis.
    expect(long.length).toBeGreaterThan(300);
    expect(note).toBe(`${long}. The check's reason: It isn't there.`);
    expect(note).not.toContain("…");
    // The second step never started.
    expect(setStep.mock.calls.some(([id]) => id === "s2")).toBe(false);
    expect(cb.planRunningRef.current).toBe(false);
  });

  it("shows only the end of long output to a round", async () => {
    const printed = "OLDEST-LINE\n" + "x".repeat(5000) + "\nNEWEST-LINE";
    const reply = scriptReplies([
      { text: "Done.", command: { run: "make", printed } },
      { text: "Fine.", verdict: agrees },
      { text: "", question: "Retry?" },
    ]);
    scriptChecks(["MISSING: build failed", "MISSING: build failed"]);
    const { cb } = setup(twoSteps(), reply);
    await runPlan(cb);
    const prompt = reply.mock.calls[2][0];
    expect(prompt).toContain("NEWEST-LINE");
    expect(prompt).not.toContain("OLDEST-LINE");
    expect(prompt).toContain("(earlier output cut)");
  });

  it("sets the step to waiting with the question tool's question and stops", async () => {
    const reply = scriptReplies([
      { text: "Merged.", command: blocked },
      { text: "I looked again.", verdict: agrees },
      {
        text: "main has your uncommitted edit to Chat.tsx.",
        command: { run: "git status --short", printed: " M src/Chat.tsx" },
        question: "Discard it or stash it?",
      },
    ]);
    scriptChecks(["MISSING: main wasn't updated", "MISSING: main wasn't updated"]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);

    expect(statuses(planRef)).toEqual(["waiting", "pending"]);
    expect(planRef.current![0].note).toBe("Discard it or stash it?");
    // No check after the question, no second round, no second step.
    expect(reply).toHaveBeenCalledTimes(3);
    expect(mockStreamChat).toHaveBeenCalledTimes(2);
    expect(cb.planRunningRef.current).toBe(false);
  });

  it("checks again after a recovery reply with no question call: a fix reply", async () => {
    const reply = scriptReplies([
      { text: "Merged.", command: blocked },
      { text: "I looked again.", verdict: agrees },
      { text: "I reran the merge.", command: { run: "git merge --ff-only llama/x", printed: "Fast-forward" } },
    ]);
    scriptChecks(["MISSING: main wasn't updated", "MISSING: main wasn't updated", "DONE"]);
    const one: PlanStep[] = [{ id: "s1", text: "Merge llama/x into main", status: "pending" }];
    const { cb, planRef } = setup(one, reply);
    await runPlan(cb);
    expect(mockStreamChat).toHaveBeenCalledTimes(3);
    expect(planRef.current![0]).toMatchObject({ status: "done", outcome: "addressed" });
  });

  it("doesn't stop on a QUESTION line in the text: the check runs again", async () => {
    const reply = scriptReplies([
      { text: "Merged.", command: blocked },
      { text: "I looked again.", verdict: agrees },
      { text: "main has your uncommitted edit.\nQUESTION: Discard it or stash it?" },
      { text: "Tried again." },
    ]);
    scriptChecks(["MISSING: main wasn't updated", "MISSING: main wasn't updated", "MISSING: main wasn't updated", "MISSING: main wasn't updated"]);
    const one: PlanStep[] = [{ id: "s1", text: "Merge llama/x into main", status: "pending" }];
    const { cb, planRef } = setup(one, reply);
    await runPlan(cb);
    // Not waiting: each round was checked, and the rounds ran out.
    expect(mockStreamChat).toHaveBeenCalledTimes(2 + MAX_RECOVERY_ROUNDS);
    expect(reply).toHaveBeenCalledTimes(2 + MAX_RECOVERY_ROUNDS);
    expect(planRef.current![0].status).toBe("failed");
    expect(planRef.current![0].note).toBe("main wasn't updated. The check's reason: It isn't there.");
  });

  it("doesn't count a question call made beside another call", async () => {
    // scriptReplies puts a command and the question in separate rounds, so
    // build the shared round by hand.
    const reply = vi.fn(async (prompt: string, before: ChatMessage[], opts?: { planStep?: string }) => {
      const planStep = opts?.planStep;
      const n = reply.mock.calls.length;
      const added: ChatMessage[] = [{ role: "user", content: prompt, planStep }];
      if (n === 1) added.push(...reported(planStep)); // n counts this call: 1 is the step's own reply
      if (n === 2) {
        added.push({
          role: "assistant",
          content: "",
          planStep,
          toolCalls: [
            { id: "r", name: "run_command", arguments: JSON.stringify({ command: "git stash" }) },
            { id: "q", name: STEP_QUESTION_TOOL, arguments: JSON.stringify({ question: "Discard or stash?" }) },
          ],
        });
        added.push({ role: "tool", toolCallId: "r", content: "Saved", planStep });
        added.push({ role: "tool", toolCallId: "q", content: "Question recorded.", planStep });
      }
      added.push({
        role: "assistant",
        content: "ok",
        planStep,
        ...(n === 1 && { toolCalls: [{ id: "v", name: STEP_VERDICT_TOOL, arguments: JSON.stringify(agrees) }] }),
      });
      if (n === 1) added.push({ role: "tool", toolCallId: "v", content: "Verdict recorded.", planStep });
      return { ok: true, messages: [...before, ...added] };
    });
    scriptChecks(["MISSING: a", "MISSING: a", "DONE"]);
    const one: PlanStep[] = [{ id: "s1", text: "Merge", status: "pending" }];
    const { cb, planRef } = setup(one, reply);
    await runPlan(cb);
    expect(mockStreamChat).toHaveBeenCalledTimes(3);
    expect(planRef.current![0].status).toBe("done");
  });

  it("offers the question tool to recovery replies only", async () => {
    const reply = scriptReplies([
      { text: "Merged.", command: blocked },
      { text: "I looked again.", verdict: agrees },
      { text: "Tried a rerun." },
      { text: "", question: "Stash or discard?" },
    ]);
    scriptChecks(["MISSING: a", "MISSING: a", "MISSING: a"]);
    const { cb } = setup(twoSteps(), reply);
    await runPlan(cb);
    const answers = reply.mock.calls.map((c) => (c[2] as { answers?: string } | undefined)?.answers);
    expect(answers).toEqual([undefined, "stepDispute", "stepRecovery", "stepRecovery"]);
  });

  it("asks in round 2 too", async () => {
    const reply = scriptReplies([
      { text: "Merged.", command: blocked },
      { text: "I looked again.", verdict: agrees },
      { text: "Tried a rerun." },
      { text: "", question: "Stash or discard?" },
    ]);
    scriptChecks(["MISSING: a", "MISSING: a", "MISSING: a"]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);
    expect(statuses(planRef)).toEqual(["waiting", "pending"]);
    expect(planRef.current![0].note).toBe("Stash or discard?");
    expect(reply).toHaveBeenCalledTimes(4);
  });

  it("passes the user's answer on when the waiting step reruns", async () => {
    const first = scriptReplies([
      { text: "Merged.", command: blocked },
      { text: "I looked again.", verdict: agrees },
      { text: "", question: "Discard it or stash it?" },
    ]);
    scriptChecks(["MISSING: main wasn't updated", "MISSING: main wasn't updated"]);
    const { cb, planRef } = setup(twoSteps(), first);
    await runPlan(cb);
    expect(planRef.current![0].status).toBe("waiting");

    // The user answers: PlanView sets the step pending with answer and asked.
    const asked = planRef.current![0].note!;
    planRef.current = planRef.current!.map((s, j) =>
      j === 0 ? { id: s.id, text: s.text, status: "pending", answer: "stash it", asked } : s,
    );
    const second = scriptReplies([{ text: "Stashed and merged." }, { text: "Deleted." }]);
    scriptChecks(["DONE", "DONE"]);
    cb.reply = second;
    await runPlan(cb);

    const prompt = second.mock.calls[0][0];
    expect(prompt).toContain("You asked: Discard it or stash it?");
    expect(prompt).toContain("The user answered your question: stash it");
    expect(prompt).toContain("Do step 1 of 2");
    expect(prompt.indexOf("The user answered")).toBeLessThan(prompt.indexOf("Do step 1"));
    expect(statuses(planRef)).toEqual(["done", "done"]);
    // The next step has no answer to send.
    expect(second.mock.calls[1][0]).not.toContain("The user answered");
  });

  it("reruns a waiting step without an answer as an ordinary step", async () => {
    const steps: PlanStep[] = [{ id: "s1", text: "Merge", status: "waiting", note: "Discard or stash?" }];
    const reply = scriptReplies([{ text: "Merged." }]);
    scriptChecks(["DONE"]);
    const { cb, planRef } = setup(steps, reply);
    await runPlan(cb);
    expect(reply.mock.calls[0][0]).not.toContain("The user answered");
    expect(statuses(planRef)).toEqual(["done"]);
  });

  it("keeps the answer on the step while it runs again", async () => {
    const steps: PlanStep[] = [
      { id: "s1", text: "Merge", status: "pending", answer: "stash it", asked: "Discard or stash?" },
    ];
    const reply = scriptReplies([{ text: "Merged." }]);
    scriptChecks(["DONE"]);
    const { cb, setStep } = setup(steps, reply);
    await runPlan(cb);
    expect(setStep.mock.calls[0]).toEqual(["s1", { status: "running", answer: "stash it", asked: "Discard or stash?" }]);
  });
});

describe("runPlan dispute path (unchanged by recovery)", () => {
  const file = { run: "src/limit.ts", printed: "export const limit = 300;", tool: "read_file" as const };

  it("holds a dispute that quotes what it read: disputed, no recovery round", async () => {
    const reply = scriptReplies([
      { text: "Set the limit.", command: file },
      { text: "The check is wrong.\n```\nexport const limit = 300;\n```", verdict: objects },
    ]);
    scriptChecks(["MISSING: the limit isn't 300"]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);

    expect(statuses(planRef)).toEqual(["disputed", "pending"]);
    expect(planRef.current![0].note).toContain("Llama says the check was wrong and the step is done now: The limit is already 300.");
    expect(planRef.current![0].note).toMatch(/^Check disputed\. Needs your input\. The check said: /);
    expect(reply).toHaveBeenCalledTimes(2);
    // Only the first check ran: no re-check, no round.
    expect(mockStreamChat).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls.some(([p]) => p.includes("is blocked"))).toBe(false);
    expect(cb.planRunningRef.current).toBe(false);
  });

  it("fails a dispute that didn't read the files: failed, no recovery round", async () => {
    const reply = scriptReplies([{ text: "Set the limit." }, { text: "The check is wrong.", verdict: objects }]);
    scriptChecks(["MISSING: the limit isn't 300"]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);

    expect(statuses(planRef)).toEqual(["failed", "pending"]);
    expect(planRef.current![0].note).toContain("without reading the files");
    expect(reply).toHaveBeenCalledTimes(2);
    expect(mockStreamChat).toHaveBeenCalledTimes(1);
  });

  it("re-checks after a dispute that fixed something and goes on when it's done", async () => {
    const reply = scriptReplies([
      { text: "Set the limit." },
      { text: "The check is right. Fixed it.", verdict: fixed, command: { run: "sed -i s/30/300/ src/limit.ts", printed: "" } },
      { text: "Deleted." },
    ]);
    scriptChecks(["MISSING: the limit isn't 300", "DONE", "DONE"]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);

    expect(statuses(planRef)).toEqual(["done", "done"]);
    expect(reply).toHaveBeenCalledTimes(3);
    expect(reply.mock.calls.some(([p]) => p.includes("is blocked"))).toBe(false);
  });

  it("offers the verdict tool to the reply after a failed check only", async () => {
    const reply = scriptReplies([
      { text: "Set the limit." },
      { text: "Fixed it.", verdict: fixed, command: { run: "src/limit.ts", printed: "export const limit = 300;", tool: "write_file" } },
      { text: "Deleted." },
    ]);
    scriptChecks(["MISSING: the limit isn't 300", "DONE", "DONE"]);
    const { cb } = setup(twoSteps(), reply);
    await runPlan(cb);
    const answers = reply.mock.calls.map((c) => (c[2] as { answers?: string } | undefined)?.answers);
    expect(answers).toEqual([undefined, "stepDispute", undefined]);
  });

  // The misread that started this: the model said the check was right, fixed
  // the step, and its "STEP DONE" (meaning "done now") read as "the check is
  // wrong". The call keeps the two apart, and a fix is always checked again.
  it("re-checks when the check was right and the step is done now with files changed, whatever the text says", async () => {
    const reply = scriptReplies([
      { text: "Set the limit." },
      {
        text: "The check was right; the limit was 30. I changed it.\n\nSTEP DONE",
        verdict: fixed,
        command: { run: "src/limit.ts", printed: "export const limit = 300;", tool: "write_file" },
      },
    ]);
    scriptChecks(["MISSING: the limit isn't 300", "DONE"]);
    const one: PlanStep[] = [{ id: "s1", text: "Set the limit", status: "pending" }];
    const { cb, planRef } = setup(one, reply);
    await runPlan(cb);
    expect(mockStreamChat).toHaveBeenCalledTimes(2);
    expect(planRef.current![0]).toMatchObject({ status: "done", outcome: "addressed" });
    expect(planRef.current![0].note ?? "").not.toContain("disputed");
  });

  it("re-checks a claimed dispute that changed files, rather than taking its word", async () => {
    const reply = scriptReplies([
      { text: "Set the limit.", command: file },
      { text: "The check is wrong.\n```\nexport const limit = 300;\n```", verdict: objects, command: { run: "src/limit.ts", printed: "export const limit = 300;", tool: "write_file" } },
    ]);
    scriptChecks(["MISSING: the limit isn't 300", "DONE"]);
    const one: PlanStep[] = [{ id: "s1", text: "Set the limit", status: "pending" }];
    const { cb, planRef } = setup(one, reply);
    await runPlan(cb);
    expect(mockStreamChat).toHaveBeenCalledTimes(2);
    expect(planRef.current![0].status).toBe("done");
  });

  it("asks once more when the reply has no verdict call, then takes the answer", async () => {
    const reply = scriptReplies([
      { text: "Set the limit.", command: file },
      { text: "The check is wrong.\n```\nexport const limit = 300;\n```\nSTEP DONE" },
      { text: "", verdict: objects },
    ]);
    scriptChecks(["MISSING: the limit isn't 300"]);
    const one: PlanStep[] = [{ id: "s1", text: "Set the limit", status: "pending" }];
    const { cb, planRef } = setup(one, reply);
    await runPlan(cb);
    expect(reply).toHaveBeenCalledTimes(3);
    expect(reply.mock.calls[2][0]).toBe(verdictMissingPrompt());
    expect(reply.mock.calls[2][2]).toMatchObject({ planStep: "s1", answers: "stepDispute" });
    // The quotes came in the first reply; the verdict in the second counts with them.
    expect(planRef.current![0].status).toBe("disputed");
    expect(mockStreamChat).toHaveBeenCalledTimes(1);
  });

  it("with no verdict after the one reminder, claims nothing and checks again", async () => {
    const reply = scriptReplies([
      { text: "Set the limit.", command: file },
      { text: "The check is wrong.\n```\nexport const limit = 300;\n```\nSTEP DONE" },
      { text: "STEP DONE" },
      { text: "Tried again." },
      { text: "Tried once more." },
    ]);
    scriptChecks(["MISSING: the limit isn't 300", "MISSING: the limit isn't 300", "MISSING: the limit isn't 300", "MISSING: the limit isn't 300"]);
    const one: PlanStep[] = [{ id: "s1", text: "Set the limit", status: "pending" }];
    const { cb, planRef } = setup(one, reply);
    await runPlan(cb);
    // One reminder only, then the re-check (not a dispute, never done) and the recovery rounds.
    expect(reply.mock.calls.filter(([p]) => p === verdictMissingPrompt())).toHaveLength(1);
    expect(mockStreamChat).toHaveBeenCalledTimes(2 + MAX_RECOVERY_ROUNDS);
    expect(planRef.current![0].status).toBe("failed");
  });

  it("doesn't count a verdict call made beside another call", async () => {
    // scriptReplies puts a command and the verdict in separate rounds, so build
    // the shared round by hand.
    const reply = vi.fn(async (prompt: string, before: ChatMessage[], opts?: { planStep?: string }) => {
      const planStep = opts?.planStep;
      const n = reply.mock.calls.length;
      const added: ChatMessage[] = [{ role: "user", content: prompt, planStep }];
      if (n === 1) added.push(...reported(planStep)); // n counts this call: 1 is the step's own reply
      if (n === 1) {
        added.push({ role: "assistant", content: "", planStep, toolCalls: [{ id: "r1", name: "read_file", arguments: JSON.stringify({ path: file.run }) }] });
        added.push({ role: "tool", toolCallId: "r1", content: file.printed, planStep });
      }
      if (n === 2) {
        added.push({
          role: "assistant",
          content: "The check is wrong.\n```\nexport const limit = 300;\n```",
          planStep,
          toolCalls: [
            { id: "r2", name: "read_file", arguments: JSON.stringify({ path: file.run }) },
            { id: "v2", name: STEP_VERDICT_TOOL, arguments: JSON.stringify(objects) },
          ],
        });
        added.push({ role: "tool", toolCallId: "r2", content: file.printed, planStep });
        added.push({ role: "tool", toolCallId: "v2", content: "Verdict recorded.", planStep });
      }
      added.push({ role: "assistant", content: "ok", planStep });
      return { ok: true, messages: [...before, ...added] };
    });
    scriptChecks(["MISSING: the limit isn't 300", "DONE"]);
    const one: PlanStep[] = [{ id: "s1", text: "Set the limit", status: "pending" }];
    const { cb, planRef } = setup(one, reply);
    await runPlan(cb);
    // The reminder was asked, then (still no call alone) the check looked again.
    expect(reply.mock.calls[2][0]).toBe(verdictMissingPrompt());
    expect(mockStreamChat).toHaveBeenCalledTimes(2);
    expect(planRef.current![0].status).toBe("done");
  });
});

describe("runPlan sets how a done step passed", () => {
  const file = { run: "src/limit.ts", printed: "export const limit = 300;", tool: "read_file" as const };
  const one = (): PlanStep[] => [{ id: "s1", text: "Set the limit", status: "pending" }];

  it("sets \"passed\" when the first check passes", async () => {
    const reply = scriptReplies([{ text: "Set the limit." }]);
    scriptChecks(["DONE"]);
    const { cb, planRef } = setup(one(), reply);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "done", outcome: "passed" });
  });

  it("sets \"addressed\" when the check found a problem, the model fixed it and the re-check passed", async () => {
    const reply = scriptReplies([
      { text: "Set the limit." },
      { text: "The check is right. Fixed it.", verdict: fixed, command: { run: "sed -i s/30/300/ src/limit.ts", printed: "" } },
    ]);
    scriptChecks(["MISSING: the limit isn't 300", "DONE"]);
    const { cb, planRef } = setup(one(), reply);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "done", outcome: "addressed" });
  });

  it("sets \"addressed\" when a recovery round fixed it", async () => {
    const reply = scriptReplies([
      { text: "Merged.", command: blocked },
      { text: "I looked again.", verdict: agrees },
      { text: "I stashed your edit and merged.", command: { run: "git stash && git merge --ff-only llama/x", printed: "Fast-forward" } },
    ]);
    scriptChecks(["MISSING: main wasn't updated", "MISSING: main wasn't updated", "DONE"]);
    const { cb, planRef } = setup(one(), reply);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "done", outcome: "addressed" });
  });

  it("sets \"addressed\" when a failed check command was fixed", async () => {
    const reply = scriptReplies([
      { text: "Wrote it.", command: { run: "src/limit.ts", printed: "export const limit = 30;", tool: "write_file" } },
      { text: "Fixed the test.", command: { run: "src/limit.ts", printed: "export const limit = 300;", tool: "write_file" } },
    ]);
    scriptChecks(["DONE"]);
    // The check command fails once, then passes.
    const runCheckCommand = vi
      .fn()
      .mockResolvedValueOnce({ command: "npm test", output: "1 failed", passed: false })
      .mockResolvedValueOnce({ command: "npm test", output: "ok", passed: true });
    const { cb, planRef } = setup(one(), reply, {
      host: { ...testHost, runCheckCommand },
      workingDir: "/work",
      checkCommands: { "/work": "npm test" },
    });
    await runPlan(cb);
    expect(reply).toHaveBeenCalledTimes(2);
    expect(planRef.current![0]).toMatchObject({ status: "done", outcome: "addressed" });
  });

  it("gives a step whose check command still fails no outcome", async () => {
    const reply = scriptReplies([
      { text: "Wrote it.", command: { run: "src/limit.ts", printed: "export const limit = 30;", tool: "write_file" } },
      { text: "Tried.", command: { run: "src/limit.ts", printed: "export const limit = 31;", tool: "write_file" } },
    ]);
    scriptChecks([]);
    const runCheckCommand = vi.fn().mockResolvedValue({ command: "npm test", output: "1 failed", passed: false });
    const { cb, planRef } = setup(one(), reply, {
      host: { ...testHost, runCheckCommand },
      workingDir: "/work",
      checkCommands: { "/work": "npm test" },
    });
    await runPlan(cb);
    expect(planRef.current![0].status).toBe("failed");
    expect(planRef.current![0].outcome).toBeUndefined();
  });

  it("gives a failed step no outcome", async () => {
    const reply = scriptReplies([{ text: "Set the limit." }, { text: "The check is wrong.", verdict: objects }]);
    scriptChecks(["MISSING: the limit isn't 300"]);
    const { cb, planRef } = setup(one(), reply);
    await runPlan(cb);
    expect(planRef.current![0].status).toBe("failed");
    expect(planRef.current![0].outcome).toBeUndefined();
  });

  it("gives a disputed step no outcome", async () => {
    const reply = scriptReplies([
      { text: "Set the limit.", command: file },
      { text: "The check is wrong.\n```\nexport const limit = 300;\n```", verdict: objects },
    ]);
    scriptChecks(["MISSING: the limit isn't 300"]);
    const { cb, planRef } = setup(one(), reply);
    await runPlan(cb);
    expect(planRef.current![0].status).toBe("disputed");
    expect(planRef.current![0].outcome).toBeUndefined();
  });

  it("clears the outcome when the step runs again", async () => {
    const steps: PlanStep[] = [{ id: "s1", text: "Set the limit", status: "pending", outcome: "addressed" }];
    const reply = scriptReplies([{ text: "Set the limit." }]);
    scriptChecks(["DONE"]);
    const { cb, planRef, setStep } = setup(steps, reply);
    await runPlan(cb);
    // The running patch replaces everything but id and text, so the old
    // outcome is gone while it runs; the new run sets its own.
    expect(setStep.mock.calls[0][1]).not.toHaveProperty("outcome");
    expect(planRef.current![0].outcome).toBe("passed");
  });
});

describe("runPlan with the step check off", () => {
  const one = (): PlanStep[] => [{ id: "s1", text: "Set the limit", status: "pending" }];
  const write = (printed: string) => ({ run: "src/limit.ts", printed, tool: "write_file" as const });

  it("asks the model nothing and marks each step done when its reply ends ok", async () => {
    const reply = scriptReplies([{ text: "Merged.", command: blocked }, { text: "Deleted." }]);
    // An empty script: any check request fails the test.
    scriptChecks([]);
    const { cb, planRef } = setup(twoSteps(), reply, { checkSteps: false });
    await runPlan(cb);

    expect(statuses(planRef)).toEqual(["done", "done"]);
    expect(planRef.current![0].outcome).toBe("passed");
    expect(mockStreamChat).not.toHaveBeenCalled();
    // No dispute retry and no recovery round: one reply per step.
    expect(reply).toHaveBeenCalledTimes(2);
    expect(cb.setAbort).not.toHaveBeenCalledWith(expect.anything(), "check");
  });

  it("still leaves a step whose reply failed pending", async () => {
    const reply = scriptReplies([{ text: "", ok: false, error: "TypeError: fetch failed" }]);
    scriptChecks([]);
    const { cb, planRef } = setup(twoSteps(), reply, { checkSteps: false });
    await runPlan(cb);
    expect(statuses(planRef)).toEqual(["pending", "pending"]);
    expect(planRef.current![0].note).toContain("The reply failed");
  });

  it("still runs the check command: fixed once, the step is done as addressed", async () => {
    const reply = scriptReplies([{ text: "Wrote it.", command: write("30") }, { text: "Fixed.", command: write("300") }]);
    scriptChecks([]);
    const runCheckCommand = vi
      .fn()
      .mockResolvedValueOnce({ command: "npm test", output: "1 failed", passed: false })
      .mockResolvedValueOnce({ command: "npm test", output: "ok", passed: true });
    const { cb, planRef } = setup(one(), reply, {
      checkSteps: false,
      host: { ...testHost, runCheckCommand },
      workingDir: "/work",
      checkCommands: { "/work": "npm test" },
    });
    await runPlan(cb);
    expect(runCheckCommand).toHaveBeenCalledTimes(2);
    expect(planRef.current![0]).toMatchObject({ status: "done", outcome: "addressed" });
    expect(mockStreamChat).not.toHaveBeenCalled();
  });

  it("still fails a step whose check command keeps failing", async () => {
    const reply = scriptReplies([{ text: "Wrote it.", command: write("30") }, { text: "Tried.", command: write("31") }]);
    scriptChecks([]);
    const runCheckCommand = vi.fn().mockResolvedValue({ command: "npm test", output: "1 failed", passed: false });
    const { cb, planRef } = setup(one(), reply, {
      checkSteps: false,
      host: { ...testHost, runCheckCommand },
      workingDir: "/work",
      checkCommands: { "/work": "npm test" },
    });
    await runPlan(cb);
    expect(planRef.current![0].status).toBe("failed");
    expect(planRef.current![0].note).toContain("`npm test` still fails");
    expect(mockStreamChat).not.toHaveBeenCalled();
  });

  it("asks a step's reply nothing more once it ends without an error, even with no closing text", async () => {
    // A reply that ends its reasoning without a tool call or a reply is the
    // turn loop's to retry (reasoningRetry.test.ts); the plan runner adds no ask.
    const quiet = scriptReplies([{ text: "", command: { run: "src/limit.ts", printed: "limit = 30", tool: "read_file" } }]);
    scriptChecks([]);
    const { cb, planRef } = setup(one(), quiet, { checkSteps: false });
    await runPlan(cb);
    expect(quiet).toHaveBeenCalledTimes(1);
    expect(planRef.current![0]).toMatchObject({ status: "done", outcome: "passed" });
    expect(mockStreamChat).not.toHaveBeenCalled();
  });

  it("never marks a step done just because its reply ended ok: no report means not done", async () => {
    // Chat 938e5d70: "Step 2 is not done — I stopped to ask" was ticked off.
    const reply = scriptReplies([
      { text: "Step 1 is not done — I stopped to ask.", report: null },
      { text: "I stopped to ask.", report: null },
    ]);
    scriptChecks([]);
    const { cb, planRef } = setup(twoSteps(), reply, { checkSteps: false });
    await runPlan(cb);
    expect(reply).toHaveBeenCalledTimes(2);
    expect(reply.mock.calls[1][0]).toBe(stepResultMissingPrompt());
    expect(planRef.current![0]).toMatchObject({ status: "failed", note: NO_RESULT_STEP_NOTE, stopped: { kind: "noResult" } });
    expect(planRef.current![0].outcome).toBeUndefined();
    expect(planRef.current![1].status).toBe("pending");
    expect(mockStreamChat).not.toHaveBeenCalled();
  });

  it("checks as before when it is on or left out", async () => {
    for (const checkSteps of [true, undefined]) {
      mockStreamChat.mockReset();
      const reply = scriptReplies([{ text: "Set the limit." }, { text: "The check is wrong.", verdict: objects }]);
      scriptChecks(["MISSING: the limit isn't 300"]);
      const { cb, planRef } = setup(one(), reply, checkSteps === undefined ? {} : { checkSteps });
      await runPlan(cb);
      expect(mockStreamChat).toHaveBeenCalledTimes(1);
      expect(reply).toHaveBeenCalledTimes(2);
      expect(planRef.current![0].status).toBe("failed");
    }
  });
});

describe("runPlan when a step's reply ended its reasoning without a tool call or a reply twice", () => {
  // The reply runTurn returns then (askAgain): not ok, with REASONING_ENDED_ERROR.
  const endedTwice = { text: "", ok: false, error: REASONING_ENDED_ERROR };

  it.each([true, false, undefined])("fails the step with a note and stops the plan (step check: %s)", async (checkSteps) => {
    const reply = scriptReplies([endedTwice]);
    // An empty script: no check runs after the failed reply.
    scriptChecks([]);
    const { cb, planRef } = setup(twoSteps(), reply, checkSteps === undefined ? {} : { checkSteps });
    await runPlan(cb);
    expect(reply).toHaveBeenCalledTimes(1);
    expect(statuses(planRef)).toEqual(["failed", "pending"]);
    expect(planRef.current![0].note).toBe(REASONING_ENDED_STEP_NOTE);
    expect(mockStreamChat).not.toHaveBeenCalled();
  });

  it("fails the step when it happens in a later reply of the step too (the dispute retry)", async () => {
    const reply = scriptReplies([{ text: "Set the limit." }, endedTwice]);
    scriptChecks(["MISSING: the limit isn't 300"]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);
    expect(reply).toHaveBeenCalledTimes(2);
    expect(statuses(planRef)).toEqual(["failed", "pending"]);
    expect(planRef.current![0].note).toBe(REASONING_ENDED_STEP_NOTE);
  });

  it("leaves any other failed reply pending, as before", async () => {
    const reply = scriptReplies([{ text: "", ok: false, error: "TypeError: fetch failed" }]);
    scriptChecks([]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);
    expect(statuses(planRef)).toEqual(["pending", "pending"]);
  });
});

describe("runPlan never starts a recovery round after a failed reply or an abort", () => {
  const noRound = (reply: { mock: { calls: unknown[][] } }) =>
    expect(reply.mock.calls.some(([p]) => (p as string).includes("is blocked"))).toBe(false);

  // The check's answers in order, then the user aborts: the signal fires and
  // the request throws, as fetch does.
  function scriptChecksThenAbort(answers: string[], ctl: { current: AbortController | null }) {
    const queue = [...answers];
    mockStreamChat.mockImplementation(async () => {
      const next = queue.shift();
      if (next === undefined) {
        ctl.current?.abort();
        throw new Error("The operation was aborted");
      }
      return checkCall(next);
    });
  }
  const aborting = () => {
    const ctl: { current: AbortController | null } = { current: null };
    return { ctl, setAbort: vi.fn((c: AbortController | null) => void (c && (ctl.current = c))) };
  };

  it("stops with the step pending when the step's own reply failed", async () => {
    const reply = scriptReplies([{ text: "", ok: false, error: "TypeError: fetch failed" }]);
    scriptChecks([]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);

    expect(statuses(planRef)).toEqual(["pending", "pending"]);
    expect(planRef.current![0].note).toBe("The reply failed: Couldn't reach the llama server.");
    expect(reply).toHaveBeenCalledTimes(1);
    expect(mockStreamChat).not.toHaveBeenCalled();
    expect(cb.planRunningRef.current).toBe(false);
  });

  it("stops with the step pending when the dispute retry's reply failed", async () => {
    const reply = scriptReplies([{ text: "Merged.", command: blocked }, { text: "", ok: false, error: "TypeError: fetch failed" }]);
    scriptChecks(["MISSING: main wasn't updated"]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);

    expect(statuses(planRef)).toEqual(["pending", "pending"]);
    expect(planRef.current![0].note).toContain("The reply failed");
    expect(reply).toHaveBeenCalledTimes(2);
    expect(mockStreamChat).toHaveBeenCalledTimes(1);
    noRound(reply);
  });

  it("stops with the step pending when a recovery round's reply failed, with no second round", async () => {
    const reply = scriptReplies([
      { text: "Merged.", command: blocked },
      { text: "I looked again.", verdict: agrees },
      { text: "", ok: false, error: "The reply was cut off." },
    ]);
    scriptChecks(["MISSING: a", "MISSING: a"]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);

    expect(statuses(planRef)).toEqual(["pending", "pending"]);
    expect(planRef.current![0].note).toContain("The reply failed");
    expect(reply).toHaveBeenCalledTimes(3);
    // No check after the failed round.
    expect(mockStreamChat).toHaveBeenCalledTimes(2);
  });

  it("keeps the answer when the rerun's reply fails", async () => {
    const steps: PlanStep[] = [
      { id: "s1", text: "Merge", status: "pending", answer: "stash it", asked: "Discard or stash?" },
    ];
    const reply = scriptReplies([{ text: "", ok: false, error: "TypeError: fetch failed" }]);
    const { cb, planRef } = setup(steps, reply);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "pending", answer: "stash it", asked: "Discard or stash?" });
  });

  it("stops without a note when the run is aborted during the first check", async () => {
    const { ctl, setAbort } = aborting();
    const reply = scriptReplies([{ text: "Merged.", command: blocked }]);
    scriptChecksThenAbort([], ctl);
    const { cb, planRef } = setup(twoSteps(), reply, { setAbort });
    await runPlan(cb);

    expect(ctl.current?.signal.aborted).toBe(true);
    expect(statuses(planRef)).toEqual(["pending", "pending"]);
    expect(planRef.current![0].note).toBeUndefined();
    expect(reply).toHaveBeenCalledTimes(1);
    expect(cb.setError).not.toHaveBeenCalled();
    expect(cb.planRunningRef.current).toBe(false);
  });

  it("starts no round when the run is aborted during the re-check after the dispute", async () => {
    const { ctl, setAbort } = aborting();
    const reply = scriptReplies([{ text: "Merged.", command: blocked }, { text: "I looked again.", verdict: agrees }]);
    scriptChecksThenAbort(["MISSING: a"], ctl);
    const { cb, planRef } = setup(twoSteps(), reply, { setAbort });
    await runPlan(cb);

    expect(statuses(planRef)).toEqual(["pending", "pending"]);
    expect(reply).toHaveBeenCalledTimes(2);
    expect(cb.setError).not.toHaveBeenCalled();
    noRound(reply);
  });

  it("starts no second round when the run is aborted during the first round's check", async () => {
    const { ctl, setAbort } = aborting();
    const reply = scriptReplies([
      { text: "Merged.", command: blocked },
      { text: "I looked again.", verdict: agrees },
      { text: "Tried a rerun." },
    ]);
    scriptChecksThenAbort(["MISSING: a", "MISSING: a"], ctl);
    const { cb, planRef } = setup(twoSteps(), reply, { setAbort });
    await runPlan(cb);

    expect(statuses(planRef)).toEqual(["pending", "pending"]);
    expect(reply).toHaveBeenCalledTimes(3);
    expect(cb.setError).not.toHaveBeenCalled();
  });
});

// A step is never skipped (AGENTS.md): it is done only when its own reply
// reported finished with the step result tool, and the check agrees when on.
describe("runPlan counts a step done only on its own finished report", () => {
  const checkSettings: [string, Partial<RunPlanCallbacks>][] = [["on", {}], ["off", { checkSteps: false }]];

  it.each(checkSettings)("with the check %s, a blocked report waits with its question and the run stops", async (_, over) => {
    const reply = scriptReplies([{ text: "Steps 2 and 3 can't build apart.", report: { finished: false, question: "Merge steps 2 and 3, or stop?" } }]);
    scriptChecks([]);
    const { cb, planRef } = setup(twoSteps(), reply, over);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "waiting", note: "Merge steps 2 and 3, or stop?" });
    expect(planRef.current![1].status).toBe("pending");
    // No reminder, no check.
    expect(reply).toHaveBeenCalledTimes(1);
    expect(mockStreamChat).not.toHaveBeenCalled();
  });

  it.each(checkSettings)("with the check %s, no report after one reminder is not done and the run stops", async (_, over) => {
    const reply = scriptReplies([{ text: "Done, I think.", report: null }, { text: "Yes.", report: null }]);
    scriptChecks([]);
    const { cb, planRef } = setup(twoSteps(), reply, over);
    await runPlan(cb);
    expect(reply).toHaveBeenCalledTimes(2);
    expect(reply.mock.calls[1][0]).toBe(stepResultMissingPrompt());
    expect(reply.mock.calls[1][2]).toMatchObject({ planStep: "s1" });
    expect(statuses(planRef)).toEqual(["failed", "pending"]);
    expect(planRef.current![0]).toMatchObject({ note: NO_RESULT_STEP_NOTE, stopped: { kind: "noResult" } });
    expect(mockStreamChat).not.toHaveBeenCalled();
  });

  it.each(checkSettings)("with the check %s, the reminder answered with a blocked report waits", async (_, over) => {
    const reply = scriptReplies([{ text: "Hm.", report: null }, { text: "I need a choice.", report: { finished: false, question: "Which branch?" } }]);
    scriptChecks([]);
    const { cb, planRef } = setup(twoSteps(), reply, over);
    await runPlan(cb);
    expect(statuses(planRef)).toEqual(["waiting", "pending"]);
    expect(planRef.current![0].note).toBe("Which branch?");
  });

  it("with the check off, the reminder answered with finished counts as done", async () => {
    const reply = scriptReplies([{ text: "Merged.", report: null }, { text: "Reported." }, { text: "Deleted." }]);
    scriptChecks([]);
    const { cb, planRef } = setup(twoSteps(), reply, { checkSteps: false });
    await runPlan(cb);
    expect(statuses(planRef)).toEqual(["done", "done"]);
    expect(reply).toHaveBeenCalledTimes(3);
  });

  it("with the check on, a finished report is still checked, and a check that disagrees isn't done", async () => {
    const reply = scriptReplies([{ text: "Merged." }, { text: "I looked again.", verdict: agrees }, { text: "Tried." }, { text: "Tried again." }]);
    scriptChecks(["MISSING: a", "MISSING: a", "MISSING: a", "MISSING: a"]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);
    expect(statuses(planRef)).toEqual(["failed", "pending"]);
    expect(planRef.current![0].stopped).toEqual({ kind: "checkMissing", missing: "a" });
  });

  it("a dispute retry that reports the step blocked waits", async () => {
    const reply = scriptReplies([{ text: "Merged." }, { text: "I can't tell.", report: { finished: false, question: "Keep or drop the change?" } }]);
    scriptChecks(["MISSING: a"]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);
    expect(statuses(planRef)).toEqual(["waiting", "pending"]);
    expect(planRef.current![0].note).toBe("Keep or drop the change?");
    expect(reply).toHaveBeenCalledTimes(2);
  });

  it("a recovery round that reports the step blocked waits, like the question tool", async () => {
    const reply = scriptReplies([
      { text: "Merged." },
      { text: "I looked again.", verdict: agrees },
      { text: "It needs a choice.", report: { finished: false, question: "Stash or discard?" } },
    ]);
    scriptChecks(["MISSING: a", "MISSING: a"]);
    const { cb, planRef } = setup(twoSteps(), reply);
    await runPlan(cb);
    expect(statuses(planRef)).toEqual(["waiting", "pending"]);
    expect(planRef.current![0].note).toBe("Stash or discard?");
  });

  it("a reply cut off by Stop reports nothing and stays not done", async () => {
    const reply = scriptReplies([{ text: "", ok: false }]);
    scriptChecks([]);
    const { cb, planRef } = setup(twoSteps(), reply, { checkSteps: false });
    await runPlan(cb);
    expect(statuses(planRef)).toEqual(["pending", "pending"]);
    expect(reply).toHaveBeenCalledTimes(1);
  });
});
