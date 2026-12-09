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

// The model calls create_plan. The tool server is a mock that accepts the call
// or refuses it the way the tool refuses a plan with no goal ("Error: ...").
// What the turn loop does with the call's summary is what is checked here.

const STEPS = [{ summary: "First", text: "Do the first thing" }];
const planCall = (args: object) => ({ id: "p1", name: "create_plan", arguments: JSON.stringify(args) });

function setup(args: object, toolResult: string, saved: { steps: any[]; summary: string | null; anchor: string | null } | null = null) {
  mockStream
    .mockResolvedValueOnce({ toolCalls: [planCall(args)], usage: undefined })
    .mockResolvedValue({ toolCalls: [], usage: undefined });
  mockRunTool.mockResolvedValue({ result: toolResult });
  const state = saved ?? { steps: [], summary: null, anchor: null };
  const planRef = { current: saved ? saved.steps : (null as any[] | null) };
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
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
    connectorId: "c", model: "m", toolsOn: true, modelOptions: {}, planning: true,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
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
  it("stores the call's summary as the plan's summary, trimmed", async () => {
    const t = setup({ steps: STEPS, summary: "  Plans always have a goal.  " }, "Plan saved.");
    await runTurn(t.config, t.cb);
    expect(t.state.steps.map((s) => s.text)).toEqual(["Do the first thing"]);
    expect(t.state.summary).toBe("Plans always have a goal.");
    expect(t.state.anchor).toBe("p1");
  });

  it("a refused call (no goal) leaves the saved plan, its summary and its anchor as they were", async () => {
    const before = [{ id: "s1", text: "Old step", status: "pending" }];
    const refusal = "Error: this plan has no goal. Write one plain sentence saying what will be different for the user once the plan is done, then call create_plan again.";
    const t = setup({ steps: STEPS }, refusal, { steps: before, summary: "Old goal", anchor: "old-call" });
    const r = await runTurn(t.config, t.cb);
    expect(t.state.steps).toBe(before);
    expect(t.state.summary).toBe("Old goal");
    expect(t.state.anchor).toBe("old-call");
    expect(r.messages.filter((m) => m.role === "tool").map((m) => m.content)).toEqual([refusal]);
  });

  it("a refused call on a chat with no plan saves nothing", async () => {
    const t = setup({ steps: STEPS, summary: "   " }, "Error: this plan has no goal.");
    await runTurn(t.config, t.cb);
    expect(t.state).toEqual({ steps: [], summary: null, anchor: null });
  });
});
