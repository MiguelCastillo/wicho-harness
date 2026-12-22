import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "./testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../harness/index";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../harness/index";

// A tool call carries the chat's working directory (`promptDir`) as it was when
// the reply's system prompt was built, because that is where the chat's own
// skills are found (backend/prompt/skills.ts). The working directory can change
// during a reply, when the user picks a folder in place of one: the prompt
// folder must not follow it.

const open = { id: "s1", name: "load_skill", arguments: JSON.stringify({ name: "restart-server" }) };

// The context of the tool call the reply made.
const sentContext = () => (mockRunTool.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;

function setup() {
  mockStream
    .mockResolvedValueOnce({ toolCalls: [open], usage: undefined })
    .mockResolvedValue({ toolCalls: [], usage: undefined });
  mockRunTool.mockResolvedValue({ result: "Do this." });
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
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: true,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "restart the server",
    ...over,
  });
  return { config, cb: cb as RunTurnCallbacks };
}

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("the chat's working directory on a tool call", () => {
  it("is sent as the prompt folder, beside the working directory", async () => {
    const t = setup();
    await runTurn(t.config({ promptDir: "/projects/one" }), t.cb);
    expect(sentContext()).toMatchObject({ promptDir: "/projects/one", workingDir: "/work" });
  });

  it("is null when the chat never named one", async () => {
    const t = setup();
    await runTurn(t.config({ promptDir: null }), t.cb);
    expect(sentContext()).toMatchObject({ promptDir: null });
  });
});