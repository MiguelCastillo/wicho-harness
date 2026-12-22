import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn, PLAN_RUNNING_REFUSED } from "../agent";
import { handoffFailedContext } from "../handoff";
import { PLAN_STEPS_DEFINITIONS, planStepsInstruction, writesSteps } from "./support/planSteps.ts";

// A plan that is running cannot be changed by the model: a create_plan call
// during a run (one reworded plan once reset every step to pending) changes
// nothing in the plan and keeps no proposal: the call is refused with an error
// that says to explain why and stop. The plan changes only when the user talks
// to the model in the chat. A plan that is not running still takes the call.

const OLD_STEPS = [
  { id: "s1", text: "Make a worktree", status: "done", summary: "Make a worktree" },
  { id: "s2", text: "Change the loop", status: "running", summary: "Change the loop" },
  { id: "s3", text: "Add tests", status: "pending", summary: "Add tests" },
];

const createPlan = (args: object) => ({ id: "p1", name: "create_plan", arguments: JSON.stringify(args) });

function setup({ running, planning, steps = OLD_STEPS }: { running: boolean; planning: boolean; steps?: any[] | null }) {
  mockRunTool.mockResolvedValue({ result: "Plan requested." });
  const calls = {
    setPlanProposal: vi.fn(), setPastPlans: vi.fn(), setPlanAnchor: vi.fn(), setPlanContext: vi.fn(), setPlanSummary: vi.fn(), changePlan: vi.fn(),
  };
  const planRef = { current: steps ? structuredClone(steps) : null };
  const planStepsInstructionSpy = vi.fn(planStepsInstruction);
  const cb: Partial<RunTurnCallbacks> = {
    host: { ...testHost, planStepsInstruction: planStepsInstructionSpy },
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true,
    ...calls,
    todosRef: { current: [] }, planRef, planRunningRef: { current: running },
    planAnchor: "anchor-0", planContext: "old context", planSummary: "old summary",
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning,
    systemPrompt: "sys", toolDefinitions: [], planStepsDefinitions: PLAN_STEPS_DEFINITIONS, toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "hi",
  };
  return { config, cb: cb as RunTurnCallbacks, calls, planRef, planStepsInstruction: planStepsInstructionSpy };
}

// A round that answers in text and calls nothing: the end of the reply.
const stops = async (_req: any, onDelta: (d: { content?: string }) => void) => {
  onDelta({ content: "Stopping here." });
  return { toolCalls: [], usage: undefined };
};

const toolText = (messages: any[]) => messages.filter((m) => m.role === "tool").map((m) => m.content);

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("a running plan is frozen", () => {
  const rewords = [
    {
      name: "reworded steps",
      args: { steps: ["Make a git worktree", "Rewrite the turn loop", "Write the tests"], context: "new context", summary: "new summary" },
    },
    {
      name: "placeholder steps",
      args: { steps: ["DONE (step 1).", "DONE (step 2).", "Add tests"], context: "new context", summary: "new summary" },
    },
    {
      name: "the same steps",
      args: { steps: OLD_STEPS.map((s) => ({ summary: s.summary, text: s.text })) },
    },
  ];

  // A round where the model says something and then calls create_plan.
  const saysThenCalls = (said: string, args: object, id = "p1") => async (_req: any, onDelta: (d: { content?: string }) => void) => {
    onDelta({ content: said });
    return { toolCalls: [{ ...createPlan(args), id }], usage: undefined };
  };

  // Everything the plan card shows.
  const unchanged = (t: ReturnType<typeof setup>) => {
    // The plan is exactly what it was: ids, statuses, texts, summaries.
    expect(t.planRef.current).toEqual(OLD_STEPS);
    // Nothing was archived, re-anchored, rewritten or proposed (context,
    // summary, anchor, proposal).
    for (const [name, fn] of Object.entries(t.calls)) expect(fn, name).not.toHaveBeenCalled();
    // No summary or steps turn was asked for.
    expect(t.planStepsInstruction).not.toHaveBeenCalled();
    for (const [req] of mockStream.mock.calls) expect(req.tools ?? []).not.toEqual(PLAN_STEPS_DEFINITIONS);
  };

  for (const how of rewords) {
    it(`refuses a plan step's create_plan with ${how.name} and changes nothing`, async () => {
      mockStream
        .mockImplementationOnce(saysThenCalls("Step 3 is not needed.", how.args))
        .mockImplementation(stops);
      const t = setup({ running: true, planning: false });
      t.config.planStep = "s2";
      const r = await runTurn(t.config, t.cb);

      // The model is told the plan can't change, and to say why and stop.
      const [answer] = toolText(r.messages);
      expect(answer).toBe(`Error: ${PLAN_RUNNING_REFUSED}`);
      expect(answer).toContain("can't be changed");
      expect(answer).toContain("say why and stop");

      unchanged(t);
      // The tool did not run, and no proposal was kept.
      expect(mockRunTool).not.toHaveBeenCalled();
      expect(t.calls.setPlanProposal).not.toHaveBeenCalled();
      // The step goes on: the model is asked once more and the step ends there.
      expect(mockStream).toHaveBeenCalledTimes(2);
      expect(r.ok).toBe(true);
    });
  }

  it("refuses a main-chat reply's create_plan while a plan runs, and does not end the reply as a saved plan would", async () => {
    mockStream
      .mockImplementationOnce(saysThenCalls("", { steps: ["Something else"] }))
      .mockImplementation(stops);
    const t = setup({ running: true, planning: true });
    const r = await runTurn(t.config, t.cb);
    expect(toolText(r.messages)).toEqual([`Error: ${PLAN_RUNNING_REFUSED}`]);
    unchanged(t);
    expect(t.calls.setPlanProposal).not.toHaveBeenCalled();
    expect(mockStream).toHaveBeenCalledTimes(2);
  });

  it("keeps no proposal however many times it is asked", async () => {
    mockStream
      .mockImplementationOnce(saysThenCalls("First idea.", { steps: ["A"] }, "p1"))
      .mockImplementationOnce(saysThenCalls("Second idea.", { steps: ["B"] }, "p2"))
      .mockImplementation(stops);
    const t = setup({ running: true, planning: false });
    t.config.planStep = "s2";
    const r = await runTurn(t.config, t.cb);
    expect(toolText(r.messages)).toEqual([`Error: ${PLAN_RUNNING_REFUSED}`, `Error: ${PLAN_RUNNING_REFUSED}`]);
    expect(t.calls.setPlanProposal).not.toHaveBeenCalled();
    unchanged(t);
  });

  it("refuses even a call with bad arguments, with the same answer", async () => {
    mockStream
      .mockResolvedValueOnce({ toolCalls: [createPlan({})], usage: undefined })
      .mockImplementation(stops);
    const t = setup({ running: true, planning: false });
    const r = await runTurn(t.config, t.cb);
    expect(toolText(r.messages)).toEqual([`Error: ${PLAN_RUNNING_REFUSED}`]);
    expect(t.calls.setPlanProposal).not.toHaveBeenCalled();
    unchanged(t);
  });
});

