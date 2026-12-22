import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { testHost } from "./testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../harness/index";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../harness/index";

// While a round streams, its message carries `rate` (pieces so far, and the ms
// from the first piece to the latest) for the page's live speed. The mark is
// live only: gone when the stream ends, so it is never saved or sent.

const call = { id: "c1", name: "list_directory", arguments: "{}" };

let clock = 0;

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
  clock = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => (clock += 10));
});

afterEach(() => {
  vi.restoreAllMocks();
});

function setup() {
  // Round 1 streams three pieces and asks for a tool; round 2 streams two and ends.
  mockStream
    .mockImplementationOnce(async (_req: any, onDelta: any) => {
      onDelta({ reasoning: "a" });
      onDelta({ reasoning: "b" });
      onDelta({ content: "c" });
      return { toolCalls: [call], usage: undefined };
    })
    .mockImplementationOnce(async (_req: any, onDelta: any) => {
      onDelta({ content: "d" });
      onDelta({ content: "e" });
      return { toolCalls: [], usage: undefined };
    });
  mockRunTool.mockResolvedValue({ result: "ok" });
  const shown: any[][] = [];
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: (m: any) => shown.push(m),
    setError: () => {},
    setFailed: () => {},
    setUsage: () => {},
    setAbort: () => {},
    refreshModels: () => {},
    askUser: async () => true,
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
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "look",
  };
  return { config, cb: cb as RunTurnCallbacks, shown };
}

describe("live rate on a streaming round", () => {
  it("grows with each piece while the round streams", async () => {
    const t = setup();
    await runTurn(t.config, t.cb);
    // The in-progress message is the last one of each snapshot, until it is saved.
    const rates = t.shown
      .map((m) => m[m.length - 1])
      .filter((m) => m.role === "assistant" && m.rate)
      .map((m) => m.rate);
    const round1 = rates.slice(0, 3);
    expect(round1.map((r) => r.pieces)).toEqual([1, 2, 3]);
    expect(round1[0].ms).toBeGreaterThanOrEqual(0);
    expect(round1[1].ms).toBeGreaterThan(round1[0].ms);
    expect(round1[2].ms).toBeGreaterThan(round1[1].ms);
    // The second round counts from its own first piece.
    expect(rates.slice(3).map((r) => r.pieces)).toEqual([1, 2]);
  });

  it("is not on a saved message, nor in what the model is sent", async () => {
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.messages.some((m: any) => "rate" in m)).toBe(false);
    expect(r.messages.filter((m) => m.role === "assistant")).toHaveLength(2);
    const second = mockStream.mock.calls[1][0].messages as any[];
    expect(second.length).toBeGreaterThan(2);
    expect(second.some((m) => "rate" in m)).toBe(false);
    // The snapshot taken once the round's stream has ended carries none either.
    const afterStream = t.shown.find((m) => m.some((x: any) => x.toolCalls));
    expect(afterStream?.some((m: any) => "rate" in m)).toBe(false);
  });
});
