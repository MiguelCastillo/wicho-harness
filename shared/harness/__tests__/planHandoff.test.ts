import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { Host } from "../host";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";
import type { ChatMessage } from "../../types/index.ts";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import {
  runPlan, runTurn, MAX_PLAN_STEPS_ROUNDS, PLAN_PROPOSED_RESULT, PLAN_RUNNING_REFUSED, PLAN_STEPS_ELSEWHERE, PLAN_STEPS_MISSING, planStepsRefusal,
} from "../agent";
import { compactReplyLimit, summaryOf } from "../compact";
import { HANDOFF_REFUSAL, handoffContext, handoffFailedContext, handoffPart, PLAN_WRITER_NOTES_HEADING } from "../handoff";
import { PLAN_STEPS_TOOL } from "../plan";
import { PLAN_STEPS_DEFINITIONS, STEPS_INSTRUCTION, writesSteps } from "./support/planSteps.ts";

// Making a plan is one create_plan call with no steps. Once the round's calls
// all have results, the app asks for the handoff summary (handoff.ts), then
// for the steps (the steps instruction, offering only write_plan_steps) with
// the chat and the summary in view, and only then saves the plan, so the card
// and Run never appear before both exist. The stored context is the summary,
// then the steps answer's `context` as the plan writer's notes; with no
// summary, a line saying why, then the notes. With no valid steps nothing is
// saved and create_plan's result says so. A plan that is underway gets a
// proposal through the same two turns. A plan step never gets either turn.
// The history start never moves: no message is a compaction. Afterwards only
// the turns' own requests send their messages; a step gets the summary once,
// through the stored context.

const INSTRUCTION = "Write a handoff summary.";
const SUMMARY = "**Goal:** build exactly what I asked.";
const REQUESTED = "Plan requested.";

// A step as the answer tool takes it.
const step = (text: string) => ({ summary: text, text });
const createPlan = (id = "p1") => ({ id, name: "create_plan", arguments: "{}" });
const ANSWER = { steps: [step("First"), step("Second")], context: "ctx", summary: "sum" };

const UNDERWAY = [
  { id: "s1", text: "Make a worktree", status: "done", summary: "Make a worktree" },
  { id: "s2", text: "Change the loop", status: "pending", summary: "Change the loop" },
];

function setup({ host, planning = true, steps = null, running = false }: { host?: Partial<Host>; planning?: boolean; steps?: any[] | null; running?: boolean } = {}) {
  mockRunTool.mockResolvedValue({ result: REQUESTED });
  const calls = {
    setPlanProposal: vi.fn(), setPastPlans: vi.fn(), setPlanAnchor: vi.fn(), setPlanContext: vi.fn(), setPlanSummary: vi.fn(), changePlan: vi.fn(),
  };
  const instruction = vi.fn(async () => INSTRUCTION);
  const stepsInstruction = vi.fn(async () => STEPS_INSTRUCTION);
  const fullHost = { ...testHost, handoffInstruction: instruction, planStepsInstruction: stepsInstruction, ...host } as Host;
  const cb: Partial<RunTurnCallbacks> = {
    host: fullHost,
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true,
    ...calls,
    todosRef: { current: [] }, planRef: { current: steps ? structuredClone(steps) : null }, planRunningRef: { current: running },
    planAnchor: null, planContext: null, planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning,
    systemPrompt: "sys", toolDefinitions: [{ name: "read_file" }], planStepsDefinitions: PLAN_STEPS_DEFINITIONS, toolContextUpdate: "", seenUpdate: "",
    history: [{ role: "user", content: "earlier" }, { role: "assistant", content: "agreed" }], forgotten: [],
    workingDir: "/work", attached: [], chatId: "a", contextSize: 100_000,
    controller: new AbortController(), started: 0, text: "make a plan",
  };
  return { config, cb: cb as RunTurnCallbacks, calls, instruction, stepsInstruction };
}

// A round that calls create_plan.
const plans = (id = "p1") => async () => ({ toolCalls: [createPlan(id)], usage: undefined });
// A round that answers in text and calls nothing.
const says = (text: string) => async (_req: any, onDelta: (d: { content?: string }) => void) => {
  onDelta({ content: text });
  return { toolCalls: [], usage: undefined };
};

