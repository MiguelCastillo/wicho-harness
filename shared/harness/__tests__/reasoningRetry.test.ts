// A round that ends its reasoning with no tool call and no text is no end of
// the reply: the request is sent again once, without that reasoning and with
// a note; the round stays in the chat where it streamed. A retry that brings a
// tool call or text resets it; two such endings in a row fail the reply.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";
import type { ChatMessage } from "../../types/index";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn, REASONING_RETRY_NOTE, REASONING_ENDED_ERROR } from "../agent";

const THOUGHT = "Long reasoning that ended with nothing.";
const thought = async (_req: any, onDelta: any) => {
  onDelta({ reasoning: THOUGHT });
  return { toolCalls: [], usage: undefined, stopReason: "stop" };
};
const said = (text: string) => async (_req: any, onDelta: any) => {
  onDelta({ content: text });
  return { toolCalls: [], usage: undefined };
};
const read = { toolCalls: [{ id: "r1", name: "read_file", arguments: '{"path":"a.ts"}' }], usage: undefined };

function setup(planStep?: string) {
  const failed: (string | null)[] = [];
  const errors: (string | null)[] = [];
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError: (e) => errors.push(e), setFailed: (e) => failed.push(e), setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true,
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
    planAnchor: null, planContext: null, planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: !planStep, ...(planStep ? { planStep } : {}),
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/w", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "Write the solver",
  };
  return { config, cb: cb as RunTurnCallbacks, failed, errors };
}

const sentAt = (i: number): ChatMessage[] => mockStream.mock.calls[i][0].messages;

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset().mockResolvedValue({ result: "file text" });
});

describe("a round that ended its reasoning without a tool call or a reply", () => {
  it.each([undefined, "s1"])("is asked again once, without its reasoning and with the note (plan step: %s)", async (step) => {
    mockStream.mockImplementationOnce(thought).mockImplementation(said("Wrote it."));
    const t = setup(step);
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(2);
    expect(r.ok).toBe(true);
    const retry = sentAt(1);
    expect(JSON.stringify(retry)).not.toContain(THOUGHT);
    expect(retry.some((m) => m.endedEmpty)).toBe(false);
    // Marked as the app's note, so the page draws it as one line and never as the user's message.
    expect(retry.at(-1)).toMatchObject({ role: "user", content: REASONING_RETRY_NOTE, retryNote: true });
    // The cut-off reasoning stays in the chat where it streamed, never sent.
    const kept = r.messages.find((m) => m.endedEmpty)!;
    expect(kept).toMatchObject({ role: "assistant", reasoning: THOUGHT });
    expect(r.messages.indexOf(kept)).toBe(r.messages.findIndex((m) => m.content === REASONING_RETRY_NOTE) - 1);
    expect(r.messages.at(-1)).toMatchObject({ role: "assistant", content: "Wrote it." });
  });

  it("is not asked again a second time: the reply fails, and both rounds stay in the chat", async () => {
    mockStream.mockImplementation(thought);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(2);
    expect(r.ok).toBe(false);
    expect(r.error).toBe(REASONING_ENDED_ERROR);
    expect(r.messages.filter((m) => m.endedEmpty)).toHaveLength(2);
    expect(r.messages.filter((m) => m.content === REASONING_RETRY_NOTE)).toHaveLength(1);
  });

  // A regular chat shows it as the run's error, a banner the user dismisses
  // (chatErrors.ts mirrorRun), not as a failed reply with Resend.
  it.each([
    ["thinking alone", thought],
    ["nothing at all", async () => { throw new Error("The model sent nothing"); }],
  ])("a second ending (%s) is the run's error, not a failed reply", async (_what, round) => {
    mockStream.mockImplementation(round);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(2);
    expect(r.ok).toBe(false);
    expect(r.error).toBe(REASONING_ENDED_ERROR);
    expect(t.errors.at(-1)).toBe(REASONING_ENDED_ERROR);
    expect(t.failed.filter(Boolean)).toEqual([]);
  });

  it("is asked again after each retry that worked: only two endings in a row fail the reply", async () => {
    // Ends on reasoning, the retry reads a file (it worked), ends on
    // reasoning again (asked again), and once more right after: that fails.
    mockStream.mockImplementationOnce(thought).mockResolvedValueOnce(read).mockImplementation(thought);
    const t = setup("s1");
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(4);
    expect(r.ok).toBe(false);
    expect(r.error).toContain(REASONING_ENDED_ERROR);
    expect(r.messages.filter((m) => m.retryNote)).toHaveLength(2);
  });

  it("a round that ends in text, or with a tool call, is not asked again", async () => {
    mockStream.mockResolvedValueOnce(read).mockImplementation(said("Done."));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(2);
    expect(r.ok).toBe(true);
    expect(r.messages.some((m) => m.content === REASONING_RETRY_NOTE || m.endedEmpty)).toBe(false);
  });
});
