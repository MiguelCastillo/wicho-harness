import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { ChatMessage, PlanStep } from "../../types/index";

// How a step stopped is saved on the step (PlanStep.stopped). The runner's
// Stop and the restart settle record theirs on the server side
// (backend/__tests__/runners.test.ts, restart.test.ts); runPlan records the rest.

const { mockStreamChat } = vi.hoisted(() => ({ mockStreamChat: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStreamChat };
});

import { runPlan, runTurn, REASONING_ENDED_ERROR, type RunPlanCallbacks, type RunTurnCallbacks } from "../agent";
import { cantPickUp, pickUpAt, readStepStop, STEP_STOP_KINDS, STEP_QUESTION_TOOL, STEP_RESULT_TOOL, STEP_VERDICT_TOOL, NO_RESULT_STEP_NOTE, stopForError, stepStopMessage, stepStopNote, windowFullError } from "../index";
import { CHECK_ANSWER_DEFINITIONS, checkCall } from "./support/checkAnswer.ts";

// The check's answers in order ("DONE" or "MISSING: ...", each given as a
// report_step_check call); one nobody expected fails the test.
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
  write?: string;
  ok?: boolean;
  error?: string;
  // The step verdict tool's arguments: the turn's text ends with that call.
  verdict?: object;
  // The step question tool's question (a recovery reply asking the user).
  question?: string;
  // The step result tool's arguments, in its own round before the text.
  // Left out: { finished: true }; null: no report.
  report?: { finished: boolean; question?: string } | null;
}

// Verdicts for the reply to a failed check (see STEP_VERDICT_TOOL).
const agrees = { check_was_right: true, step_done_now: false, reason: "Not done yet." };
const fixed = { check_was_right: true, step_done_now: true, reason: "Fixed it." };
const objects = { check_was_right: false, step_done_now: true, reason: "It's done already." };

// The text message a turn ends with, with its answer call (verdict or
// question) and result if any.
function closing(text: string, planStep: string | undefined, turn: Turn, id: string): ChatMessage[] {
  const call = turn.verdict
    ? { name: STEP_VERDICT_TOOL, args: turn.verdict }
    : turn.question
      ? { name: STEP_QUESTION_TOOL, args: { question: turn.question } }
      : null;
  if (!call) return [{ role: "assistant", content: text, planStep }];
  return [
    { role: "assistant", content: text, planStep, toolCalls: [{ id, name: call.name, arguments: JSON.stringify(call.args) }] },
    { role: "tool", toolCallId: id, content: "Recorded.", planStep },
  ];
}

// Replies in order; `write` makes the turn change a file, so the check command runs.
function scriptReplies(turns: Turn[]) {
  let n = 0;
  return vi.fn(async (prompt: string, before: ChatMessage[], opts?: { planStep?: string }) => {
    const turn = turns[n];
    if (!turn) throw new Error("an unexpected reply");
    const id = `call${n++}`;
    const planStep = opts?.planStep;
    const added: ChatMessage[] = [{ role: "user", content: prompt, planStep }];
    if (turn.write !== undefined) {
      added.push({ role: "assistant", content: "", toolCalls: [{ id, name: "write_file", arguments: JSON.stringify({ path: "src/a.ts", content: turn.write }) }], planStep });
      added.push({ role: "tool", toolCallId: id, content: turn.write, planStep });
    }
    const report = turn.report === undefined ? { finished: true } : turn.report;
    if (report && planStep) {
      added.push({ role: "assistant", content: "", toolCalls: [{ id: `r${id}`, name: STEP_RESULT_TOOL, arguments: JSON.stringify(report) }], planStep });
      added.push({ role: "tool", toolCallId: `r${id}`, content: "Result recorded.", planStep });
    }
    added.push(...closing(turn.text, planStep, turn, `v${id}`));
    return { ok: turn.ok !== false, messages: [...before, ...added], error: turn.error };
  });
}