describe("a plan that is not running still takes create_plan", () => {
  it("saves a new plan when the chat has none", async () => {
    mockStream
      .mockResolvedValueOnce({ toolCalls: [createPlan({})], usage: undefined })
      .mockImplementationOnce(writesSteps({ steps: ["First", "Second"].map((text) => ({ summary: text, text })), context: "ctx", summary: "sum" }));
    const t = setup({ running: false, planning: true, steps: null });
    const r = await runTurn(t.config, t.cb);
    expect(toolText(r.messages.filter((m) => !m.handoff))).toEqual([expect.stringMatching(/^Plan saved: 2 steps\./)]);
    expect(t.calls.changePlan).toHaveBeenCalledTimes(1);
    const steps = t.calls.changePlan.mock.calls[0][0];
    expect(steps.map((s: any) => [s.text, s.status])).toEqual([["First", "pending"], ["Second", "pending"]]);
    expect(t.calls.setPlanAnchor).toHaveBeenCalledWith("p1");
    // This host has no handoff instruction, so the plan keeps the model's own
    // context with a line saying the handoff summary failed (planHandoff.test.ts).
    expect(t.calls.setPlanContext).toHaveBeenLastCalledWith(handoffFailedContext("the app has no handoff instruction", "ctx"));
    expect(t.calls.setPlanSummary).toHaveBeenCalledWith("sum");
    expect(t.calls.setPlanProposal).not.toHaveBeenCalled();
    // A saved plan ends a main-chat reply: the reply's round and the steps
    // turn (this host has no handoff instruction, so no summary request).
    expect(mockStream).toHaveBeenCalledTimes(2);
  });

  it("turns a change to an underway plan into a proposal for the user to decide", async () => {
    mockStream
      .mockResolvedValueOnce({ toolCalls: [createPlan({})], usage: undefined })
      .mockImplementationOnce(writesSteps({ steps: ["Make a worktree", "Change the loop", "Add tests", "Docs"].map((text) => ({ summary: text, text })), summary: "sum" }))
      .mockImplementation(stops);
    const t = setup({ running: false, planning: true });
    const r = await runTurn(t.config, t.cb);
    expect(toolText(r.messages.filter((m) => !m.handoff))[0]).toMatch(/^Proposed, not made/);
    expect(t.calls.setPlanProposal).toHaveBeenCalledTimes(1);
    const proposed = t.calls.setPlanProposal.mock.calls[0][0];
    // Steps that match by text keep their id and status; the new one is pending.
    expect(proposed.map((s: any) => [s.id, s.status])).toEqual([["s1", "done"], ["s2", "running"], ["s3", "pending"], [expect.any(String), "pending"]]);
    expect(t.calls.setPlanProposal.mock.calls[0][1]).toEqual({ reason: "", stepId: null });
    // The plan itself is not changed until the user decides.
    expect(t.calls.changePlan).not.toHaveBeenCalled();
    expect(t.planRef.current).toEqual(OLD_STEPS);
  });
});
