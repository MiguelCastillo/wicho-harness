import { beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn, STOPPED_ROUNDS } from "../agent";
import { SAME_OUTPUT_LIMIT } from "../progress";

// The model and the tool server are mocks. What's checked is when a reply is
// stopped for being stuck, and when a long reply is left alone.

function setup() {
  const errors: (string | null)[] = [];
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {},
    setError: (e) => errors.push(e),
    setFailed: () => {},
    setUsage: () => {},
    setAbort: () => {},
    refreshModels: () => {},
    askUser: async () => true,
    attach: () => {},
    setWorkingDir: () => {},
    todosRef: { current: [] },
    planRef: { current: null },
    planRunningRef: { current: false },
    planAnchor: null,
    planContext: null,
    planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/w", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "go",
  };
  return { config, cb: cb as RunTurnCallbacks, errors };
}

const runCall = (i: number, command: string) => ({ id: `r${i}`, name: "run_command", arguments: JSON.stringify({ command }) });

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("a reply that is stuck", () => {
  it("stops when the same output keeps coming back whatever the command, with a last request that still has the tools", async () => {
    let i = 0;
    // A different command each time (a comment on the end), the same failure each time.
    // The model keeps calling while it has tools; the stop comes from the watch, not from the tools going away.
    mockStream.mockImplementation(async () => {
      if (i < SAME_OUTPUT_LIMIT) return { toolCalls: [runCall(++i, `npx vitest run # ${i}`)], usage: undefined };
      return { toolCalls: [], usage: undefined };
    });
    mockRunTool.mockResolvedValue({ result: "FAIL x\nError: expected undefined to be defined" });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(false);
    expect(t.errors.at(-1)).toMatch(/^Stopped: the last 4 commands all gave the same output/);
    // Four rounds of the same output, then the model stops on its own.
    expect(i).toBe(SAME_OUTPUT_LIMIT);
  });

  it("ends the reply when a stuck model never stops calling, refusing its calls with the reason", async () => {
    let i = 0;
    // The model calls a tool in every round, whatever it is told.
    mockStream.mockImplementation(async () => ({ toolCalls: [runCall(++i, `npx vitest run # ${i}`)], usage: undefined }));
    mockRunTool.mockResolvedValue({ result: "FAIL x\nError: expected undefined to be defined" });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(false);
    expect(t.errors.at(-1)).toMatch(/^Stopped: the last 4 commands all gave the same output/);
    // Four rounds to find it stuck, then STOPPED_ROUNDS rounds of refusals, then the reply ends.
    expect(i).toBe(SAME_OUTPUT_LIMIT + STOPPED_ROUNDS);
    // The refused calls never ran, and each refusal names what is stuck.
    expect(mockRunTool).toHaveBeenCalledTimes(SAME_OUTPUT_LIMIT);
    const refusals = r.messages.filter((m) => m.role === "tool").slice(SAME_OUTPUT_LIMIT);
    expect(refusals).toHaveLength(STOPPED_ROUNDS);
    for (const m of refusals) expect(m.content).toMatch(/the last 4 commands all gave the same output.*No more tools will run/s);
  });

  it("stops the same way when the results are what the server really prints, with the command on top", async () => {
    let i = 0;
    mockStream.mockImplementation(async () => {
      if (i < SAME_OUTPUT_LIMIT) return { toolCalls: [runCall(++i, `npx vitest run # ${i}`)], usage: undefined };
      return { toolCalls: [], usage: undefined };
    });
    mockRunTool.mockImplementation(async (call: any) => ({ result: `$ ${JSON.parse(call.arguments).command}\nFAIL x\nError: expected undefined to be defined\n[exit code 1]` }));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(false);
    expect(t.errors.at(-1)).toMatch(/^Stopped: the last 4 commands all gave the same output/);
    expect(i).toBe(SAME_OUTPUT_LIMIT);
  });

  it("keeps the system prompt and the tools on the last request", async () => {
    let i = 0;
    const requests: any[] = [];
    mockStream.mockImplementation(async (req: any) => {
      requests.push(req);
      if (i < 3) return { toolCalls: [runCall(++i, `npx vitest run # ${i}`)], usage: undefined };
      return { toolCalls: [], usage: undefined };
    });
    mockRunTool.mockResolvedValue({ result: "FAIL x\nError: expected undefined to be defined" });
    const t = setup();
    t.config.toolDefinitions = [{ type: "function", function: { name: "run_command" } }];
    await runTurn(t.config, t.cb);
    const last = requests.at(-1);
    expect(last.tools).toEqual([{ type: "function", function: { name: "run_command" } }]);
    expect(last.messages[0]).toEqual({ role: "system", content: "sys" });
  });

  it("sends the user's rules even with tools off, and after a clear (history starts later)", async () => {
    const requests: any[] = [];
    mockStream.mockImplementation(async (req: any) => {
      requests.push(req);
      return { toolCalls: [], usage: undefined };
    });
    const t = setup();
    t.config.toolsOn = false;
    t.config.systemPrompt = "Standing rules from the user. ...";
    t.config.toolDefinitions = [{ type: "function", function: { name: "run_command" } }];
    // What's left after a clear: only the messages from the new start.
    t.config.history = [{ role: "user", content: "after the clear" }] as any;
    await runTurn(t.config, t.cb);
    expect(requests[0].tools).toBeUndefined();
    expect(requests[0].messages[0]).toEqual({ role: "system", content: "Standing rules from the user. ..." });
  });

  it("stops on the same command giving the same output", async () => {
    let i = 0;
    mockStream.mockImplementation(async () => {
      if (i < SAME_OUTPUT_LIMIT) return { toolCalls: [runCall(++i, "npx vitest run")], usage: undefined };
      return { toolCalls: [], usage: undefined };
    });
    mockRunTool.mockImplementation(async () => ({ result: "FAIL x\nError: expected undefined to be defined" }));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(false);
    expect(t.errors.at(-1)).toMatch(/Stopped/);
    expect(i).toBe(SAME_OUTPUT_LIMIT);
  });
});

describe("a long reply that keeps getting somewhere", () => {
  it("is not stopped after 50 rounds", async () => {
    let i = 0;
    mockStream.mockImplementation(async () => {
      i++;
      return i > 80 ? { toolCalls: [], usage: undefined } : { toolCalls: [runCall(i, `npx vitest run # ${i}`)], usage: undefined };
    });
    // Every result is different: the number of failures goes down, then it passes.
    mockRunTool.mockImplementation(async (call: any) => ({ result: `Error: expected undefined to be defined\nTests  ${100 - Number(JSON.parse(call.arguments).command.split("# ")[1])} failed` }));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(i).toBeGreaterThan(80);
    expect(t.errors.filter(Boolean)).toEqual([]);
  });
});
