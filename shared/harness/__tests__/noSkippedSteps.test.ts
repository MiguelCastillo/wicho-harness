import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { ChatMessage, PlanStep } from "../../types/index";

// The guard for AGENTS.md, "A plan step is never skipped": "it doesnt matter
// how a step is stopped or paused, we cant skip steps". A step that reports
// itself blocked, never reports, whose reply errors, or that is ended by Stop
// is not done, and the next step's request is never sent — with the step
// check on and with it off. Only a step's own finished report (and, with the
// check on, the check's agreement) ticks it off. Chat 938e5d70 is why: with
// checks off, a step that said "I stopped to ask" was marked done and the run
// went on to the next step.

const { mockStreamChat } = vi.hoisted(() => ({ mockStreamChat: vi.fn() }));

// The check's model request goes through the shared client; faked here.
vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStreamChat };
});

import { runPlan, type RunPlanCallbacks } from "../agent";
import { NO_RESULT_STEP_NOTE } from "../index";
import { CHECK_ANSWER_DEFINITIONS, checkCall } from "./support/checkAnswer.ts";
import { reported } from "./support/stepResult.ts";

type Report = { finished: boolean; question?: string } | null;
interface Turn {
  // The step's report (STEP_RESULT_TOOL); null: none.
  report: Report;
  ok?: boolean;
  error?: string;
}

// Each step's replies in order (step 1's, then step 2's); one nobody expected
// fails the test with the prompt it was sent.
function scriptReplies(turns: Turn[], next: Turn[] = []) {
  const queues: Record<string, Turn[]> = { s1: [...turns], s2: [...next] };
  let n = 0;
  return vi.fn(async (prompt: string, before: ChatMessage[], opts?: { planStep?: string }) => {
    const planStep = opts?.planStep;
    const turn = planStep ? queues[planStep]?.shift() : undefined;
    n++;
    if (!turn) throw new Error(`an unexpected reply for ${planStep}: ${prompt.slice(0, 60)}`);
    const added: ChatMessage[] = [{ role: "user", content: prompt, planStep }];
    if (turn.report) added.push(...reported(planStep, `r${n}`, turn.report));
    // What the step said in words decides nothing (chat 938e5d70's step 2).
    added.push({ role: "assistant", content: "Step 1 is not done — I stopped to ask.", planStep });
    return { ok: turn.ok !== false, messages: [...before, ...added], error: turn.error };
  });
}

const twoSteps = (): PlanStep[] => [
  { id: "s1", text: "Set the limit", status: "pending" },
  { id: "s2", text: "Test the limit", status: "pending" },
];

function setup(reply: RunPlanCallbacks["reply"], checkSteps: boolean) {
  const planRef = { current: twoSteps() as PlanStep[] | null };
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
    checkSteps,
  };
  return { cb, planRef, setStep };
}

// Every request runPlan sent for a step.
const sentFor = (reply: ReturnType<typeof scriptReplies>, step: string) =>
  reply.mock.calls.filter((c) => (c[2] as { planStep?: string } | undefined)?.planStep === step);

// No step patch ever marked a step done.
const neverDone = (setStep: ReturnType<typeof setup>["setStep"]) =>
  expect(setStep.mock.calls.filter(([, patch]) => patch.status === "done")).toEqual([]);

beforeEach(() => {
  mockStreamChat.mockReset();
  // No check is expected unless a test sets one up.
  mockStreamChat.mockImplementation(async () => {
    throw new Error("an unexpected check");
  });
});

