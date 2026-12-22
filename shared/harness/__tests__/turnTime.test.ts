import { beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../agent";

// Every assistant message a run saves carries its own turn's time (turnMs,
// shared/types/chat.ts): from sending its request to its stream ending. It is
// not the thinking (stats.ms) and not the whole reply (took.ms, on the last
// message only), so a reply's total is never taken for one turn's time.

function setup(config: Partial<RunTurnConfig> = {}) {
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {},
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
  const full: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [{ role: "user", content: "earlier" }],
    forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: performance.now(), text: "And now?",
    ...config,
  };
  return { config: full, cb: cb as RunTurnCallbacks };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Three rounds: two tool rounds, then the closing text. Each round's request
// takes `waits[i]` ms; each tool run takes 40 ms, which no turn time counts.
function threeRounds(waits: number[]) {
  let i = 0;
  mockStream.mockImplementation(async (_req: any, onDelta: any) => {
    const n = i++;
    onDelta({ reasoning: "Hmm." });
    await sleep(waits[n]);
    if (n < 2) return { toolCalls: [{ id: `k${n}`, name: "read_file", arguments: "{}" }], usage: undefined };
    onDelta({ content: "Done." });
    return { toolCalls: [], usage: undefined };
  });
  mockRunTool.mockImplementation(async () => {
    await sleep(40);
    return { result: "file text" };
  });
}

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("each model turn's own time, saved on its message", () => {
  it("saves a turn time on every assistant message of a multi-round reply, and keeps took on the last", async () => {
    threeRounds([60, 10, 30]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const replies = r.messages.filter((m) => m.role === "assistant");
    expect(replies).toHaveLength(3);
    for (const m of replies) expect(typeof m.turnMs).toBe("number");
    const [a, b, c] = replies.map((m) => m.turnMs!);
    // Each is its own round's wait, not the reply's total.
    expect(a).toBeGreaterThanOrEqual(55);
    expect(b).toBeGreaterThanOrEqual(5);
    expect(c).toBeGreaterThanOrEqual(25);
    expect(b).toBeLessThan(a);
    // The last message keeps the whole reply's time, which also holds the
    // other rounds and the tool runs, so it is more than its own turn.
    const last = replies.at(-1)!;
    expect(last.took?.ms).toBeGreaterThan(a + b + c);
    expect(last.turnMs!).toBeLessThan(last.took!.ms);
    // Only the last message has took; thinking stays in stats.
    expect(replies.slice(0, -1).every((m) => m.took === undefined)).toBe(true);
    expect(replies.every((m) => m.stats !== undefined)).toBe(true);
  });

  it("saves it on a plan step's messages too", async () => {
    threeRounds([5, 5, 5]);
    const t = setup({ planStep: "s1" });
    const r = await runTurn(t.config, t.cb);
    const replies = r.messages.filter((m) => m.role === "assistant" && m.planStep === "s1");
    expect(replies).toHaveLength(3);
    for (const m of replies) expect(m.turnMs).toBeGreaterThanOrEqual(0);
    expect(replies.at(-1)?.took?.ms).toBeGreaterThan(0);
  });

  it("leaves an older message without one as it was", async () => {
    threeRounds([1, 1, 1]);
    const old = { role: "assistant" as const, content: "Earlier answer.", took: { ms: 900 } };
    const t = setup({ history: [{ role: "user", content: "earlier" }, old] });
    const r = await runTurn(t.config, t.cb);
    const saved = r.messages.find((m) => m.content === "Earlier answer.");
    expect(saved).not.toHaveProperty("turnMs");
    expect(saved?.took).toEqual({ ms: 900 });
  });
});
