import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { ChatMessage, Session } from "../../types/index";
import type { RunTurnConfig } from "../agent";
import type { Host } from "../host";
import type { RunnerEnv, RunnerHandle } from "../runnerTypes";

const { mockRunTurn, mockListModels } = vi.hoisted(() => ({ mockRunTurn: vi.fn(), mockListModels: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, listModels: mockListModels, renameSession: vi.fn().mockResolvedValue({}) };
});
vi.mock("../agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent")>();
  return { ...actual, runTurn: mockRunTurn };
});
vi.mock("../sessionNaming", () => ({ askForSessionName: vi.fn().mockResolvedValue(null) }));

import { makeReply } from "../runnerReply";

// Whether a reply's thinking shares the tool results' budget is the
// connection's answer, reached through the host (Host.thinkingBack): "plain"
// counts it, "none" and "signed" (Claude) don't, and no answer counts results
// alone. The runner passes it to the turn, to the turn's count and to the count
// it saves. No model and no server: runTurn is a mock.

const env = {
  connector: { id: "c", kind: "llama", api: "openai" } as any,
  model: "m",
  models: [{ id: "m", contextSize: 196_608 }],
  toolContext: { definitions: [{ name: "t" }], checkCommands: {}, systemPrompt: "sys", update: "ctx" } as any,
  host: testHost,
  toolsOn: true,
  modelOptions: {},
} as unknown as RunnerEnv;

function makeHandle(host: Host) {
  let session: Session = { id: "a", title: "a", model: "m", messages: [], contextStart: 0, attachments: [], usage: null, failed: null } as any;
  const handle: RunnerHandle = {
    sessionId: "a",
    env: { ...env, host },
    getSession: () => session,
    edit: (fn) => {
      session = fn(session);
    },
    setError: vi.fn(),
    setAbort: vi.fn(),
    askUser: vi.fn(),
    planRunningRef: { current: false },
    planRef: { current: null },
    readImage: vi.fn(),
  };
  return { handle, session: () => session };
}

const user = (content: string): ChatMessage => ({ role: "user", content });

// One reply of seven rounds, each thinking 20,000 characters (5k tokens) and
// reading a tiny result: 35k of thinking, almost nothing of results.
const heavy: ChatMessage[] = [];
for (let i = 0; i < 7; i++) {
  heavy.push({ role: "assistant", content: "", reasoning: `${i}:`.padEnd(20_000, "t"), toolCalls: [{ id: `c${i}`, name: "read_file", arguments: "{}" }] });
  heavy.push({ role: "tool", content: "ok", toolCallId: `c${i}` });
}

let passed: RunTurnConfig | undefined;
beforeEach(() => {
  passed = undefined;
  mockListModels.mockReset().mockResolvedValue([{ id: "m", status: "loaded" }]);
  // Marks of 12,000 / 6,000 estimated tokens, as a reply that measured a real count reports them.
  mockRunTurn.mockReset().mockImplementation(async (config: RunTurnConfig) => {
    passed = config;
    return { ok: true, messages: [user(config.text), ...heavy, { role: "assistant", content: "done" }], attached: [], resultsWindow: { high: 12_000, low: 6_000 } };
  });
});

const answering = (back: Host["thinkingBack"]) => {
  const asked: unknown[][] = [];
  const host: Host = { ...testHost, thinkingBack: back && (async (...a) => (asked.push(a), back(...a))) };
  return { host, asked };
};

describe("thinking in the cut, decided from the connection's answer", () => {
  it("plain: thinking counts, and the saved count says it is in items", async () => {
    const { host, asked } = answering(async () => ({ form: "plain" }));
    const h = makeHandle(host);
    await makeReply(h.handle)("go", []);
    expect(asked).toEqual([["c", "m", "llama", { kind: "reply", round: 0 }]]);
    expect(passed!.cutItems).toEqual({ thinking: true });
    // Fourteen items (seven thinking of 5k, seven tiny results) under marks of
    // 12k / 6k: the cut goes down to the floor, the newest three (result 5,
    // thinking 6, result 6), so eleven are left out. Results alone it is 0.
    expect(h.session().toolResultCut).toMatchObject({ count: 11, unit: "items" });
  });

  it("none: results alone, and the saved count has no unit", async () => {
    const h = makeHandle(answering(async () => ({ form: "none" })).host);
    await makeReply(h.handle)("go", []);
    expect(passed!.cutItems?.thinking).toBeFalsy();
    expect(h.session().toolResultCut).toMatchObject({ count: 0 });
    expect(h.session().toolResultCut!.unit).toBeUndefined();
  });

  it("signed (Claude): unchanged, results alone", async () => {
    const h = makeHandle(answering(async () => ({ form: "signed" })).host);
    await makeReply(h.handle)("go", []);
    expect(passed!.cutItems?.thinking).toBeFalsy();
    expect(h.session().toolResultCut!.unit).toBeUndefined();
    expect(h.session().toolResultCut!.count).toBe(0);
  });

  it("no switch decides it: the connection is asked with the reply's purpose, and the turn carries no switch", async () => {
    const { host, asked } = answering(async () => ({ form: "none" }));
    const h = makeHandle(host);
    await makeReply(h.handle)("go", []);
    expect(asked).toEqual([["c", "m", "llama", { kind: "reply", round: 0 }]]);
    expect(passed!).not.toHaveProperty("sendThinkingBack");
  });

  it("no answer never adds items: a host without the member, or one that fails, counts results alone", async () => {
    const without = makeHandle({ ...testHost, thinkingBack: undefined });
    await makeReply(without.handle)("go", []);
    expect(passed!.cutItems?.thinking).toBeFalsy();
    expect(without.session().toolResultCut!.unit).toBeUndefined();
    const failing = makeHandle(answering(async () => Promise.reject(new Error("down"))).host);
    await makeReply(failing.handle)("go", []);
    expect(passed!.cutItems?.thinking).toBeFalsy();
    expect(failing.session().toolResultCut!.unit).toBeUndefined();
  });
});