function setup(steps: PlanStep[], reply: RunPlanCallbacks["reply"], overrides?: Partial<RunPlanCallbacks>) {
  const planRef = { current: steps as PlanStep[] | null };
  // Like the runner's: a patch replaces everything but the step's id and text.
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

const one = (extra: Partial<PlanStep> = {}): PlanStep[] => [{ id: "s1", text: "Set the limit", status: "pending", ...extra }];
const failingCommand = (output: string) => ({
  host: { ...testHost, runCheckCommand: vi.fn().mockResolvedValue({ command: "npm test", output, passed: false }) },
  workingDir: "/work",
  checkCommands: { "/work": "npm test" },
});

beforeEach(() => {
  mockStreamChat.mockReset();
});

describe("runPlan records how a step stopped", () => {
  it.each([true, false])("reasoningEnded: the reply ended in reasoning twice (step check %s)", async (checkSteps) => {
    const { cb, planRef } = setup(one(), scriptReplies([{ text: "", ok: false, error: REASONING_ENDED_ERROR }]), { checkSteps });
    scriptChecks([]);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "failed", stopped: { kind: "reasoningEnded" } });
  });

  it("modelError: the reply failed with an error, kept whole", async () => {
    const error = "Error: POST /v1/chat/completions: 400 context too long";
    const { cb, planRef } = setup(one(), scriptReplies([{ text: "", ok: false, error }]));
    scriptChecks([]);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "pending", stopped: { kind: "modelError", message: error } });
  });

  it("windowFull: what the step would send no longer fit the window", async () => {
    const { cb, planRef } = setup(one(), scriptReplies([{ text: "", ok: false, error: `Error: ${windowFullError(12, true)}` }]));
    scriptChecks([]);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "pending", stopped: { kind: "windowFull" } });
  });

  it("no stop for a reply that ended with no error (a Stop is the runner's to record)", async () => {
    const { cb, planRef } = setup(one(), scriptReplies([{ text: "", ok: false }]));
    scriptChecks([]);
    await runPlan(cb);
    expect(planRef.current![0].status).toBe("pending");
    expect(planRef.current![0]).not.toHaveProperty("stopped");
  });

  it.each([true, false])("checkCommand: the command and the first lines it printed (step check %s)", async (checkSteps) => {
    const output = "$ npm test\nFAIL src/a.test.ts\nexpected 300, got 30\nmore\n[exit code 1]";
    const { cb, planRef } = setup(one(), scriptReplies([{ text: "Wrote it.", write: "30" }, { text: "Tried.", write: "31" }]), { checkSteps, ...failingCommand(output) });
    scriptChecks([]);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({
      status: "failed",
      stopped: { kind: "checkCommand", command: "npm test", output: "FAIL src/a.test.ts expected 300, got 30" },
    });
  });

  it("checkCommand: when the command fails after the dispute retry", async () => {
    const runCheckCommand = vi.fn()
      .mockResolvedValueOnce({ command: "npm test", output: "ok", passed: true })
      .mockResolvedValue({ command: "npm test", output: "$ npm test\nbroke\n[exit code 1]", passed: false });
    const reply = scriptReplies([{ text: "Wrote it.", write: "30" }, { text: "The check is right. Fixed it.", write: "300", verdict: fixed }]);
    scriptChecks(["MISSING: the limit isn't 300"]);
    const { cb, planRef } = setup(one(), reply, { ...failingCommand(""), host: { ...testHost, runCheckCommand } });
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "failed", stopped: { kind: "checkCommand", command: "npm test", output: "broke" } });
  });

  it("checkMissing: a dispute that didn't read the files fails on what the check found missing", async () => {
    const reply = scriptReplies([{ text: "Set the limit." }, { text: "The check is wrong.", verdict: objects }]);
    scriptChecks(["MISSING: the limit isn't 300"]);
    const { cb, planRef } = setup(one(), reply);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "failed", stopped: { kind: "checkMissing", missing: "the limit isn't 300" } });
  });

  it("checkMissing: still not done after the recovery rounds", async () => {
    const reply = scriptReplies([{ text: "Set it." }, { text: "I looked again.", verdict: agrees }, { text: "Tried." }, { text: "Tried again." }]);
    scriptChecks(["MISSING: a", "MISSING: a", "MISSING: b", "MISSING: c"]);
    const { cb, planRef } = setup(one(), reply);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "failed", stopped: { kind: "checkMissing", missing: "c" } });
  });

  it.each([true, false])("noResult: the step never reported finishing, even after the reminder (step check %s)", async (checkSteps) => {
    const reply = scriptReplies([{ text: "Set it.", report: null }, { text: "Done.", report: null }]);
    scriptChecks([]);
    const { cb, planRef } = setup(one(), reply, { checkSteps });
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "failed", note: NO_RESULT_STEP_NOTE, stopped: { kind: "noResult" } });
  });

  it("a waiting step and a done step record no stop", async () => {
    const reply = scriptReplies([{ text: "Set the limit." }, { text: "I looked again.", verdict: agrees }, { text: "", question: "Which file?" }]);
    scriptChecks(["MISSING: a", "MISSING: a"]);
    const waiting = setup(one(), reply);
    await runPlan(waiting.cb);
    expect(waiting.planRef.current![0].status).toBe("waiting");
    expect(waiting.planRef.current![0]).not.toHaveProperty("stopped");

    scriptChecks(["DONE"]);
    const done = setup(one(), scriptReplies([{ text: "Set it." }]));
    await runPlan(done.cb);
    expect(done.planRef.current![0].status).toBe("done");
    expect(done.planRef.current![0]).not.toHaveProperty("stopped");
  });

  it("running the step again clears its recorded stop", async () => {
    scriptChecks(["DONE"]);
    const { cb, planRef, setStep } = setup(one({ stopped: { kind: "reasoningEnded" } }), scriptReplies([{ text: "Set it." }]), { messages: stoppedHistory() });
    await runPlan(cb);
    expect(setStep.mock.calls[0][1]).not.toHaveProperty("stopped");
    expect(planRef.current![0]).not.toHaveProperty("stopped");
  });
});

