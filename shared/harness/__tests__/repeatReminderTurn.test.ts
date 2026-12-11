// Repeat-loop reminders inside the turn loop: a re-read of a file the model can
// still see, and an exact repeated call, get a note with their result that
// states the fact. A hit counts at once, so the check-in follows the round of
// the third. A read the request left out is forgotten.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";
import type { ChatMessage, ToolCall } from "../../types/index";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../agent";
import { FEEDBACK_NOTE_HITS } from "../progress";
import { CHECKIN_REFUSAL } from "../checkIn";

function setup(patch: Partial<RunTurnConfig> = {}) {
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true, attach: () => {}, setWorkingDir: () => {},
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
    planAnchor: null, planContext: null, planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [{ type: "function", function: { name: "read_file" } }],
    toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/w", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "go",
    ...patch,
  };
  return { config, cb: cb as RunTurnCallbacks };
}

const read = (i: number): ToolCall => ({ id: `r${i}`, name: "read_file", arguments: JSON.stringify({ path: "/w/a.ts", start_line: i * 10 }) });

// The model makes one call per round, from `calls`, then answers in text. The
// round after a check-in answers it, with its status.
function model(calls: ToolCall[]) {
  let i = 0;
  mockStream.mockImplementation(async (req: any, onDelta: (d: { content?: string }) => void) => {
    if (req.messages.at(-1)?.checkIn) onDelta({ content: "STATUS: on track" });
    const next = calls[i++];
    if (next) return { toolCalls: [next], usage: undefined };
    onDelta({ content: "done" });
    return { toolCalls: [], usage: undefined };
  });
}

const resultOf = (messages: ChatMessage[], id: string) => messages.find((m) => m.role === "tool" && m.toolCallId === id)!.content;

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
  mockRunTool.mockImplementation(async (call: ToolCall) => ({ result: `contents of ${call.arguments}` }));
});

describe("repeat-loop reminders in a turn", () => {
  it(`notes the first ${FEEDBACK_NOTE_HITS} rereads with the fact only, and checks in after the round of the next`, async () => {
    model([read(1), read(2), read(3), read(4), read(5)]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);

    expect(resultOf(r.messages, "r1")).not.toContain("Note:");
    expect(resultOf(r.messages, "r2")).toBe(`contents of ${read(2).arguments}\n\nNote: you read /w/a.ts 1 call ago and it hasn't changed since.`);
    expect(resultOf(r.messages, "r3")).toContain("Note: you read /w/a.ts 1 call ago");
    // The third reread counts at once: no note, and the check-in follows its round.
    expect(resultOf(r.messages, "r4")).not.toContain("Note:");
    const checkIn = r.messages.findIndex((m) => m.checkIn);
    expect(checkIn).toBeGreaterThan(-1);
    expect(r.messages[checkIn - 1]).toMatchObject({ role: "tool", toolCallId: "r4" });
    // The answering round's call is refused, as built.
    expect(resultOf(r.messages, "r5")).toBe(`Error: ${CHECKIN_REFUSAL}`);
  });

  it("doesn't remind about a read the request left out", async () => {
    model([read(1), read(2), read(3)]);
    // The turn's requests leave out its oldest result: the first read.
    const t = setup({ clearCount: 1 });
    const r = await runTurn(t.config, t.cb);
    expect(resultOf(r.messages, "r2")).not.toContain("Note:");
    // The second read is still seen, so the third is a reread.
    expect(resultOf(r.messages, "r3")).toContain("Note: you read /w/a.ts 1 call ago");
  });

  it("notes a repeated call that isn't a read", async () => {
    const grep = (id: string): ToolCall => ({ id, name: "grep", arguments: JSON.stringify({ pattern: "x", path: "/w" }) });
    model([grep("g1"), grep("g2"), grep("g3")]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(resultOf(r.messages, "g1")).not.toContain("Note:");
    expect(resultOf(r.messages, "g2")).toBe(`contents of ${grep("g2").arguments}\n\nNote: this exact call already ran, with nothing changed on disk since.`);
    // The third is the repeat guard's refusal.
    expect(resultOf(r.messages, "g3")).toMatch(/^Error:/);
  });

  it("neither notes nor refuses when the earlier result was cut off, empty or failed", async () => {
    for (const earlier of ["a:1\n… (output cut)", "", "Error: timed out"]) {
      mockRunTool.mockReset();
      mockRunTool.mockResolvedValue({ result: earlier });
      const grep = (id: string): ToolCall => ({ id, name: "grep", arguments: JSON.stringify({ pattern: "x", path: "/w" }) });
      model([grep("g1"), grep("g2"), grep("g3"), grep("g4")]);
      const t = setup();
      const r = await runTurn(t.config, t.cb);
      // Every call ran: the repeat guard refuses only a repeat of a whole result.
      expect(mockRunTool).toHaveBeenCalledTimes(4);
      for (const id of ["g2", "g3", "g4"]) {
        expect(resultOf(r.messages, id)).not.toContain("this exact call already ran, with nothing changed");
        expect(resultOf(r.messages, id)).not.toMatch(/already ran \d+ times/);
      }
      // A failure that comes back is the same-failure signal (its own
      // feedback), never a same-call; the others bring no feedback at all.
      if (earlier.startsWith("Error:")) expect(resultOf(r.messages, "g2")).toContain("failed with the same output");
      else expect(r.messages.some((m) => m.checkIn)).toBe(false);
    }
  });
});
