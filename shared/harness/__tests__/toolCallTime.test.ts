import { beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../agent";

// Every tool result a run saves carries the call's whole time (callMs,
// shared/types/chat.ts): from the turn loop taking up the call to its result,
// any wait for the user's approval included. stats.ms keeps its old meaning:
// it restarts at the user's answer, so the wait is left out of it.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(askUser: RunTurnCallbacks["askUser"]) {
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {},
    setError: () => {},
    setFailed: () => {},
    setUsage: () => {},
    setAbort: () => {},
    refreshModels: () => {},
    askUser,
    todosRef: { current: [] },
    planRef: { current: null },
    planRunningRef: { current: false },
    planAnchor: null,
    planContext: null,
    planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [{ role: "user", content: "earlier" }],
    forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: performance.now(), text: "Go",
  };
  return { config, cb: cb as RunTurnCallbacks };
}

// One tool round with the given call, then the closing text.
function oneCall(name: string) {
  let i = 0;
  mockStream.mockImplementation(async () => {
    if (i++ === 0) return { toolCalls: [{ id: "k1", name, arguments: "{}" }], usage: undefined };
    return { toolCalls: [], usage: undefined };
  });
}

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("a tool result's whole call time", () => {
  it("saves it on a plain call, covering the run, and stats.ms matches it", async () => {
    oneCall("read_file");
    mockRunTool.mockImplementation(async () => {
      await sleep(40);
      return { result: "file text" };
    });
    const t = setup(async () => true);
    const r = await runTurn(t.config, t.cb);
    const tool = r.messages.find((m) => m.role === "tool")!;
    expect(tool.callMs).toBeGreaterThanOrEqual(35);
    expect(tool.stats!.ms).toBeGreaterThanOrEqual(35);
    // Nothing waited on the user, so both clocks ran over the same span.
    expect(tool.callMs!).toBeGreaterThanOrEqual(tool.stats!.ms);
    expect(tool.callMs! - tool.stats!.ms).toBeLessThan(20);
  });

  it("includes the approval wait in callMs, while stats.ms leaves it out", async () => {
    oneCall("run_command");
    mockRunTool.mockImplementation(async (_call: any, ctx: any) => {
      if (!ctx.approved) return { needsApproval: { type: "command", command: "ls", cwd: "/work" } };
      await sleep(20);
      return { result: "listed" };
    });
    // The user takes 120 ms to approve.
    const t = setup(async () => {
      await sleep(120);
      return true;
    });
    const r = await runTurn(t.config, t.cb);
    const tool = r.messages.find((m) => m.role === "tool")!;
    expect(tool.content).toBe("listed");
    expect(mockRunTool).toHaveBeenCalledTimes(2);
    // The whole call: the ask, the 120 ms wait and the 20 ms run.
    expect(tool.callMs).toBeGreaterThanOrEqual(135);
    // The run alone, from the answer on.
    expect(tool.stats!.ms).toBeGreaterThanOrEqual(15);
    expect(tool.stats!.ms).toBeLessThan(110);
    expect(tool.callMs! - tool.stats!.ms).toBeGreaterThanOrEqual(110);
  });

  it("leaves an older tool result without one as it was", async () => {
    oneCall("read_file");
    mockRunTool.mockResolvedValue({ result: "file text" });
    const t = setup(async () => true);
    const old = { role: "tool" as const, content: "old", toolCallId: "x", stats: { ms: 5 } };
    t.config.history = [
      { role: "user", content: "earlier" },
      { role: "assistant", content: "", toolCalls: [{ id: "x", name: "read_file", arguments: "{}" }] },
      old,
    ];
    const r = await runTurn(t.config, t.cb);
    const saved = r.messages.find((m) => m.content === "old");
    expect(saved).not.toHaveProperty("callMs");
  });
});