describe("readStepStop", () => {
  it("reads each kind in the list with its details", () => {
    const all: PlanStep["stopped"][] = [
      { kind: "reasoningEnded" },
      { kind: "modelError", message: "Couldn't reach" },
      { kind: "windowFull" },
      { kind: "appRestarted" },
      { kind: "userStopped" },
      { kind: "checkCommand", command: "npm test", output: "FAIL" },
      { kind: "checkMissing", missing: "the test" },
      { kind: "noResult" },
    ];
    expect(all.map((s) => s!.kind)).toEqual([...STEP_STOP_KINDS]);
    for (const stopped of all) expect(readStepStop({ stopped })).toEqual(stopped);
  });

  it("reads no stop, an unknown kind or missing details as none", () => {
    for (const stopped of [undefined, null, "reasoningEnded", {}, { kind: "somethingNew" }, { kind: "modelError" }, { kind: "checkCommand", command: "x" }, { kind: "checkMissing", missing: 3 }]) {
      expect(readStepStop({ stopped } as any)).toBeNull();
    }
    expect(readStepStop(null)).toBeNull();
  });

  it("drops fields it doesn't know", () => {
    expect(readStepStop({ stopped: { kind: "userStopped", extra: 1 } })).toEqual({ kind: "userStopped" });
    expect(readStepStop({ stopped: { kind: "windowFull", tokens: "lots" } })).toEqual({ kind: "windowFull" });
  });

  it("stopForError: a model error, and a full window as its own kind", () => {
    expect(stopForError("TypeError: fetch failed")).toEqual({ kind: "modelError", message: "TypeError: fetch failed" });
    expect(stopForError(windowFullError(3, true))).toEqual({ kind: "windowFull" });
    expect(stopForError(`Error: ${windowFullError(3, true)}`)).toEqual({ kind: "windowFull" });
  });
});