describe.each([false, true])("a plan step is never skipped (step check %s)", (checkSteps) => {
  it("a step reporting blocked waits with its question; no check, no next step", async () => {
    const reply = scriptReplies([{ report: { finished: false, question: "Merge steps 2 and 3?" } }]);
    const { cb, planRef, setStep } = setup(reply, checkSteps);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "waiting", note: "Merge steps 2 and 3?" });
    expect(planRef.current![1].status).toBe("pending");
    expect(sentFor(reply, "s2")).toEqual([]);
    expect(mockStreamChat).not.toHaveBeenCalled();
    neverDone(setStep);
  });

  it("a step never reporting is reminded once, then fails; no check, no next step", async () => {
    const reply = scriptReplies([{ report: null }, { report: null }]);
    const { cb, planRef, setStep } = setup(reply, checkSteps);
    await runPlan(cb);
    expect(sentFor(reply, "s1")).toHaveLength(2);
    expect(planRef.current![0]).toMatchObject({ status: "failed", note: NO_RESULT_STEP_NOTE, stopped: { kind: "noResult" } });
    expect(planRef.current![1].status).toBe("pending");
    expect(sentFor(reply, "s2")).toEqual([]);
    expect(mockStreamChat).not.toHaveBeenCalled();
    neverDone(setStep);
  });

  it("a step whose reply errors goes back to pending with the error; no next step", async () => {
    const error = "Error: TypeError: fetch failed";
    // Even a finished report made before the error doesn't count.
    const reply = scriptReplies([{ report: { finished: true }, ok: false, error }]);
    const { cb, planRef, setStep } = setup(reply, checkSteps);
    await runPlan(cb);
    expect(planRef.current![0]).toMatchObject({ status: "pending", stopped: { kind: "modelError" } });
    expect(planRef.current![1].status).toBe("pending");
    expect(sentFor(reply, "s2")).toEqual([]);
    expect(mockStreamChat).not.toHaveBeenCalled();
    neverDone(setStep);
  });

  it("a step ended by Stop goes back to pending; no next step", async () => {
    // A Stop (or Pause) cuts the reply off: not ok, with no error.
    const reply = scriptReplies([{ report: { finished: true }, ok: false }]);
    const { cb, planRef, setStep } = setup(reply, checkSteps);
    await runPlan(cb);
    expect(planRef.current![0].status).toBe("pending");
    expect(planRef.current![1].status).toBe("pending");
    expect(sentFor(reply, "s2")).toEqual([]);
    expect(mockStreamChat).not.toHaveBeenCalled();
    neverDone(setStep);
  });
});

describe("a step reporting finished", () => {
  it("with the step check off, is done and the next step runs", async () => {
    const reply = scriptReplies([{ report: { finished: true } }], [{ report: { finished: true } }]);
    const { cb, planRef } = setup(reply, false);
    await runPlan(cb);
    expect(planRef.current!.map((s) => s.status)).toEqual(["done", "done"]);
    expect(planRef.current![0]).toMatchObject({ outcome: "passed" });
    expect(sentFor(reply, "s2")).toHaveLength(1);
    expect(mockStreamChat).not.toHaveBeenCalled();
  });

  it("with the step check on, waits for the check before it is done or the next step is sent", async () => {
    // Step 1's check is held until the test answers it; step 2's says DONE.
    let answer!: (said: string) => void;
    let asked!: () => void;
    const checkAsked = new Promise<void>((res) => (asked = res));
    mockStreamChat
      .mockImplementationOnce(() => new Promise((res) => {
        answer = (said) => res(checkCall(said));
        asked();
      }))
      .mockImplementationOnce(async () => checkCall("DONE"));
    const reply = scriptReplies([{ report: { finished: true } }], [{ report: { finished: true } }]);
    const { cb, planRef } = setup(reply, true);
    const run = runPlan(cb);
    await checkAsked;
    // The step reported finished, but the check hasn't answered yet.
    expect(planRef.current![0].status).toBe("running");
    expect(sentFor(reply, "s2")).toEqual([]);
    answer("DONE");
    await run;
    expect(mockStreamChat).toHaveBeenCalledTimes(2);
    expect(planRef.current!.map((s) => s.status)).toEqual(["done", "done"]);
    expect(planRef.current![0]).toMatchObject({ outcome: "passed" });
    expect(sentFor(reply, "s2")).toHaveLength(1);
  });
});
