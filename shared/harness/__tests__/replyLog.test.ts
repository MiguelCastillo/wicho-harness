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
    connectorId: "c", model: "unsloth/Qwen4-35B-A3B-GGUF:Q4_K_XL", toolsOn: true, modelOptions: {}, planning: false,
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
