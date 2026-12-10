import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../agent";
import { MAX_OUTLINE_NOTE_CHARS, clearOldToolResults, clearedBy, toolResultStub } from "../toolResults";

// A tool may supply a short outline with its result. The turn loop saves it on
// the tool message as given; the note that replaces a left-out result prints
// it. Nothing here reads what the outline says.

describe("the note that replaces a result", () => {
  it("is the plain note when there is no outline (a chat saved before outlines existed)", () => {
    expect(toolResultStub("read_file", 84_312)).toBe(
      "[Removed to save space: the result of read_file (84312 characters). It is not recoverable here; a new call returns current content, not what was here before.]",
    );
    expect(toolResultStub("read_file", 84_312, undefined)).toBe(toolResultStub("read_file", 84_312));
    expect(toolResultStub("read_file", 84_312, "  ")).toBe(toolResultStub("read_file", 84_312));
  });

  it("carries the outline under the plain note, as given", () => {
    const note = toolResultStub("read_file", 84_312, "First line: // a. Declarations: run (function, line 3)");
    expect(note.startsWith(toolResultStub("read_file", 84_312) + "\n")).toBe(true);
    expect(note).toContain("What it held, in outline: First line: // a. Declarations: run (function, line 3)");
  });

  it("cuts an outline that is far longer than a tool makes", () => {
    const note = toolResultStub("grep", 5_000, "y".repeat(MAX_OUTLINE_NOTE_CHARS + 500));
    expect(note).toContain("y".repeat(MAX_OUTLINE_NOTE_CHARS));
    expect(note).not.toContain("y".repeat(MAX_OUTLINE_NOTE_CHARS + 1));
  });
});

const chat = (outline?: string) => [
  { role: "user", content: "go" },
  { role: "assistant", content: "", toolCalls: [{ id: "a", name: "read_file", arguments: "{}" }] },
  { role: "tool", toolCallId: "a", content: "x".repeat(4_000), ...(outline ? { outline } : {}) },
  { role: "assistant", content: "", toolCalls: [{ id: "b", name: "grep", arguments: "{}" }] },
  { role: "tool", toolCallId: "b", content: "y".repeat(4_000) },
];

describe("clearing old results", () => {
  it("prints each result's own outline and leaves one without it plain", () => {
    const out = clearOldToolResults(chat("outline of a"), 2).filter((m) => m.role === "tool");
    expect(out[0].content).toBe(toolResultStub("read_file", 4_000, "outline of a"));
    expect(out[1].content).toBe(toolResultStub("grep", 4_000));
  });

  it("leaves a chat saved without the field exactly as it was cleared before", () => {
    const out = clearOldToolResults(chat(), 2).filter((m) => m.role === "tool");
    expect(out.map((m) => m.content)).toEqual([toolResultStub("read_file", 4_000), toolResultStub("grep", 4_000)]);
  });

  it("counts the outline in what the note saves only where the note carries it", () => {
    const ms = chat("o".repeat(600));
    const plain = clearedBy(ms, 2, { skipSmall: true });
    const withOutline = clearedBy(ms, 2, { skipSmall: true, outlines: true });
    expect(withOutline.results).toBe(plain.results);
    expect(withOutline.tokens).toBeLessThan(plain.tokens);
    // Claude: Anthropic makes the note, so the figure is the plain one.
    expect(clearedBy(ms, 2, { skipSmall: false })).toEqual(clearedBy(ms, 2, { skipSmall: false, outlines: false }));
  });
});

const call = (id: string, name: string, args: object) => ({ id, name, arguments: JSON.stringify(args) });

function setup() {
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true,
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
  };
  const config: RunTurnConfig = {
    connectorId: "c", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "hi",
  };
  return { config, cb: cb as RunTurnCallbacks };
}

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("a tool's outline in a reply", () => {
  it("is saved on the tool message as the tool gave it", async () => {
    mockRunTool.mockResolvedValue({ result: "file text", outline: "First line: x. Declarations: f (function, line 2)" });
    mockStream.mockResolvedValueOnce({ toolCalls: [call("1", "read_file", { path: "a.ts" })], usage: undefined });
    mockStream.mockResolvedValue({ toolCalls: [], usage: undefined });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const tool = r.messages.find((m: any) => m.role === "tool") as any;
    expect(tool.content).toBe("file text");
    expect(tool.outline).toBe("First line: x. Declarations: f (function, line 2)");
  });

  it("is absent when the tool gave none, so the saved message is as it was", async () => {
    mockRunTool.mockResolvedValue({ result: "plain" });
    mockStream.mockResolvedValueOnce({ toolCalls: [call("1", "list_directory", {})], usage: undefined });
    mockStream.mockResolvedValue({ toolCalls: [], usage: undefined });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const tool = r.messages.find((m: any) => m.role === "tool") as any;
    expect("outline" in tool).toBe(false);
  });

  it("is not saved with an error", async () => {
    mockRunTool.mockResolvedValue({ result: "Error: nope", outline: "should not stay" });
    mockStream.mockResolvedValueOnce({ toolCalls: [call("1", "read_file", { path: "a.ts" })], usage: undefined });
    mockStream.mockResolvedValue({ toolCalls: [], usage: undefined });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const tool = r.messages.find((m: any) => m.role === "tool") as any;
    expect("outline" in tool).toBe(false);
  });
});
