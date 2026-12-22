import { describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunPlanCallbacks, RunTurnCallbacks, RunTurnConfig } from "../agent";
import { runPlan, runTurn } from "../agent";
import { STEP_CONTINUE_NOTE } from "../compact";
import { isPickUpSummaryFailed, PICK_UP_SUMMARY_FAILED, pickUpSummaryFailed, stepStopNote } from "../stepStop";
import { estimateIsFull, WINDOW_FULL_SHARE } from "../toolResults";
import type { Host } from "../host";
import type { ChatMessage, ChatRequest, PlanStep } from "../../types/index";
import { reported } from "./support/stepResult.ts";

// Continue on a plan step that stopped because its window was full
// (a windowFull stop): when what it would send still doesn't fit the current
// window, the step is summarized first, whatever the smartTrimming setting, and
// the note follows the summary; when it fits (a bigger window now), it goes on
// as it is. A failed summary leaves the step stopped and sends nothing else.

const INSTRUCTION = "Write a summary of the step so far.";
const NOTE = stepStopNote({ kind: "windowFull" });
// One big result: 40,000 characters, 10,000 estimated tokens.
const BIG = "r".repeat(40_000);
const SMALL_WINDOW = 10_000; // full: the result alone is past 92% of it
const BIG_WINDOW = 200_000; // fits

const isCompaction = (req: ChatRequest) => {
  const last = req.messages.at(-1) as ChatMessage | undefined;
  return !!last?.compaction && last.role !== "assistant";
};

// The step as it stopped: its Do step message and a round whose result is big.
const stopped = (): ChatMessage[] => [
  { role: "user", content: "Do step 1 of 1: Read the log", planStep: "s1", opensStep: true },
  { role: "assistant", content: "", toolCalls: [{ id: "r1", name: "read_file", arguments: "{}" }], planStep: "s1" },
  { role: "tool", toolCallId: "r1", content: BIG, planStep: "s1" },
];

interface Run {
  contextSize: number;
  smartTrimming?: boolean;
  summary?: "text" | "fail" | "empty";
  pickUpFull?: boolean;
}

async function pickUp({ contextSize, smartTrimming, summary = "text", pickUpFull = true }: Run) {
  const requests: ChatRequest[] = [];
  let work = 0;
  const host: Host = {
    ...testHost,
    streamChat: async (req, onDelta) => {
      requests.push(req);
      if (isCompaction(req)) {
        if (summary === "fail") throw new Error("server refused");
        if (summary === "text") onDelta({ content: "The summary." });
        return { toolCalls: [] };
      }
      // One more tool round, then the answer, so a later request is seen too.
      if (work++ === 0) return { toolCalls: [{ id: "c1", name: "run_command", arguments: JSON.stringify({ command: "echo" }) }] };
      onDelta({ content: "Step done." });
      return { toolCalls: [] };
    },
    runTool: async () => ({ result: "ok" }),
    compactInstruction: async () => INSTRUCTION,
  };
  const cb: Partial<RunTurnCallbacks> = {
    host,
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setAbort: () => {}, setUsage: () => {},
    refreshModels: () => {}, askUser: async () => true,
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: true },
    planAnchor: null, planContext: null, planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false, planStep: "s1",
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: stopped(), forgotten: [], workingDir: "/w", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: NOTE, retryNote: true,
    contextSize,
    ...(typeof smartTrimming === "boolean" ? { smartTrimming } : {}),
    ...(pickUpFull ? { pickUpFull: true } : {}),
  };
  const result = await runTurn(config, cb as RunTurnCallbacks);
  const order = requests.map((r) => (isCompaction(r) ? "c" : "w")).join("");
  const said = (r: ChatRequest) => r.messages.filter((m) => m.role !== "system").map((m) => m.content);
  return { requests, result, order, said };
}

describe("picking up a step whose window was full", () => {
  it.each<boolean | undefined>([undefined, true, false])("doesn't fit: summarized first, then the note after the summary (smartTrimming %s)", async (smartTrimming) => {
    const { order, requests, said, result } = await pickUp({ contextSize: SMALL_WINDOW, smartTrimming });
    expect(result.ok).toBe(true);
    expect(order).toBe("cww");
    // The summary request is the step's history and the instruction, cut as in
    // trim mode: sending everything is what no longer fits.
    expect(said(requests[0])).toEqual(["Do step 1 of 1: Read the log", "", BIG, INSTRUCTION]);
    expect(requests[0].keepAll).toBeUndefined();
    // Then from the summary, with the note after it.
    expect(said(requests[1])).toEqual(["Do step 1 of 1: Read the log", INSTRUCTION, "The summary.", STEP_CONTINUE_NOTE, NOTE]);
    // And every later request of the step is sent from the summary too.
    expect(said(requests[2]).slice(0, 5)).toEqual(["Do step 1 of 1: Read the log", INSTRUCTION, "The summary.", STEP_CONTINUE_NOTE, NOTE]);
    expect(said(requests[2])).not.toContain(BIG);
  });

  it("saves the summary before the note, and keeps every message", async () => {
    const { result } = await pickUp({ contextSize: SMALL_WINDOW });
    const kept = result.messages.map((m) => m.content);
    expect(kept.slice(0, 6)).toEqual(["Do step 1 of 1: Read the log", "", BIG, INSTRUCTION, "The summary.", NOTE]);
    expect(result.messages[3]).toMatchObject({ role: "user", compaction: true, planStep: "s1" });
    expect(result.messages[5]).toMatchObject({ role: "user", retryNote: true, planStep: "s1" });
    expect(result.messages.some((m) => m.opensStep && m.content !== "Do step 1 of 1: Read the log")).toBe(false);
  });

  it("fits (a bigger window now): no summary, the kept history and the note", async () => {
    const { order, requests, said, result } = await pickUp({ contextSize: BIG_WINDOW });
    expect(result.ok).toBe(true);
    expect(order).toBe("ww");
    expect(said(requests[0])).toEqual(["Do step 1 of 1: Read the log", "", BIG, NOTE]);
    expect(result.messages.some((m) => m.compaction)).toBe(false);
  });

  it("only when picked up on a full window: another turn is not summarized up front", async () => {
    const { order } = await pickUp({ contextSize: SMALL_WINDOW, pickUpFull: false });
    expect(order.startsWith("w")).toBe(true);
  });

  it.each(["fail", "empty"] as const)("a summary that fails (%s) ends the turn: nothing else sent, no note saved", async (summary) => {
    const { order, result } = await pickUp({ contextSize: SMALL_WINDOW, summary });
    expect(result.ok).toBe(false);
    expect(order).toBe("c");
    expect(isPickUpSummaryFailed(result.error)).toBe(true);
    expect(result.messages.map((m) => m.content)).toEqual(stopped().map((m) => m.content));
  });
});

