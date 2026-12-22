import { beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../agent";

// A Claude reply whose shown text came from a thinking block, not a text block
// (Anthropic's thinking docs: a narration block is the text the user sees).
// The signed blocks must still be saved on the reply so the next request can
// send them back complete and unmodified.

const NOTE_SIGNATURE = "narration-sig";
const THINKING_SIGNATURE = "thinking-sig";
const blocks = [
  { type: "thinking" as const, thinking: "Let me read it.", signature: NOTE_SIGNATURE },
  { type: "thinking" as const, thinking: "", signature: THINKING_SIGNATURE },
];

function setup() {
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
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "claude-opus-5-5", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [{ role: "user", content: "earlier" }],
    forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "And now?",
  };
  return { config, cb: cb as RunTurnCallbacks };
}

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset().mockResolvedValue({ result: "file text" });
});

describe("a reply with no text and no tool calls, only signed thinking blocks", () => {
  it("keeps the blocks on the saved message", async () => {
    mockStream.mockImplementation(async (_req: any, onDelta: any) => {
      onDelta({ reasoning: "Let me read it." });
      return { toolCalls: [], usage: undefined, blocks };
    });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const reply = r.messages.at(-1)!;
    expect(reply.role).toBe("assistant");
    expect(reply.blocks).toEqual(blocks);
  });

  it("saves that the shown text was a note, so the next request can send it", async () => {
    mockStream.mockImplementation(async (_req: any, onDelta: any) => {
      onDelta({ reasoning: "Let me read it." });
      return { toolCalls: [], usage: undefined, blocks, fromNote: true };
    });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.messages.at(-1)).toMatchObject({ fromNote: true, blocks });
  });

  it("marks nothing on a reply that wrote a text block of its own", async () => {
    mockStream.mockImplementation(async (_req: any, onDelta: any) => {
      onDelta({ content: "Reading it." });
      return { toolCalls: [], usage: undefined, blocks };
    });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.messages.at(-1)).not.toHaveProperty("fromNote");
  });

  // A note is a progress message the model wrote to say what it's about to do,
  // not internal thinking. The Messages wire marks these with fromNote.
  it("still shows a note as the reply's content", async () => {
    mockStream.mockImplementation(async (_req: any, onDelta: any) => {
      onDelta({ reasoning: "Let me read it." });
      return { toolCalls: [], usage: undefined, blocks, fromNote: true };
    });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.messages.at(-1)).toMatchObject({ role: "assistant", content: "Let me read it." });
  });
});