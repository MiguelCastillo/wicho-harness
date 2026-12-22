// The check-in inside the turn loop: once the progress watch says one is due,
// the check-in goes into the chat as a user message (kept, marked), the next
// request still has the tools, and the calls of the round that answers it are
// refused with a reason. A stopped reply is not asked.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";
import type { ChatMessage } from "../../types/index";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn, CHECK_INS } from "../agent";
import { FEEDBACK_NOTE_HITS } from "../progress";
import { CHECKIN_REFUSAL } from "../checkIn";
import { heavyCount } from "../toolResults";

// Commands that fail the same way until the same-failure signal makes a
// check-in due: the first failure, its noted repeats, then one more.
const SAME_FAILURES = FEEDBACK_NOTE_HITS + 2;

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

// The model makes `calls` rounds of one command each, then one more call (in
// the round that answers the check-in, with its answer), then answers in text.
function model(calls: number) {
  const requests: { messages: ChatMessage[]; tools?: unknown }[] = [];
  let i = 0;
  mockStream.mockImplementation(async (req: any, onDelta: (d: { content?: string }) => void) => {
    requests.push({ messages: structuredClone(req.messages), tools: req.tools });
    i++;
    if (i === calls + 1) onDelta({ content: "STATUS: on track" });
    if (i <= calls + 1) return { toolCalls: [runCall(i)], usage: undefined };
    onDelta({ content: "STATUS: on track" });
    return { toolCalls: [], usage: undefined };
  });
  return requests;
}

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
  // Every command fails the same way, so the same-failure signal makes a
  // check-in due after SAME_FAILURES of them (the amount of work alone never does).
  mockRunTool.mockResolvedValue({ result: "FAIL x\n[exit code 1]" });
});

