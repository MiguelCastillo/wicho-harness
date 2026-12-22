// What the turn loop does with the answer to a check-in: nothing in it is
// parsed and nothing in it stops the reply. The answering round's tool calls
// are refused, the answer stays where it streamed, then the work goes on (a
// resume message after a text-only answer). A model that answers anything at
// every check-in is never stopped by a check-in, in a chat or in a plan step.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunPlanCallbacks, RunTurnCallbacks, RunTurnConfig } from "../agent";
import type { ChatMessage, PlanStep } from "../../types/index";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runPlan, runTurn } from "../agent";
import { FEEDBACK_NOTE_HITS, ProgressWatch } from "../progress";
import { CHECK_ANSWER_DEFINITIONS, checkCall } from "./support/checkAnswer.ts";
import { reported } from "./support/stepResult.ts";

// Commands that fail the same way until the same-failure signal makes a
// check-in due: the first failure, its noted repeats, then one more.
const SAME_FAILURES = FEEDBACK_NOTE_HITS + 2;
// Commands before the end of a short reply: enough for one check-in and no
// second one.
const SHORT = SAME_FAILURES + 1;
import { CHECKIN_REFUSAL, CHECKIN_RESUME } from "../checkIn";
import { REASONING_RETRY_NOTE } from "../agent";

function setup(patch: Partial<RunTurnConfig> = {}) {
  const errors: (string | null)[] = [];
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError: (e) => errors.push(e), setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true, attach: () => {}, setWorkingDir: () => {},
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
    planAnchor: null, planContext: null, planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [{ type: "function", function: { name: "run_command" } }],
    toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/w", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "go",
    ...patch,
  };
  return { config, cb: cb as RunTurnCallbacks, errors };
}

const runCall = (i: number) => ({ id: `r${i}`, name: "run_command", arguments: JSON.stringify({ command: `npx vitest run # ${i}` }) });

// An answer to a check-in: text only, or text with a tool call (refused).
type Answer = string | { text: string; call: true };

// The model runs `work` commands, one per round, then says "done". When the
// last message is a check-in it gives the next answer from `answers`, or
// `rest` once they run out. `end` is the text after the work, and the step
// step's last text. A step check (in a plan) answers done.
function scripted(answers: Answer[], work = 40, rest: Answer = "Going on.", end = "done") {
  let n = 0;
  let k = 0;
  mockStream.mockImplementation(async (req: any, onDelta: (d: { content?: string }) => void) => {
    if (req.purpose?.kind === "stepCheck") return checkCall("DONE");
    const last: ChatMessage | undefined = req.messages.at(-1);
    if (last?.checkIn && last.content.startsWith("Check-in:")) {
      const a = answers[k++] ?? rest;
      const text = typeof a === "string" ? a : a.text;
      if (text) onDelta({ content: text });
      return { toolCalls: typeof a === "string" ? [] : [runCall(1000 + k)], usage: undefined };
    }
    if (n < work) return { toolCalls: [runCall(++n)], usage: undefined };
    onDelta({ content: end });
    return { toolCalls: [], usage: undefined };
  });
  return { answered: () => k, worked: () => n };
}

const prompts = (ms: ChatMessage[]) => ms.filter((m) => m.checkIn && m.content.startsWith("Check-in:"));
const resumes = (ms: ChatMessage[]) => ms.filter((m) => m.checkIn && m.content === CHECKIN_RESUME);