describe("the note sent when a stopped step is picked up", () => {
  // The approved texts, with each kind's details filled in: the reason only.
  const notes: [NonNullable<PlanStep["stopped"]>, string][] = [
    [{ kind: "reasoningEnded" }, "Your last attempt ended in a reasoning block, with no tool call and no reply."],
    [{ kind: "modelError", message: "TypeError: fetch failed" }, "Your last attempt was cut off by an error between the app and the model server: TypeError: fetch failed."],
    [{ kind: "windowFull" }, "Your last attempt stopped because it filled the model's context window."],
    [{ kind: "appRestarted" }, "Your last attempt was cut off because the app restarted."],
    [{ kind: "userStopped" }, "The user stopped your last attempt."],
    [{ kind: "checkCommand", command: "npm test", output: "FAIL src/a.test.ts expected 300, got 30" }, "`npm test` still fails: FAIL src/a.test.ts expected 300, got 30."],
    [{ kind: "checkMissing", missing: "the limit isn't 300" }, "The check still says this step isn't done: the limit isn't 300."],
    [{ kind: "noResult" }, "Your last attempt ended without reporting whether the step finished."],
  ];

  it("each kind in the list has its approved text, details filled in", () => {
    expect(notes.map(([s]) => s.kind)).toEqual([...STEP_STOP_KINDS]);
    for (const [stop, text] of notes) expect(stepStopNote(stop)).toBe(text);
  });

  it("the message is the app's note on the step, sent as a user message", () => {
    for (const [stop, text] of notes) {
      expect(stepStopMessage(stop, "s1")).toEqual({ role: "user", content: text, retryNote: true, planStep: "s1" });
    }
  });
});

// A stopped step's history: the chat before the plan, the step's "Do step 1"
// (marked opensStep), a round that wrote a file, and a round that ended in
// reasoning alone (endedEmpty, never sent).
const OPENS = 1;
// One stop of each kind, with its details.
const notesByKind: Record<(typeof STEP_STOP_KINDS)[number], NonNullable<PlanStep["stopped"]>> = {
  reasoningEnded: { kind: "reasoningEnded" },
  modelError: { kind: "modelError", message: "TypeError: fetch failed" },
  windowFull: { kind: "windowFull" },
  appRestarted: { kind: "appRestarted" },
  userStopped: { kind: "userStopped" },
  checkCommand: { kind: "checkCommand", command: "npm test", output: "FAIL" },
  checkMissing: { kind: "checkMissing", missing: "the test" },
  noResult: { kind: "noResult" },
};
const stoppedHistory = (): ChatMessage[] => [
  { role: "user", content: "Make a plan" },
  { role: "user", content: "Do step 1 of 1: Set the limit", planStep: "s1", opensStep: true },
  { role: "assistant", content: "", toolCalls: [{ id: "w1", name: "write_file", arguments: JSON.stringify({ path: "src/a.ts", content: "30" }) }], planStep: "s1" },
  { role: "tool", toolCallId: "w1", content: "Wrote src/a.ts", planStep: "s1" },
  { role: "assistant", content: "", reasoning: "Now the test…", endedEmpty: true, planStep: "s1" },
];

