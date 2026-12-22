// A tool the app marks as ending the reply (ToolOutcome.endsReply) ends it
// after a call that worked, as a note does. The harness reads only the marker,
// never the tool's name: the fake tool here has a made-up name.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../agent";

const call = (id: string) => ({ id, name: "fake_marked_tool", arguments: "{}" });

function setup() {
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true,
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
    planAnchor: null, planContext: null, planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: true,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "hi",
  };
  return { config, cb: cb as RunTurnCallbacks };
}

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
  mockStream
    .mockResolvedValueOnce({ toolCalls: [call("t1")], usage: undefined })
    .mockImplementation(stops);
});

// A round that answers in text and calls nothing: the end of the reply.
const stops = async (_req: any, onDelta: (d: { content?: string }) => void) => {
  onDelta({ content: "Done." });
  return { toolCalls: [], usage: undefined };
};

describe("a tool marked as ending the reply", () => {
  it("ends the reply after a call that worked: no second model call", async () => {
    mockRunTool.mockResolvedValue({ result: "Restarting.", endsReply: true });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
    expect(r.messages.find((m) => m.role === "tool")!.content).toBe("Restarting.");
  });

  it("does not end the reply when the call failed", async () => {
    mockRunTool.mockResolvedValue({ result: "Error: the manager refused", endsReply: true });
    const t = setup();
    await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(2);
  });

  it("does not end the reply when the tool is not marked", async () => {
    mockRunTool.mockResolvedValue({ result: "Restarting." });
    const t = setup();
    await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(2);
  });

  it("runs the other calls of the same round before ending", async () => {
    mockStream.mockReset();
    mockStream
      .mockResolvedValueOnce({ toolCalls: [call("t1"), { id: "r1", name: "read_file", arguments: '{"path":"a"}' }], usage: undefined })
      .mockResolvedValue({ toolCalls: [], usage: undefined });
    mockRunTool.mockImplementation(async (c: any) => (c.name === "read_file" ? { result: "contents" } : { result: "Restarting.", endsReply: true }));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(1);
    expect(r.messages.filter((m) => m.role === "tool").map((m) => m.content)).toEqual(["Restarting.", "contents"]);
  });

  it("does not end a plan step, which runs on to its own end", async () => {
    mockRunTool.mockResolvedValue({ result: "Restarting.", endsReply: true });
    const t = setup();
    t.config.planStep = "s1";
    await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(2);
  });
});