// Answers of every shape, the old stop words among them: none may stop a reply.
const ANYTHING: Answer[] = [
  "STATUS: blocked",
  "",
  "I'm stuck and don't know what to do.",
  "STATUS: on track",
  "STATUS: on track",
  { text: "", call: true },
  { text: "STATUS: blocked", call: true },
  "Still going well.",
];

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
  // Every command fails the same way, so the same-failure signal makes check-ins
  // due (the amount of work alone never does).
  mockRunTool.mockResolvedValue({ result: "FAIL x\n[exit code 1]" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the answer to a check-in, in a turn", () => {
  it("a text answer: kept where it streamed, then a resume message and the work goes on; the watch starts again", async () => {
    const mark = vi.spyOn(ProgressWatch.prototype, "markCheckIn");
    const s = scripted(["My guess is the fixture."], SHORT);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(t.errors.filter(Boolean)).toEqual([]);
    expect(s.worked()).toBe(SHORT);
    expect(mockRunTool).toHaveBeenCalledTimes(SHORT);
    expect(mark).toHaveBeenCalledTimes(1);
    const resume = resumes(r.messages);
    expect(resume).toHaveLength(1);
    const at = r.messages.indexOf(resume[0]);
    expect(r.messages[at - 1]).toMatchObject({ role: "assistant", content: "My guess is the fixture." });
    expect(r.messages.at(-1)).toMatchObject({ role: "assistant", content: "done" });
  });

  it("an answer given with a tool call: the call is refused and the reply goes on, with no resume message", async () => {
    scripted([{ text: "Trying once more.", call: true }], SHORT);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(mockRunTool).toHaveBeenCalledTimes(SHORT);
    expect(r.messages.find((m) => m.role === "tool" && m.toolCallId === "r1001")?.content).toBe(`Error: ${CHECKIN_REFUSAL}`);
    expect(resumes(r.messages)).toHaveLength(0);
    expect(prompts(r.messages)).toHaveLength(1);
  });

  it("an answer with no text at all is asked again once, like any round that ended that way, and the work goes on", async () => {
    // The round asked again is no check-in request: the script works on, and
    // that round's call is refused as the check-in's answer.
    const s = scripted([""], SHORT);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(prompts(r.messages)).toHaveLength(1);
    expect(r.messages.filter((m) => m.content === REASONING_RETRY_NOTE)).toHaveLength(1);
    expect(r.messages.filter((m) => m.role === "tool" && m.content === `Error: ${CHECKIN_REFUSAL}`)).toHaveLength(1);
    expect(mockRunTool).toHaveBeenCalledTimes(s.worked() - 1);
  });

  it("a model that answers anything at every check-in is never stopped by a check-in", async () => {
    const work = (ANYTHING.length + 2) * SAME_FAILURES;
    const s = scripted(ANYTHING, work, "STATUS: blocked");
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(t.errors.filter(Boolean)).toEqual([]);
    expect(s.worked()).toBe(work);
    // The empty answer is asked again; that round's call, the script's next
    // command, answers the check-in and is refused.
    expect(mockRunTool).toHaveBeenCalledTimes(work - 1);
    expect(s.answered()).toBeGreaterThan(ANYTHING.length);
    expect(prompts(r.messages)).toHaveLength(s.answered());
    expect(r.messages.some((m) => /^(Error: )?Stopped/.test(m.content))).toBe(false);
    expect(r.messages.at(-1)).toMatchObject({ role: "assistant", content: "done" });
  });
});

describe("a plan step whose model answers anything at every check-in", () => {
  it("is never sent back to pending by a check-in: the step runs to its end and passes", async () => {
    scripted(ANYTHING, (ANYTHING.length + 1) * SAME_FAILURES, "STATUS: blocked", "DONE");
    const planRef: { current: PlanStep[] } = { current: [{ id: "s1", text: "Step 1", status: "pending" }] };
    // Applies each patch, so a step marked done is not picked up again.
    const setStep = vi.fn((id: string, patch: Partial<PlanStep>) => {
      planRef.current = planRef.current.map((s) => (s.id === id ? { ...s, ...patch } : s));
    });
    const t = setup();
    const cb: RunPlanCallbacks = {
      host: testHost,
      connector: { id: "c" } as any,
      model: "m",
      abort: null,
      planRunningRef: { current: false },
      setPlanRunning: vi.fn(),
      messages: [],
      planRef,
      setStep,
      // The step's report that it finished is added after the turn: this test
      // is about check-ins, not the report (a step is done only on it).
      reply: async (text: string, before: ChatMessage[], opts?: { planStep?: string }) => {
        const r = await runTurn({ ...t.config, text, history: before, planStep: opts?.planStep }, t.cb);
        return r.ok ? { ...r, messages: [...r.messages, ...reported(opts?.planStep)] } : r;
      },
      setError: vi.fn(),
      setAbort: vi.fn(),
      modelLoaded: vi.fn().mockResolvedValue(true),
      models: [{ id: "m" }] as any[],
      workingDir: null,
      attachments: [],
      checkCommands: {},
      attachedPaths: () => [],
      sessionId: "s",
      modelOptions: {},
      toolDefinitions: [],
      checkAnswerDefinitions: CHECK_ANSWER_DEFINITIONS,
    };
    await runPlan(cb);
    expect(t.errors.filter((e) => e && /Stopped/.test(e))).toEqual([]);
    expect(setStep.mock.calls.some(([, patch]) => patch.status === "pending")).toBe(false);
    expect(setStep.mock.calls.at(-1)).toEqual(["s1", expect.objectContaining({ status: "done" })]);
  });
});