describe("pickUpAt", () => {
  const stopped = { id: "s1", stopped: { kind: "reasoningEnded" } };

  it("is the step's latest Do step message when work is kept after it", () => {
    expect(pickUpAt(stoppedHistory(), stopped)).toBe(OPENS);
    const twice = [...stoppedHistory(), { role: "user", content: "Do step 1 again", planStep: "s1", opensStep: true } as ChatMessage, { role: "assistant", content: "Reading.", planStep: "s1" } as ChatMessage];
    expect(pickUpAt(twice, stopped)).toBe(5);
  });

  it("is none with no stop, an unknown kind, an unmarked start or nothing kept after it", () => {
    expect(pickUpAt(stoppedHistory(), { id: "s1" })).toBe(-1);
    expect(pickUpAt(stoppedHistory(), { id: "s1", stopped: { kind: "somethingNew" } })).toBe(-1);
    expect(pickUpAt(stoppedHistory().map(({ opensStep: _o, ...m }) => m), stopped)).toBe(-1);
    const nothingKept: ChatMessage[] = [
      ...stoppedHistory().slice(0, 2),
      { role: "assistant", content: "", reasoning: "…", endedEmpty: true, planStep: "s1" },
      { role: "user", content: "Your last attempt ended…", retryNote: true, planStep: "s1" },
      { role: "assistant", content: "Half a sentence", cutOff: true, planStep: "s1" },
    ];
    expect(pickUpAt(nothingKept, stopped)).toBe(-1);
  });
});

// Replies in order, recording what each was sent; the message sent carries the
// marks reply was asked for, as the turn loop writes them.
function markedReplies(texts: (string | { text: string; verdict: object })[]) {
  let n = 0;
  return vi.fn(async (prompt: string, before: ChatMessage[], opts?: { planStep?: string; opensStep?: boolean; retryNote?: boolean }) => {
    const turn = texts[n++];
    if (turn === undefined) throw new Error("an unexpected reply");
    const { text, verdict } = typeof turn === "string" ? { text: turn, verdict: undefined } : turn;
    const planStep = opts?.planStep;
    const sent: ChatMessage = { role: "user", content: prompt, planStep, ...(opts?.opensStep ? { opensStep: true } : {}), ...(opts?.retryNote ? { retryNote: true } : {}) };
    // Each reply reports the step finished, in its own round, as a step does.
    const reported: ChatMessage[] = [
      { role: "assistant", content: "", toolCalls: [{ id: `r${n}`, name: STEP_RESULT_TOOL, arguments: JSON.stringify({ finished: true }) }], planStep },
      { role: "tool", toolCallId: `r${n}`, content: "Result recorded.", planStep },
    ];
    return { ok: true, messages: [...before, sent, ...reported, ...closing(text, planStep, { text, verdict }, `v${n}`)] };
  });
}