describe("estimateIsFull", () => {
  const fixed = { messages: [{ role: "user", content: "Do step 1" }] };
  it("is the window-full projection with an estimate: past the share of the window", () => {
    expect(estimateIsFull({ contextSize: SMALL_WINDOW, fixed, resultSizes: [BIG.length] })).toBe(true);
    expect(estimateIsFull({ contextSize: BIG_WINDOW, fixed, resultSizes: [BIG.length] })).toBe(false);
    // Results count at their floor: many old ones don't make it full alone.
    expect(estimateIsFull({ contextSize: BIG_WINDOW, fixed, resultSizes: Array(100).fill(BIG.length) })).toBe(false);
    expect(WINDOW_FULL_SHARE).toBeLessThan(1);
  });

  it("is never full on an unknown window", () => {
    expect(estimateIsFull({ contextSize: undefined, fixed, resultSizes: [BIG.length * 100] })).toBe(false);
  });
});

// runPlan's part: Continue on a windowFull stop asks for the pick-up, and a
// failed summary leaves the step stopped with its windowFull stop.
describe("runPlan on a step stopped by a full window", () => {
  const step = (stop: PlanStep["stopped"]): PlanStep[] => [{ id: "s1", text: "Read the log", status: "pending", stopped: stop }];
  function setup(steps: PlanStep[], reply: RunPlanCallbacks["reply"]) {
    const planRef = { current: steps as PlanStep[] | null };
    const setStep = vi.fn((id: string, patch: Omit<PlanStep, "id" | "text">) => {
      planRef.current = planRef.current!.map((s) => (s.id === id ? { id: s.id, text: s.text, ...patch } : s));
    });
    const cb: RunPlanCallbacks = {
      host: testHost, connector: { id: "c" } as any, model: "m", abort: null,
      planRunningRef: { current: false }, setPlanRunning: vi.fn(), messages: stopped(), planRef, setStep, reply,
      setError: vi.fn(), setAbort: vi.fn(), modelLoaded: vi.fn().mockResolvedValue(true), models: [{ id: "m" }] as any[],
      workingDir: null, attachments: [], checkCommands: {}, attachedPaths: () => [], sessionId: "t",
      modelOptions: {}, toolDefinitions: [], checkSteps: false,
    };
    return { cb, planRef };
  }

  it("asks for the pick-up on a full window only", async () => {
    for (const [stop, asked] of [[{ kind: "windowFull" }, true], [{ kind: "appRestarted" }, false]] as const) {
      const reply = vi.fn(async (text: string, before: ChatMessage[], _opts?: { pickUpFull?: boolean }) => ({ ok: true, messages: [...before, { role: "user" as const, content: text }, ...reported("s1"), { role: "assistant" as const, content: "Done." }] }));
      const { cb, planRef } = setup(step(stop), reply);
      await runPlan(cb);
      expect(reply).toHaveBeenCalledTimes(1);
      expect(reply.mock.calls[0][0]).toBe(stepStopNote(stop));
      expect(!!reply.mock.calls[0][2]?.pickUpFull).toBe(asked);
      expect(planRef.current![0].status).toBe("done");
    }
  });

  it("a failed summary: the step stays stopped on its full window, its note says so, nothing restarts it", async () => {
    const error = `Error: ${pickUpSummaryFailed("request failed")}`;
    const reply = vi.fn(async (_t: string, before: ChatMessage[]) => ({ ok: false, messages: before, error }));
    const { cb, planRef } = setup(step({ kind: "windowFull" }), reply);
    await runPlan(cb);
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls.some(([t]) => t.includes("Do step"))).toBe(false);
    expect(planRef.current![0]).toMatchObject({ status: "pending", stopped: { kind: "windowFull" } });
    expect(planRef.current![0].note).toContain(PICK_UP_SUMMARY_FAILED);
    expect(planRef.current![0].note).toContain("request failed");
    expect(planRef.current![0].note).not.toMatch(/^Error:/);
  });
});