describe("a check-in in a turn", () => {
  it("asks none while CHECK_INS.on is false, and every call runs", async () => {
    CHECK_INS.on = false;
    try {
      model(SAME_FAILURES);
      const t = setup();
      const r = await runTurn(t.config, t.cb);
      expect(r.messages.filter((m) => m.checkIn)).toEqual([]);
      expect(mockRunTool).toHaveBeenCalledTimes(SAME_FAILURES + 1);
    } finally {
      CHECK_INS.on = true;
    }
  });

  it("adds the check-in after the trigger, keeps the tools, and refuses the next round's calls", async () => {
    const requests = model(SAME_FAILURES);
    const t = setup();
    const r = await runTurn(t.config, t.cb);

    // The commands before the check-in ran; the call in the answering round didn't.
    expect(mockRunTool).toHaveBeenCalledTimes(SAME_FAILURES);
    const checkIns = r.messages.filter((m) => m.checkIn);
    expect(checkIns).toHaveLength(1);
    expect(checkIns[0].role).toBe("user");
    expect(checkIns[0].content).toMatch(/^Check-in:/);
    expect(checkIns[0].content).toContain(`Commands run: ${SAME_FAILURES}, with 1 different output`);
    // It comes right after the last command's result, and stays in the chat.
    const at = r.messages.indexOf(checkIns[0]);
    expect(r.messages[at - 1]).toMatchObject({ role: "tool", toolCallId: `r${SAME_FAILURES}` });

    // The request after it ends with it and still has the tools.
    const asked = requests[SAME_FAILURES];
    expect(asked.messages.at(-1)).toMatchObject({ role: "user", content: checkIns[0].content });
    expect(asked.tools).toEqual(t.config.toolDefinitions);

    // The answering round's call got the refusal, with its reason.
    const refused = r.messages.find((m) => m.role === "tool" && m.toolCallId === `r${SAME_FAILURES + 1}`)!;
    expect(refused.content).toBe(`Error: ${CHECKIN_REFUSAL}`);
    expect(refused.content).toMatch(/Answer the check-in first/);
  });

  it("runs tools again after the answering round", async () => {
    let i = 0;
    mockStream.mockImplementation(async (_req: any, onDelta: (d: { content?: string }) => void) => {
      i++;
      if (i === SAME_FAILURES + 1) onDelta({ content: "STATUS: changing approach" });
      if (i <= SAME_FAILURES + 2) return { toolCalls: [runCall(i)], usage: undefined };
      onDelta({ content: "done" });
      return { toolCalls: [], usage: undefined };
    });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    // One refused call (the answering round); the one after it ran.
    expect(mockRunTool).toHaveBeenCalledTimes(SAME_FAILURES + 1);
    const last = r.messages.find((m) => m.role === "tool" && m.toolCallId === `r${SAME_FAILURES + 2}`)!;
    expect(last.content).not.toMatch(/^Error:/);
    expect(r.messages.filter((m) => m.checkIn)).toHaveLength(1);
  });

  it("is not added before it is due", async () => {
    model(SAME_FAILURES - 2);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.messages.some((m) => m.checkIn)).toBe(false);
    expect(r.messages.some((m) => m.content.includes(CHECKIN_REFUSAL))).toBe(false);
  });

  it("is never added for the amount of work alone: 40 commands that each print something new", async () => {
    // Different beyond their numbers (numbers alone don't make a failure new).
    mockRunTool.mockImplementation(async (call: any) => ({ result: `${"x".repeat(Number(JSON.parse(call.arguments).command.split("# ")[1]))} printed something new\n[exit code 1]` }));
    model(40);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(mockRunTool).toHaveBeenCalledTimes(41);
    expect(r.messages.some((m) => m.checkIn)).toBe(false);
  });

  it("carries the plan step's tag in a plan step", async () => {
    model(SAME_FAILURES);
    const t = setup({ planStep: "s1" });
    const r = await runTurn(t.config, t.cb);
    const checkIn = r.messages.find((m) => m.checkIn)!;
    expect(checkIn.planStep).toBe("s1");
  });

  it("does not start a new reply for the cut of old results", () => {
    // 200k tokens: past the start line with nothing known (160,000).
    const big = "x".repeat(800_000);
    const call = (id: string) => ({ role: "assistant" as const, content: "", toolCalls: [{ id, name: "read_file", arguments: "{}" }] });
    const chat: ChatMessage[] = [
      { role: "user", content: "first question" }, call("a"), { role: "tool", content: "y", toolCallId: "a" },
      { role: "user", content: "second question" }, call("b"), { role: "tool", content: big, toolCallId: "b" },
      // Three small results after it, so the heavy one is past the floor (the newest three).
      ...["b1", "b2", "b3"].flatMap((id): ChatMessage[] => [call(id), { role: "tool", content: "w", toolCallId: id }]),
    ];
    const withCheckIn: ChatMessage[] = [...chat, { role: "user", content: "Check-in: …", checkIn: true }, call("c"), { role: "tool", content: "z", toolCallId: "c" }];
    const asUser = withCheckIn.map((m) => ({ ...m, checkIn: undefined }));
    // Asked of where the newest reply starts (heavyCount): after a check-in the
    // reply with the heavy result goes on, so it is still heavy and cut; were
    // the check-in a user message, the newest reply would be the light one.
    expect(heavyCount(chat)).toBeGreaterThan(0);
    expect(heavyCount(withCheckIn)).toBeGreaterThan(0);
    expect(heavyCount(asUser)).toBe(0);
  });

  it("is added when the same failure keeps coming back, naming it with its request, and the reply is not stopped", async () => {
    let i = 0;
    mockStream.mockImplementation(async (req: any, onDelta: (d: { content?: string }) => void) => {
      if (req.messages.at(-1)?.checkIn) {
        onDelta({ content: "My guess was wrong; trying another way." });
        return { toolCalls: [], usage: undefined };
      }
      if (i < SAME_FAILURES) return { toolCalls: [runCall(++i)], usage: undefined };
      onDelta({ content: "done" });
      return { toolCalls: [], usage: undefined };
    });
    mockRunTool.mockResolvedValue({ result: "FAIL x\nError: expected undefined to be defined\n[exit code 1]" });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(t.errors.filter(Boolean)).toEqual([]);
    const checkIns = r.messages.filter((m) => m.checkIn && m.content.startsWith("Check-in:"));
    expect(checkIns).toHaveLength(1);
    expect(checkIns[0].content).toMatch(/Calls that failed again with the same output as an earlier failure \(numbers and timings aside\): 3 times/);
    expect(checkIns[0].content).toContain("write one guess at the cause and the result that would disprove it");
    // The repeats before it got the note on their result.
    const noted = r.messages.filter((m) => m.role === "tool" && m.content.includes("failed with the same output as an earlier run"));
    expect(noted.map((m) => m.toolCallId)).toEqual(["r2", "r3"]);
  });
});