describe("runPlan picks a stopped step up where it stopped", () => {
  it("a fresh step's Do step message is marked as its start", async () => {
    scriptChecks(["DONE"]);
    const reply = markedReplies(["Set it."]);
    const { cb } = setup(one(), reply);
    await runPlan(cb);
    expect(reply.mock.calls[0][0]).toContain("Do step 1 of 1");
    expect(reply.mock.calls[0][2]).toMatchObject({ planStep: "s1", from: 0, opensStep: true });
  });

  it.each(STEP_STOP_KINDS.map((kind) => notesByKind[kind]))("sends the step's history and the %s note, no second Do step", async (stop) => {
    scriptChecks(["DONE"]);
    const reply = markedReplies(["Set it."]);
    const { cb, planRef } = setup(one({ status: stop.kind === "modelError" ? "pending" : "failed", stopped: stop }), reply, { messages: stoppedHistory() });
    await runPlan(cb);
    expect(reply).toHaveBeenCalledTimes(1);
    const [text, before, opts] = reply.mock.calls[0];
    expect(text).toBe(stepStopNote(stop));
    expect(text).not.toContain("Do step");
    // The history as it is, from the step's Do step message on; the round that
    // ended in reasoning is still there for the turn loop to leave out.
    expect(before).toEqual(stoppedHistory());
    expect(opts).toMatchObject({ planStep: "s1", from: OPENS, retryNote: true });
    expect(opts).not.toHaveProperty("opensStep");
    expect(planRef.current![0]).toMatchObject({ status: "done" });
    expect(planRef.current![0]).not.toHaveProperty("stopped");
  });

  it.each([true, false])("then runs the check command, and the check when it is on (step check %s)", async (checkSteps) => {
    const runCheckCommand = vi.fn().mockResolvedValue({ command: "npm test", output: "ok", passed: true });
    scriptChecks(checkSteps ? ["DONE"] : []);
    const reply = markedReplies(["Set it."]);
    const { cb, planRef } = setup(one({ status: "failed", stopped: { kind: "reasoningEnded" } }), reply, {
      messages: stoppedHistory(), checkSteps, workingDir: "/work", checkCommands: { "/work": "npm test" }, host: { ...testHost, runCheckCommand },
    });
    await runPlan(cb);
    expect(runCheckCommand).toHaveBeenCalledTimes(1);
    expect(mockStreamChat).toHaveBeenCalledTimes(checkSteps ? 1 : 0);
    expect(planRef.current![0].status).toBe("done");
  });

  it("goes through the usual retries after it, as a first reply would", async () => {
    // The check finds something missing: the dispute retry follows, and a
    // dispute that read nothing fails on what the check found, as it would
    // after a step's first reply.
    scriptChecks(["MISSING: the test"]);
    const reply = markedReplies(["Set it.", { text: "The check is wrong.", verdict: objects }]);
    const { cb, planRef } = setup(one({ status: "failed", stopped: { kind: "userStopped" } }), reply, { messages: stoppedHistory() });
    await runPlan(cb);
    expect(reply).toHaveBeenCalledTimes(2);
    expect(reply.mock.calls[1][0]).toContain("the test");
    expect(reply.mock.calls[1][2]).toMatchObject({ planStep: "s1", from: OPENS });
    expect(planRef.current![0]).toMatchObject({ status: "failed", stopped: { kind: "checkMissing", missing: "the test" } });
  });

});

