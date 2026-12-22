import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "./testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../harness/index";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../harness/index";

// A plan step's tool calls say they are a step's (ToolCallContext.planStep), so
// the server can tell them from a chat reply's (it confirms the claim itself:
// ToolContext.inStep, backend/tools/tools.ts). Any other call says nothing.

const look = { id: "c1", name: "list_directory", arguments: "{}" };

// The context of each tool call the reply made.
const sentContexts = () => mockRunTool.mock.calls.map((c) => c[1] as Record<string, unknown>);

function setup(approveFirst = false) {
  mockStream
    .mockResolvedValueOnce({ toolCalls: [look], usage: undefined })
    .mockResolvedValue({ toolCalls: [], usage: undefined });
  if (approveFirst) mockRunTool.mockResolvedValueOnce({ needsApproval: { type: "command", command: "ls", reason: "r" } });
  mockRunTool.mockResolvedValue({ result: "a.txt" });
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {},
    setError: () => {},
    setFailed: () => {},
    setUsage: () => {},
    setAbort: () => {},
    refreshModels: () => {},
    askUser: async () => true,
    setWorkingDir: () => {},
    todosRef: { current: [] },
    planRef: { current: null },
    planRunningRef: { current: false },
    planAnchor: null,
    planContext: null,
    planSummary: null,
  };
  const config = (over: Partial<RunTurnConfig>): RunTurnConfig => ({
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "look",
    ...over,
  });
  return { config, cb: cb as RunTurnCallbacks };
}

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("a tool call's plan step mark", () => {
  it("is on every call a plan step makes, the one after an approval too", async () => {
    const t = setup(true);
    await runTurn(t.config({ planStep: "step-1" }), t.cb);
    expect(sentContexts()).toHaveLength(2);
    for (const c of sentContexts()) expect(c.planStep).toBe(true);
  });

  it("is absent from a chat reply's calls", async () => {
    const t = setup();
    await runTurn(t.config({ planning: true }), t.cb);
    expect(sentContexts()).toHaveLength(1);
    expect(sentContexts()[0]).not.toHaveProperty("planStep");
  });

  it("is absent from a side question's calls", async () => {
    const t = setup();
    await runTurn(t.config({ aside: true }), t.cb);
    expect(sentContexts()[0]).not.toHaveProperty("planStep");
  });
});
