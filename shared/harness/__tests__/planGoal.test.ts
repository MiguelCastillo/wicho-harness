import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../agent";
import { stepPrompt } from "../plan";
import { PLAN_STEPS_DEFINITIONS, planStepsInstruction, writesSteps } from "./support/planSteps.ts";

// The model calls create_plan, then answers the steps turn with the goal and
// steps (write_plan_steps). The tool server is a mock that accepts the
// create_plan call or refuses it ("Error: ..."). What the turn loop does with
// the answer's goal is what is checked here.

const STEPS = [{ summary: "First", text: "Do the first thing" }];
const planCall = (args: object) => ({ id: "p1", name: "create_plan", arguments: JSON.stringify(args) });

// `answer` is the steps turn's answer; null when no steps turn is expected.
function setup(answer: object | null, toolResult: string, saved: { steps: any[]; summary: string | null; anchor: string | null } | null = null) {
  mockStream.mockResolvedValueOnce({ toolCalls: [planCall({})], usage: undefined });
  if (answer) mockStream.mockImplementationOnce(writesSteps(answer));
  mockStream.mockResolvedValue({ toolCalls: [], usage: undefined });
  mockRunTool.mockResolvedValue({ result: toolResult });
  const state = saved ?? { steps: [], summary: null, anchor: null };
  const planRef = { current: saved ? saved.steps : (null as any[] | null) };
  const cb: Partial<RunTurnCallbacks> = {
    host: { ...testHost, planStepsInstruction },
    setMessages: () => {},
    setError: () => {},
    setFailed: () => {},
    setUsage: () => {},
    setAbort: () => {},
    refreshModels: () => {},
    askUser: async () => true as any,
    attach: () => {},
    setWorkingDir: () => {},
    setPlanProposal: () => {},
    setPastPlans: () => {},
    setPlanAnchor: (a) => { state.anchor = a; },
    setPlanContext: () => {},
    setPlanSummary: (s) => { state.summary = s; },
    changePlan: (s) => { state.steps = s; planRef.current = s; },
    todosRef: { current: [] },
    planRef,
    planRunningRef: { current: false },
    planAnchor: state.anchor,
    planContext: null,
    planSummary: state.summary,
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: true,
    systemPrompt: "sys", toolDefinitions: [], planStepsDefinitions: PLAN_STEPS_DEFINITIONS, toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/w", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "go",
  };
  return { config, cb: cb as RunTurnCallbacks, state };
}

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("what a step is told", () => {
  const steps = [
    { id: "s1", text: "Do the first thing", status: "done" as const },
    { id: "s2", text: "Do the second thing", status: "pending" as const },
  ];

  it("has its own instruction, the background note, the plan list and the changed files, and no task line", () => {
    const prompt = stepPrompt(steps, 1, ["a/b.ts"], "Keep the old names.");
    expect(prompt).toContain("What the steps need from the conversation:\nKeep the old names.");
    expect(prompt).toContain("[x] 1. Do the first thing");
    expect(prompt).toContain("[ ] 2. Do the second thing");
    expect(prompt).toContain("a/b.ts");
    expect(prompt).toContain("Do step 2 of 2: Do the second thing");
    expect(prompt).not.toContain("The task the plan is for");
  });

  it("is built the same way when the plan has no background note", () => {
    const prompt = stepPrompt(steps, 0);
    expect(prompt).toContain("Do step 1 of 2: Do the first thing");
    expect(prompt).not.toContain("What the steps need from the conversation");
    expect(prompt).not.toContain("The task the plan is for");
  });
});

describe("a plan's goal in the turn loop", () => {
  it("stores the steps answer's summary as the plan's summary, trimmed", async () => {
    const t = setup({ steps: STEPS, summary: "  Plans always have a goal.  " }, "Plan requested.");
    await runTurn(t.config, t.cb);
    expect(t.state.steps.map((s) => s.text)).toEqual(["Do the first thing"]);
    expect(t.state.summary).toBe("Plans always have a goal.");
    expect(t.state.anchor).toBe("p1");
  });

  it("a refused create_plan call leaves the saved plan, its summary and its anchor as they were", async () => {
    const before = [{ id: "s1", text: "Old step", status: "pending" }];
    const refusal = "Error: create_plan is turned off.";
    const t = setup(null, refusal, { steps: before, summary: "Old goal", anchor: "old-call" });
    const r = await runTurn(t.config, t.cb);
    expect(t.state.steps).toBe(before);
    expect(t.state.summary).toBe("Old goal");
    expect(t.state.anchor).toBe("old-call");
    expect(r.messages.filter((m) => m.role === "tool").map((m) => m.content)).toEqual([refusal]);
  });

  it("a steps answer with no goal is refused, and a plan never answered with one saves nothing", async () => {
    // Each of the steps turn's tries answers without a goal.
    const t = setup({ steps: STEPS, summary: "   " }, "Plan requested.");
    mockStream.mockImplementationOnce(writesSteps({ steps: STEPS, summary: "" }, "w2")).mockImplementationOnce(writesSteps({ steps: STEPS }, "w3"));
    const r = await runTurn(t.config, t.cb);
    expect(t.state).toEqual({ steps: [], summary: null, anchor: null });
    const result = r.messages.find((m) => m.role === "tool" && m.toolCallId === "p1")!.content;
    expect(result).toMatch(/^Error: the plan's steps weren't written \(the last answer was refused: the plan has no goal/);
  });
});