describe("Continue never starts a step over; only Rerun step does", () => {
  const unmarked = () => stoppedHistory().map(({ opensStep: _o, ...m }) => m);
  // Started steps that can't be picked up: no kept work, no marked start, no
  // messages at all, and a note with no stop (chats saved before stop kinds).
  const cases: [string, PlanStep[], ChatMessage[]][] = [
    ...STEP_STOP_KINDS.map((kind): [string, PlanStep[], ChatMessage[]] => [`${kind}, nothing kept`, one({ status: "failed", stopped: notesByKind[kind] }), stoppedHistory().slice(0, 2)]),
    ["no marked start", one({ status: "pending", stopped: { kind: "userStopped" } }), unmarked()],
    ["no messages", one({ status: "failed", stopped: { kind: "checkMissing", missing: "the test" } }), []],
    ["a note and no stop", one({ status: "pending", note: "The reply failed: timeout" }), stoppedHistory()],
    ["failed with no stop", one({ status: "failed", note: "the test" }), stoppedHistory()],
    ["an unknown stop kind", one({ status: "pending", stopped: { kind: "somethingNew" } as any }), stoppedHistory()],
  ];

  it.each(cases)("a Continue that can't pick up (%s) sends nothing, changes nothing and says to use Rerun step", async (_name, steps, messages) => {
    scriptChecks([]);
    const reply = markedReplies([]);
    const before = structuredClone(steps);
    const { cb, planRef, setStep } = setup(steps, reply, { messages });
    await runPlan(cb);
    expect(reply).not.toHaveBeenCalled();
    expect(setStep).not.toHaveBeenCalled();
    expect(planRef.current).toEqual(before);
    expect(cb.setError).toHaveBeenCalledWith(cantPickUp(1));
    expect(cantPickUp(1)).toMatch(/^Error: .*Use Rerun step 1/);
  });

  it("a Continue on a stopped step sends its note, never a second Do step", async () => {
    scriptChecks(["DONE"]);
    const reply = markedReplies(["Set it."]);
    const { cb } = setup(one({ status: "failed", stopped: { kind: "userStopped" } }), reply, { messages: stoppedHistory() });
    await runPlan(cb);
    const sent = reply.mock.calls.map((c) => c[0] as string);
    expect(sent.some((t) => t.includes("Do step"))).toBe(false);
    expect(reply.mock.calls.some((c) => (c[2] as { opensStep?: boolean })?.opensStep)).toBe(false);
  });

  it("Rerun step (back to pending, no note or stop) sends a new Do step, history or not", async () => {
    for (const messages of [stoppedHistory(), stoppedHistory().slice(0, 2), unmarked(), []]) {
      scriptChecks(["DONE"]);
      const reply = markedReplies(["Set it."]);
      const { cb, planRef } = setup(one(), reply, { messages });
      await runPlan(cb);
      expect(reply.mock.calls[0][0]).toContain("Do step 1 of 1");
      expect(reply.mock.calls[0][2]).toMatchObject({ from: messages.length, opensStep: true });
      expect(cb.setError).not.toHaveBeenCalled();
      expect(planRef.current![0].status).toBe("done");
    }
  });

  it("an answered question reruns the step with a new Do step that carries the answer", async () => {
    scriptChecks(["DONE"]);
    const reply = markedReplies(["Set it."]);
    const { cb } = setup(one({ answer: "src/a.ts", asked: "Which file?" }), reply, { messages: stoppedHistory() });
    await runPlan(cb);
    expect(reply.mock.calls[0][0]).toContain("Do step 1 of 1");
    expect(reply.mock.calls[0][0]).toContain("src/a.ts");
    expect(reply.mock.calls[0][2]).toMatchObject({ opensStep: true });
  });

  it("the next step after a done one starts with its Do step, as before", async () => {
    scriptChecks(["DONE"]);
    const reply = markedReplies(["Did two."]);
    const steps: PlanStep[] = [{ id: "s1", text: "Set the limit", status: "done" }, { id: "s2", text: "Test it", status: "pending" }];
    const { cb, planRef } = setup(steps, reply, { messages: stoppedHistory() });
    await runPlan(cb);
    expect(reply.mock.calls[0][0]).toContain("Do step 2 of 2");
    expect(reply.mock.calls[0][2]).toMatchObject({ planStep: "s2", opensStep: true });
    expect(planRef.current![1].status).toBe("done");
  });
});

describe("the turn that picks a step up", () => {
  it("sends the kept history with the note as one message after the last kept one", async () => {
    mockStreamChat.mockImplementation(async (_req: unknown, onDelta: (d: { content?: string }) => void) => {
      onDelta({ content: "Set it." });
      return { toolCalls: [] };
    });
    const note = stepStopNote({ kind: "appRestarted" });
    const cb = {
      host: testHost,
      setMessages: () => {}, setError: () => {}, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
      refreshModels: () => {}, askUser: async () => true,
      todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
      planAnchor: null, planContext: null, planSummary: null,
    } as unknown as RunTurnCallbacks;
    const r = await runTurn({
      connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false, planStep: "s1",
      systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
      history: stoppedHistory().slice(OPENS), forgotten: stoppedHistory().slice(0, OPENS), workingDir: "/w", attached: [], chatId: "a",
      controller: new AbortController(), started: 0, text: note, retryNote: true,
    }, cb);
    expect(r.ok).toBe(true);
    const sent: ChatMessage[] = mockStreamChat.mock.calls[0][0].messages;
    const said = sent.filter((m) => m.role !== "system").map((m) => m.content);
    expect(said).toEqual(["Do step 1 of 1: Set the limit", "", "Wrote src/a.ts", note]);
    expect(sent.some((m) => m.endedEmpty)).toBe(false);
    // Saved after the kept messages as the app's note on the step, never as a new Do step.
    const saved = r.messages.find((m) => m.content === note)!;
    expect(saved).toMatchObject({ role: "user", retryNote: true, planStep: "s1" });
    expect(saved).not.toHaveProperty("opensStep");
  });
});