const handoffMessages = (ms: ChatMessage[]) => ms.filter((m) => m.handoff);
// create_plan's result as it stays in the chat.
const planResult = (ms: ChatMessage[], id = "p1") => ms.find((m) => m.role === "tool" && m.toolCallId === id && !m.handoff)?.content;
const requests = () => mockStream.mock.calls.map((c) => c[0]);

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("handoffContext and handoffFailedContext", () => {
  it("puts the summary first, then the plan writer's notes under their heading", () => {
    expect(handoffContext(" S \n", " notes ")).toBe(`S\n\n${PLAN_WRITER_NOTES_HEADING}\n\nnotes`);
    expect(handoffContext("S", null)).toBe("S");
    expect(handoffContext("S", "  ")).toBe("S");
  });

  it("says plainly that the summary failed and why, and keeps the notes", () => {
    expect(handoffFailedContext("why", "notes")).toBe("The handoff summary failed (why), so this is only the plan writer's own context.\n\nnotes");
    expect(handoffFailedContext("why", null)).toBe("The handoff summary failed (why), and the plan writer gave no context.");
  });
});

describe("a create_plan call writes the summary, then the steps, then saves", () => {
  it("asks in that order and saves only after both", async () => {
    const order: string[] = [];
    mockStream
      .mockImplementationOnce(async () => { order.push("reply"); return plans()(); })
      .mockImplementationOnce(async (req: any, d: any) => { order.push("summary"); return says(SUMMARY)(req, d); })
      .mockImplementationOnce(async () => { order.push("steps"); return writesSteps(ANSWER)(); });
    const t = setup();
    t.calls.changePlan.mockImplementation(() => order.push("save"));
    t.calls.setPlanContext.mockImplementation(() => order.push("context"));
    const r = await runTurn(t.config, t.cb);

    expect(r.ok).toBe(true);
    expect(order).toEqual(["reply", "summary", "steps", "save", "context"]);
    expect(t.calls.changePlan.mock.calls[0][0].map((s: any) => [s.text, s.status])).toEqual([["First", "pending"], ["Second", "pending"]]);
    expect(t.calls.setPlanAnchor).toHaveBeenCalledWith("p1");
    expect(t.calls.setPlanSummary).toHaveBeenCalledWith("sum");
    expect(t.calls.setPlanContext).toHaveBeenLastCalledWith(handoffContext(SUMMARY, "ctx"));
    // create_plan's result says the plan was saved, and the reply ends there.
    expect(planResult(r.messages)).toMatch(/^Plan saved: 2 steps\./);
    expect(mockStream).toHaveBeenCalledTimes(3);
  });

  it("draws no card while either turn runs: nothing the card reads is set until the steps are in", async () => {
    const t = setup();
    const cardCalls = () =>
      [t.calls.changePlan, t.calls.setPlanAnchor, t.calls.setPlanContext, t.calls.setPlanSummary, t.calls.setPlanProposal].map((f) => f.mock.calls.length);
    const seen: number[][] = [];
    mockStream
      .mockImplementationOnce(plans())
      .mockImplementationOnce(async (req: any, d: any) => { seen.push(cardCalls()); return says(SUMMARY)(req, d); })
      .mockImplementationOnce(async () => { seen.push(cardCalls()); return writesSteps(ANSWER)(); });
    await runTurn(t.config, t.cb);
    expect(seen).toEqual([[0, 0, 0, 0, 0], [0, 0, 0, 0, 0]]);
    expect(cardCalls()).toEqual([1, 1, 1, 1, 0]);
  });

  it("the summary request is the reply's own plus its instruction; create_plan's result is the requested one", async () => {
    mockStream.mockImplementationOnce(plans()).mockImplementationOnce(says(SUMMARY)).mockImplementationOnce(writesSteps(ANSWER));
    const t = setup();
    await runTurn(t.config, t.cb);
    const [first, second] = requests();
    expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);
    expect(second.messages.at(-1)).toMatchObject({ role: "user", content: INSTRUCTION, handoff: true });
    expect(second.messages.at(-2)).toMatchObject({ role: "tool", toolCallId: "p1", content: REQUESTED });
    expect(second.tools).toEqual(first.tools);
    expect(second.purpose).toEqual(first.purpose);
    expect(second.maxOutput).toBe(compactReplyLimit(100_000));
  });

  it("the steps request has the chat, the summary and its instruction, and offers only the answer tool", async () => {
    mockStream.mockImplementationOnce(plans()).mockImplementationOnce(says(SUMMARY)).mockImplementationOnce(writesSteps(ANSWER));
    const t = setup();
    await runTurn(t.config, t.cb);
    const [, second, third] = requests();
    expect(third.messages.slice(0, second.messages.length)).toEqual(second.messages);
    expect(third.messages.at(-2)).toMatchObject({ role: "assistant", content: SUMMARY, handoff: true });
    expect(third.messages.at(-1)).toMatchObject({ role: "user", content: STEPS_INSTRUCTION, handoff: true });
    expect(third.tools).toEqual(PLAN_STEPS_DEFINITIONS);
    expect(third.purpose).toEqual(second.purpose);
    expect(third.maxOutput).toBe(compactReplyLimit(100_000));
    // The reply's own request and the summary's never offer it.
    expect(requests()[0].tools).not.toContainEqual(PLAN_STEPS_DEFINITIONS[0]);
    expect(second.tools).not.toContainEqual(PLAN_STEPS_DEFINITIONS[0]);
  });

  it("keeps both turns' messages, marked, and never moves the history start", async () => {
    mockStream.mockImplementationOnce(plans()).mockImplementationOnce(says(SUMMARY)).mockImplementationOnce(writesSteps(ANSWER));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(handoffMessages(r.messages).map((m) => [m.role, m.content])).toEqual([
      ["user", INSTRUCTION],
      ["assistant", SUMMARY],
      ["user", STEPS_INSTRUCTION],
      ["assistant", ""],
      ["tool", "Steps received."],
    ]);
    // Which turn each belongs to, so the live line can say which is written.
    expect(handoffMessages(r.messages).map(handoffPart)).toEqual(["summary", "summary", "steps", "steps", "steps"]);
    expect(r.messages.filter((m) => m.handoffSteps).every((m) => m.handoff)).toBe(true);
    expect(r.messages.some((m) => m.compaction)).toBe(false);
    expect(summaryOf(r.messages)).toBeNull();
  });

  it("the reply's time goes on its own last round, not on either turn", async () => {
    mockStream.mockImplementationOnce(plans()).mockImplementationOnce(says(SUMMARY)).mockImplementationOnce(writesSteps(ANSWER));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const planRound = r.messages.find((m) => m.toolCalls?.some((c) => c.name === "create_plan"))!;
    expect(planRound.took).toBeDefined();
    expect(handoffMessages(r.messages).some((m) => m.took)).toBe(false);
  });

  it("refuses a tool call during the summary and asks again", async () => {
    mockStream
      .mockImplementationOnce(plans())
      .mockResolvedValueOnce({ toolCalls: [{ id: "x", name: "read_file", arguments: "{}" }], usage: undefined })
      .mockImplementationOnce(says(SUMMARY))
      .mockImplementationOnce(writesSteps(ANSWER));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(4);
    expect(mockRunTool).toHaveBeenCalledTimes(1);
    expect(handoffMessages(r.messages).find((m) => m.toolCallId === "x")).toMatchObject({ content: `Error: ${HANDOFF_REFUSAL}` });
    expect(t.calls.setPlanContext).toHaveBeenLastCalledWith(handoffContext(SUMMARY, "ctx"));
  });
});

