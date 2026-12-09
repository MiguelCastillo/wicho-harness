import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn, MAX_TOOL_ROUNDS, STOPPED_ROUNDS } from "../agent";

// The round cap is only a last backstop for a reply that keeps calling tools
// with fresh work each time (the stuck check catches the rest). The test reads
// the number from the constant, so a change to the cap needs no test edit.

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("the tool-round cap", () => {
  it("is 2000 rounds", () => {
    expect(MAX_TOOL_ROUNDS).toBe(2000);
  });

  it("stops a reply that never stops calling tools, and names the cap from the constant", async () => {
    let n = 0;
    // Every call is different and every result is new, so only the cap can stop it.
    mockStream.mockImplementation(async () => ({
      toolCalls: [{ id: `c${n}`, name: "run_command", arguments: JSON.stringify({ command: `echo ${n++}` }) }],
      usage: undefined,
    }));
    let k = 0;
    mockRunTool.mockImplementation(async () => ({ result: `out ${k++}` }));
    const setError = vi.fn();
    const cb: Partial<RunTurnCallbacks> = {
      host: testHost,
      setMessages: () => {}, setError, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
      refreshModels: () => {}, askUser: async () => true,
      todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
    };
    const config: RunTurnConfig = {
      connectorId: "c", model: "m", toolsOn: true, modelOptions: {}, planning: false,
      systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
      history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
      controller: new AbortController(), started: 0, text: "go",
    };
    const r = await runTurn(config, cb as RunTurnCallbacks);

    expect(r.ok).toBe(false);
    expect(setError).toHaveBeenCalledWith(`Stopped after ${MAX_TOOL_ROUNDS} rounds of tool calls.`);
    // Only the rounds up to the cap ran tools; the model is then refused
    // STOPPED_ROUNDS times and the reply ends on the refusal after that.
    expect(mockRunTool).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS);
    expect(mockStream).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS + STOPPED_ROUNDS);
  }, 30000);
});
