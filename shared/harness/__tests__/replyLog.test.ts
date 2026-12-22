import { beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../agent";

// A saved assistant reply keeps what its request said about it: the proxy's
// request id, why it stopped, the tokens it wrote and whether the model was
// asked to think. That is what lets a long or runaway reply be traced from
// the chat to the server log line (see ReplyLog in shared/types/chat.ts).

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
    connectorId: "c", kind: "llama", model: "unsloth/Qwen4-35B-A3B-GGUF:Q4_K_XL", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [{ role: "user", content: "earlier" }],
    forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "And now?",
    ...config,
  };
  return { config: full, cb: cb as RunTurnCallbacks };
}

const usage = (outputTokens: number) => ({ contextTokens: 100 + outputTokens, outputTokens, inputTokens: 100 });

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset().mockResolvedValue({ result: "file text" });
});

describe("the facts of a reply's request, saved on the reply", () => {
  it("keeps the request id, stop reason, output tokens and thinking on a normal reply", async () => {
    mockStream.mockImplementation(async (_req: any, onDelta: any) => {
      onDelta({ reasoning: "Thinking.", content: "Done." });
      return { toolCalls: [], usage: usage(42), requestId: "mx4x6at7on", stopReason: "end_turn", thinking: true };
    });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "Done.",
      replyLog: { requestId: "mx4x6at7on", stopReason: "end_turn", outputTokens: 42, thinking: true },
    });
  });

  it("keeps max_tokens when the reply was cut at the token limit", async () => {
    mockStream.mockImplementation(async (_req: any, onDelta: any) => {
      onDelta({ content: "Half a sent" });
      return { toolCalls: [], usage: usage(32768), requestId: "cut1", stopReason: "max_tokens", thinking: false };
    });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.messages.at(-1)?.replyLog).toEqual({ requestId: "cut1", stopReason: "max_tokens", outputTokens: 32768, thinking: false });
  });

  it("keeps thinking off on a plan step's reply, and tags it with the step", async () => {
    mockStream.mockImplementation(async (_req: any, onDelta: any) => {
      onDelta({ content: "Step done." });
      return { toolCalls: [], usage: usage(7), requestId: "step1", stopReason: "stop", thinking: false };
    });
    const t = setup({ planStep: "s1" });
    const r = await runTurn(t.config, t.cb);
    const reply = r.messages.at(-1)!;
    expect(reply.planStep).toBe("s1");
    expect(reply.replyLog).toEqual({ requestId: "step1", stopReason: "stop", outputTokens: 7, thinking: false });
  });

  it("keeps the facts of every round, tool rounds included", async () => {
    mockStream
      .mockImplementationOnce(async () => ({
        toolCalls: [{ id: "k1", name: "read_file", arguments: "{}" }],
        usage: usage(5),
        requestId: "r0",
        stopReason: "tool_use",
        thinking: true,
      }))
      .mockImplementationOnce(async (_req: any, onDelta: any) => {
        onDelta({ content: "Read it." });
        return { toolCalls: [], usage: usage(9), requestId: "r1", stopReason: "end_turn", thinking: false };
      });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const replies = r.messages.filter((m) => m.role === "assistant");
    expect(replies.map((m) => m.replyLog)).toEqual([
      { requestId: "r0", stopReason: "tool_use", outputTokens: 5, thinking: true },
      { requestId: "r1", stopReason: "end_turn", outputTokens: 9, thinking: false },
    ]);
  });

  it("keeps the effort sent and how many earlier turns went with their thinking", async () => {
    mockStream.mockImplementation(async (_req: any, onDelta: any) => {
      onDelta({ reasoning: "Hmm.", content: "Done." });
      return { toolCalls: [], usage: usage(12), requestId: "e1", stopReason: "stop", thinking: true, effort: "medium", thinkingBack: 2 };
    });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.messages.at(-1)?.replyLog).toEqual({
      requestId: "e1", stopReason: "stop", outputTokens: 12, thinking: true, effort: "medium", thinkingBack: 2,
    });
  });

  it("saves thinkingBack 0 and leaves effort out when the request sent none", async () => {
    mockStream.mockImplementation(async (_req: any, onDelta: any) => {
      onDelta({ content: "Done." });
      return { toolCalls: [], usage: usage(3), requestId: "e0", stopReason: "stop", thinking: true, thinkingBack: 0 };
    });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const log = r.messages.at(-1)?.replyLog;
    expect(log).toEqual({ requestId: "e0", stopReason: "stop", outputTokens: 3, thinking: true, thinkingBack: 0 });
    expect(log).not.toHaveProperty("effort");
  });

  it("saves how many calls read back dropped thinking, 0 included", async () => {
    mockStream
      .mockImplementationOnce(async () => ({
        toolCalls: [{ id: "t1", name: "read_thinking", arguments: '{"id":"th-0000000000000000"}' }],
        usage: usage(6),
        requestId: "rb1",
        stopReason: "tool_use",
        thinking: true,
        thinkingReads: 1,
      }))
      .mockImplementationOnce(async (_req: any, onDelta: any) => {
        onDelta({ content: "Read it." });
        return { toolCalls: [], usage: usage(9), requestId: "rb2", stopReason: "end_turn", thinking: true, thinkingReads: 0 };
      });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const replies = r.messages.filter((m) => m.role === "assistant");
    expect(replies[0].replyLog).toMatchObject({ requestId: "rb1", thinkingReads: 1 });
    expect(replies[1].replyLog).toMatchObject({ requestId: "rb2", thinkingReads: 0 });
  });

  it("leaves both out when the wire didn't record them, and keeps an old message's record as it was", async () => {
    const old = {
      role: "assistant" as const,
      content: "Earlier answer.",
      replyLog: { requestId: "old1", stopReason: "end_turn", outputTokens: 4, thinking: true },
    };
    mockStream.mockImplementation(async (_req: any, onDelta: any) => {
      onDelta({ content: "Hi." });
      return { toolCalls: [], usage: usage(2), requestId: "n1", stopReason: "stop", thinking: false };
    });
    const t = setup({ history: [{ role: "user", content: "earlier" }, old] });
    const r = await runTurn(t.config, t.cb);
    const saved = r.messages.find((m) => m.replyLog?.requestId === "old1");
    expect(saved?.replyLog).toEqual(old.replyLog);
    const log = r.messages.at(-1)?.replyLog;
    expect(log).toEqual({ requestId: "n1", stopReason: "stop", outputTokens: 2, thinking: false });
    expect(log).not.toHaveProperty("effort");
    expect(log).not.toHaveProperty("thinkingBack");
  });

  it("saves nothing when the connection said nothing, so old paths are unchanged", async () => {
    mockStream.mockImplementation(async (_req: any, onDelta: any) => {
      onDelta({ content: "Hi." });
      return { toolCalls: [], usage: undefined };
    });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.messages.at(-1)).not.toHaveProperty("replyLog");
  });
});
