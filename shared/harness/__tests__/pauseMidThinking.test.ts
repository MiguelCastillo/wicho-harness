import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { ChatMessage, PlanStep } from "../../types/index";

// A reply cut off by Pause always counts as stopped, never as a finished step,
// even when the cut came while the model was still thinking: no text and no
// tool call yet, and the wire handing back what it had instead of throwing.
// (Chat 7851be66: the step's last reply was reasoning only, and the step was
// marked done with the step check off.)

const { mockStreamChat } = vi.hoisted(() => ({ mockStreamChat: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStreamChat };
});

import { runPlan, runTurn, type RunPlanCallbacks, type RunTurnCallbacks, type RunTurnConfig } from "../agent";

// The controller of the step reply in progress: Pause aborts it.
let stepController: AbortController | null = null;
// Requests that were not the step's own reply (the step check's), answered DONE.
let checks = 0;

// The step's reply streams some reasoning, Pause aborts it, and the wire
// returns what it had: no text, no tool calls, no stop reason. Any other
// request (the check) says DONE, so only the runner can keep the step from passing.
function pauseWhileThinking() {
  mockStreamChat.mockImplementation(async (_req: unknown, onDelta: (d: { content?: string; reasoning?: string }) => void, signal?: AbortSignal) => {
    if (stepController && signal === stepController.signal) {
      onDelta({ reasoning: "Let me look at the files first…" });
      stepController.abort();
      return { toolCalls: [] };
    }
    checks++;
    onDelta({ content: "DONE" });
    return { toolCalls: [] };
  });
}

function turnCallbacks(): RunTurnCallbacks {
  return {
    host: testHost,
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true,
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
    planAnchor: null, planContext: null, planSummary: null,
  } as unknown as RunTurnCallbacks;
}

function turnConfig(controller: AbortController, extra: Partial<RunTurnConfig> = {}): RunTurnConfig {
  return {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller, started: 0, text: "Do step 1 of 2: Set the limit",
    ...extra,
  };
}

// The runner's reply: one real turn per call, each with its own controller,
// the step's history from `from` on and the rest kept as forgotten.
function realReply() {
  return vi.fn(async (text: string, before: ChatMessage[], opts?: { planStep?: string; from?: number; opensStep?: boolean; retryNote?: boolean }) => {
    const controller = new AbortController();
    stepController = controller;
    const from = opts?.from ?? before.length;
    const r = await runTurn(turnConfig(controller, {
      text,
      history: before.slice(from),
      forgotten: before.slice(0, from),
      planStep: opts?.planStep,
      ...(opts?.opensStep ? { opensStep: true } : {}),
      ...(opts?.retryNote ? { retryNote: true } : {}),
    }), turnCallbacks());
    return { ok: r.ok, messages: r.messages, error: r.error };
  });
}

const twoSteps = (): PlanStep[] => [
  { id: "s1", text: "Set the limit", status: "pending" },
  { id: "s2", text: "Test it", status: "pending" },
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
    checkSteps,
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
  };
  return { cb, planRef, setStep };
}

beforeEach(() => {
  mockStreamChat.mockReset();
  stepController = null;
  checks = 0;
});

describe("Pause while a step's reply is still thinking", () => {
  it.each([false, true])("the step is not done, has no outcome, and no later step starts (step check %s)", async (checkSteps) => {
    pauseWhileThinking();
    const reply = realReply();
    const { cb, planRef, setStep } = setup(reply, checkSteps);
    await runPlan(cb);

    const [first, second] = planRef.current!;
    expect(first.status).not.toBe("done");
    expect(first).not.toHaveProperty("outcome");
    expect(setStep.mock.calls.some(([, patch]) => patch.status === "done")).toBe(false);
    // Only the paused step's reply was asked for; step 2 never started.
    expect(reply).toHaveBeenCalledTimes(1);
    expect(second.status).toBe("pending");
    expect(setStep.mock.calls.some(([id]) => id === "s2")).toBe(false);
    // Nor was the cut-off reply checked.
    expect(checks).toBe(0);
  });
});

describe("runTurn on a reply aborted mid-thinking", () => {
  it("returns ok false when its controller was aborted", async () => {
    pauseWhileThinking();
    const controller = new AbortController();
    stepController = controller;
    const r = await runTurn(turnConfig(controller, { planStep: "s1", opensStep: true }), turnCallbacks());
    expect(controller.signal.aborted).toBe(true);
    expect(r.ok).toBe(false);
  });
});