describe("the steps turn asks again within its limit", () => {
  it("refuses another tool and takes the answer that follows", async () => {
    mockStream
      .mockImplementationOnce(plans())
      .mockImplementationOnce(says(SUMMARY))
      .mockResolvedValueOnce({ toolCalls: [{ id: "x", name: "read_file", arguments: "{}" }], usage: undefined })
      .mockImplementationOnce(writesSteps(ANSWER));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(mockRunTool).toHaveBeenCalledTimes(1);
    expect(handoffMessages(r.messages).find((m) => m.toolCallId === "x")).toMatchObject({ content: planStepsRefusal("read_file") });
    expect(t.calls.changePlan).toHaveBeenCalledTimes(1);
  });

  it("reminds a reply with no call, and refuses the answer beside another call", async () => {
    mockStream
      .mockImplementationOnce(plans())
      .mockImplementationOnce(says(SUMMARY))
      .mockImplementationOnce(says("Here are the steps: ..."))
      .mockImplementationOnce(writesSteps(ANSWER))
      .mockResolvedValue({ toolCalls: [], usage: undefined });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(handoffMessages(r.messages).some((m) => m.role === "user" && m.content === PLAN_STEPS_MISSING)).toBe(true);
    expect(t.calls.changePlan).toHaveBeenCalledTimes(1);

    mockStream.mockReset();
    mockRunTool.mockReset();
    mockStream
      .mockImplementationOnce(plans())
      .mockImplementationOnce(says(SUMMARY))
      .mockResolvedValueOnce({
        toolCalls: [{ id: "w1", name: PLAN_STEPS_TOOL, arguments: JSON.stringify(ANSWER) }, { id: "x", name: "read_file", arguments: "{}" }],
        usage: undefined,
      })
      .mockImplementationOnce(writesSteps(ANSWER, "w2"));
    const u = setup();
    const s = await runTurn(u.config, u.cb);
    expect(handoffMessages(s.messages).find((m) => m.toolCallId === "w1")?.content).toMatch(/^Error: write_plan_steps counts only on its own/);
    expect(u.calls.changePlan).toHaveBeenCalledTimes(1);
  });
});

describe("a summary that fails: the steps are still written, and the context says why", () => {
  const failures: { name: string; why: RegExp; host?: Partial<Host>; handoff?: (...args: any[]) => any }[] = [
    { name: "no instruction on the host", why: /the app has no handoff instruction/, host: { handoffInstruction: undefined } },
    {
      name: "an instruction that can't be read",
      why: /its instruction couldn't be read: .*plan-handoff-instructions\.md is missing/,
      host: { handoffInstruction: async () => { throw new Error("plan-handoff-instructions.md is missing"); } },
    },
    { name: "a failed request", why: /the request failed: boom/, handoff: () => Promise.reject(new Error("boom")) },
    { name: "a reply cut at its limit", why: /cut off at its length limit/, handoff: async () => ({ toolCalls: [], usage: undefined, cutAtLimit: true }) },
    { name: "no text", why: /the model wrote no summary/, handoff: says("   ") },
  ];

  for (const f of failures) {
    it(f.name, async () => {
      mockStream.mockImplementationOnce(plans());
      if (f.handoff) mockStream.mockImplementationOnce(f.handoff);
      mockStream.mockImplementationOnce(writesSteps(ANSWER));
      const t = setup({ host: f.host });
      const r = await runTurn(t.config, t.cb);

      const stored: string = t.calls.setPlanContext.mock.lastCall![0];
      expect(stored).toMatch(/^The handoff summary failed \(/);
      expect(stored).toMatch(f.why);
      expect(stored.endsWith("\n\nctx")).toBe(true);
      expect(t.calls.changePlan).toHaveBeenCalledTimes(1);
      expect(planResult(r.messages)).toMatch(/^Plan saved/);
      // The summary's messages are taken back out; the steps turn's stay.
      expect(handoffMessages(r.messages).some((m) => m.content === INSTRUCTION)).toBe(false);
      expect(handoffMessages(r.messages)[0]).toMatchObject({ role: "user", content: STEPS_INSTRUCTION });
      // The steps request starts right after the reply's own messages.
      const last = requests().at(-1);
      expect(last.tools).toEqual(PLAN_STEPS_DEFINITIONS);
      expect(last.messages.at(-1)).toMatchObject({ content: STEPS_INSTRUCTION });
      expect(last.messages.at(-2)).toMatchObject({ role: "tool", toolCallId: "p1", content: REQUESTED });
    });
  }

  it("says so when the steps answer gave no context either", async () => {
    mockStream.mockImplementationOnce(plans()).mockImplementationOnce(writesSteps({ steps: [step("Only")], summary: "sum" }));
    const t = setup({ host: { handoffInstruction: undefined } });
    await runTurn(t.config, t.cb);
    expect(t.calls.setPlanContext).toHaveBeenLastCalledWith(handoffFailedContext("the app has no handoff instruction", null));
  });
});

describe("no valid steps: nothing is saved and create_plan's result says so", () => {
  const failures: { name: string; why: RegExp; host?: Partial<Host>; config?: Partial<RunTurnConfig>; steps?: ((...args: any[]) => any)[] }[] = [
    { name: "no answer tool offered", why: /the app offered no write_plan_steps tool/, config: { planStepsDefinitions: undefined } },
    { name: "no steps instruction on the host", why: /the app has no steps instruction/, host: { planStepsInstruction: undefined } },
    {
      name: "a steps instruction that can't be read",
      why: /its instruction couldn't be read: gone/,
      host: { planStepsInstruction: async () => { throw new Error("gone"); } },
    },
    { name: "a failed request", why: /the request failed: boom/, steps: [() => Promise.reject(new Error("boom"))] },
    { name: "a reply cut at its limit", why: /cut off at its length limit/, steps: [async () => ({ toolCalls: [], usage: undefined, cutAtLimit: true })] },
    {
      name: "every try refused",
      why: new RegExp(`the last answer was refused: .*after ${MAX_PLAN_STEPS_ROUNDS} tries`),
      steps: Array.from({ length: MAX_PLAN_STEPS_ROUNDS }, (_, i) => writesSteps({ summary: "sum", steps: [] }, `w${i}`)),
    },
    {
      name: "every try without the call",
      why: new RegExp(`the model answered without the tool call, after ${MAX_PLAN_STEPS_ROUNDS} tries`),
      steps: Array.from({ length: MAX_PLAN_STEPS_ROUNDS }, () => says("no call")),
    },
  ];

  for (const f of failures) {
    it(f.name, async () => {
      mockStream.mockImplementationOnce(plans()).mockImplementationOnce(says(SUMMARY));
      for (const s of f.steps ?? []) mockStream.mockImplementationOnce(s);
      mockStream.mockImplementation(says("The plan failed; sorry."));
      const t = setup({ host: f.host });
      Object.assign(t.config, f.config);
      const r = await runTurn(t.config, t.cb);

      const result = planResult(r.messages)!;
      expect(result).toMatch(/^Error: the plan's steps weren't written \(/);
      expect(result).toMatch(f.why);
      expect(result).toMatch(/no plan was saved/);
      for (const fn of Object.values(t.calls)) expect(fn).not.toHaveBeenCalled();
      // Both turns' messages are taken back out.
      expect(handoffMessages(r.messages)).toEqual([]);
      // The reply goes on: the model sees the error and answers.
      expect(r.messages.at(-1)).toMatchObject({ role: "assistant", content: "The plan failed; sorry." });
      expect(r.ok).toBe(true);
    });
  }
});

describe("a plan that is underway gets a proposal through the same two turns", () => {
  it("proposes the steps, saves nothing, and ends the reply", async () => {
    mockStream
      .mockImplementationOnce(async (_req: any, d: any) => { d({ content: "Adding docs." }); return { toolCalls: [createPlan()], usage: undefined }; })
      .mockImplementationOnce(says(SUMMARY))
      .mockImplementationOnce(writesSteps({ steps: ["Make a worktree", "Change the loop", "Docs"].map(step), context: "new", summary: "sum" }));
    const t = setup({ steps: UNDERWAY });
    const r = await runTurn(t.config, t.cb);
    expect(t.instruction).toHaveBeenCalledTimes(1);
    expect(t.stepsInstruction).toHaveBeenCalledTimes(1);
    expect(t.calls.setPlanProposal).toHaveBeenCalledTimes(1);
    const [proposed, meta] = t.calls.setPlanProposal.mock.calls[0];
    expect(proposed.map((s: any) => [s.id, s.status])).toEqual([["s1", "done"], ["s2", "pending"], [expect.any(String), "pending"]]);
    expect(meta).toEqual({ reason: "Adding docs.", stepId: null });
    for (const fn of [t.calls.changePlan, t.calls.setPlanContext, t.calls.setPlanSummary, t.calls.setPlanAnchor]) expect(fn).not.toHaveBeenCalled();
    expect(planResult(r.messages)).toBe(PLAN_PROPOSED_RESULT);
    expect(mockStream).toHaveBeenCalledTimes(3);
    expect(r.ok).toBe(true);
  });
});

describe("a plan step and a running plan get neither turn", () => {
  it("a running plan refuses create_plan before any turn", async () => {
    mockStream.mockImplementationOnce(plans()).mockImplementation(says("ok"));
    const t = setup({ running: true, steps: UNDERWAY });
    const r = await runTurn(t.config, t.cb);
    expect(planResult(r.messages)).toBe(`Error: ${PLAN_RUNNING_REFUSED}`);
    expect(t.instruction).not.toHaveBeenCalled();
    expect(t.stepsInstruction).not.toHaveBeenCalled();
    for (const fn of Object.values(t.calls)) expect(fn).not.toHaveBeenCalled();
  });

  it("a plan step's create_plan is refused even when no plan is running", async () => {
    mockStream.mockImplementationOnce(plans()).mockImplementation(says("Done."));
    const t = setup({ planning: false });
    t.config.planStep = "s9";
    const r = await runTurn(t.config, t.cb);
    expect(planResult(r.messages)).toBe(`Error: ${PLAN_RUNNING_REFUSED}`);
    expect(mockRunTool).not.toHaveBeenCalled();
    expect(t.instruction).not.toHaveBeenCalled();
    expect(t.stepsInstruction).not.toHaveBeenCalled();
    expect(handoffMessages(r.messages)).toEqual([]);
  });

  it("write_plan_steps outside the steps turn changes nothing", async () => {
    mockStream.mockImplementationOnce(writesSteps(ANSWER, "w9")).mockImplementation(says("ok"));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(planResult(r.messages, "w9")).toBe(`Error: ${PLAN_STEPS_ELSEWHERE}`);
    expect(mockRunTool).not.toHaveBeenCalled();
    for (const fn of Object.values(t.calls)) expect(fn).not.toHaveBeenCalled();
  });
});

// The chat after a plan is made: the plan reply, its create_plan result, then
// both turns' messages, all marked.
const AFTER_PLAN: ChatMessage[] = [
  { role: "user", content: "make a plan" },
  { role: "assistant", content: "Here is the plan.", toolCalls: [createPlan()] },
  { role: "tool", content: "Plan saved: 2 steps.", toolCallId: "p1" },
  { role: "user", content: INSTRUCTION, handoff: true },
  { role: "assistant", content: SUMMARY, handoff: true },
  { role: "user", content: STEPS_INSTRUCTION, handoff: true },
  { role: "assistant", content: "", toolCalls: [{ id: "w1", name: PLAN_STEPS_TOOL, arguments: JSON.stringify(ANSWER) }], handoff: true },
  { role: "tool", content: "Steps received.", toolCallId: "w1", handoff: true },
];

describe("where the turns' messages go afterwards", () => {
  for (const kind of ["the chat's next reply", "a side question", "a compaction"] as const) {
    it(`${kind} leaves them out of its request; the conversation they summarize stays`, async () => {
      mockStream.mockImplementation(says("ok"));
      const t = setup();
      t.config.history = AFTER_PLAN;
      t.config.text = "next question";
      if (kind === "a side question") t.config.aside = true;
      if (kind === "a compaction") t.config.compact = true;
      const r = await runTurn(t.config, t.cb);

      const sent: ChatMessage[] = mockStream.mock.calls[0][0].messages;
      expect(sent.some((m) => m.handoff)).toBe(false);
      expect(sent.some((m) => m.content === INSTRUCTION || m.content === SUMMARY || m.content === STEPS_INSTRUCTION)).toBe(false);
      expect(sent.map((m) => m.content)).toEqual(expect.arrayContaining(["make a plan", "Here is the plan.", "Plan saved: 2 steps."]));
      expect(r.messages.slice(0, AFTER_PLAN.length)).toEqual(AFTER_PLAN);
      // Nor is the answer tool offered.
      expect(mockStream.mock.calls[0][0].tools ?? []).not.toContainEqual(PLAN_STEPS_DEFINITIONS[0]);
    });
  }

  it("a plan step gets the summary once, through the stored context, never the turns' messages", async () => {
    const stored = handoffContext(SUMMARY, "ctx");
    const reply = vi.fn().mockResolvedValue({ ok: false, messages: AFTER_PLAN });
    await runPlan({
      host: testHost, connector: { id: "c" } as any, model: "m", abort: null,
      planRunningRef: { current: false }, setPlanRunning: vi.fn(), messages: AFTER_PLAN,
      planRef: { current: [{ id: "s1", text: "First", status: "pending" }] }, setStep: vi.fn(), reply,
      context: stored, setError: vi.fn(), setAbort: vi.fn(), modelLoaded: vi.fn().mockResolvedValue(true),
      models: [{ id: "m" }] as any[], workingDir: null, attachments: [], checkCommands: {}, attachedPaths: () => [],
      sessionId: "s", modelOptions: {}, toolDefinitions: [],
    });
    const [text, before, opts] = reply.mock.calls[0];
    expect(text).toContain(stored);
    expect(text.split(SUMMARY)).toHaveLength(2);
    expect(text).not.toContain(INSTRUCTION);
    expect(text).not.toContain(STEPS_INSTRUCTION);
    expect(opts).toMatchObject({ planStep: "s1", from: AFTER_PLAN.length });
    expect(before.slice(opts.from).some((m: ChatMessage) => m.handoff)).toBe(false);
  });

  it("a plan step's own request never sends a turn's message, even one in its history", async () => {
    mockStream.mockImplementation(says("Done."));
    const t = setup({ planning: false });
    t.config.planStep = "s1";
    t.config.history = AFTER_PLAN;
    t.config.text = "Do step 1";
    await runTurn(t.config, t.cb);
    const sent: ChatMessage[] = mockStream.mock.calls[0][0].messages;
    expect(sent.some((m) => m.handoff || m.content === SUMMARY || m.content === STEPS_INSTRUCTION)).toBe(false);
  });
});
