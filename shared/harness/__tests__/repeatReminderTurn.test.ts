// Repeat-loop reminders inside the turn loop: a re-read of a file the model can
// still see, and an exact repeated call, get a note with their result that
// asks why. A hit counts once the model's next text is read (no "Reason:"
// line: counted), so the check-in after the third comes one round later. A
// read the request left out is forgotten.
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
import { WHY_AGAIN } from "../violations";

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
  it(`asks why on each reread, and checks in once the ${FEEDBACK_NOTE_HITS + 1}th is counted`, async () => {
    model([read(1), read(2), read(3), read(4), read(5), read(6)]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);

    expect(resultOf(r.messages, "r1")).not.toContain("Note:");
    expect(resultOf(r.messages, "r2")).toBe(`contents of ${read(2).arguments}\n\nNote: you read /w/a.ts 1 call ago and it hasn't changed since. ${WHY_AGAIN}`);
    expect(resultOf(r.messages, "r3")).toContain("Note: you read /w/a.ts 1 call ago");
    // The third reread still asks why; it counts when the next reply is read,
    // so the check-in follows the round after it.
    expect(resultOf(r.messages, "r4")).toContain(WHY_AGAIN);
    const checkIn = r.messages.findIndex((m) => m.checkIn);
    expect(checkIn).toBeGreaterThan(-1);
    expect(r.messages[checkIn - 1]).toMatchObject({ role: "tool", toolCallId: "r5" });
    // The answering round's call is refused, as built.
    expect(resultOf(r.messages, "r6")).toBe(`Error: ${CHECKIN_REFUSAL}`);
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

  it("asks why on a repeated call that isn't a read", async () => {
    const grep = (id: string): ToolCall => ({ id, name: "grep", arguments: JSON.stringify({ pattern: "x", path: "/w" }) });
    model([grep("g1"), grep("g2"), grep("g3")]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(resultOf(r.messages, "g1")).not.toContain("Note:");
    expect(resultOf(r.messages, "g2")).toBe(`contents of ${grep("g2").arguments}\n\nNote: this exact call already ran, with nothing changed on disk since. ${WHY_AGAIN}`);
    // The third is the repeat guard's refusal.
    expect(resultOf(r.messages, "g3")).toMatch(/^Error:/);
  });

  it("neither asks nor refuses when the earlier result was cut off, empty or failed", async () => {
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
        expect(resultOf(r.messages, id)).not.toContain(WHY_AGAIN);
        expect(resultOf(r.messages, id)).not.toMatch(/already ran \d+ times/);
      }
      // A failure that comes back is the same-failure signal (its own
      // feedback), never a same-call; the others bring no feedback at all.
      if (earlier.startsWith("Error:")) expect(resultOf(r.messages, "g2")).toContain("failed with the same output");
      else expect(r.messages.some((m) => m.checkIn)).toBe(false);
    }
  });

  it("doesn't count a repeat the model's next text gives a reason for", async () => {
    for (const reason of ["Reason: checking something after the run", "Reason: a different part", "Reason: it was cut off"]) {
      const calls = [read(1), read(2), read(3), read(4), read(5), read(6), read(7)];
      let i = 0;
      mockStream.mockReset();
      mockStream.mockImplementation(async (_req: any, onDelta: (d: { content?: string }) => void) => {
        const next = calls[i++];
        if (next) {
          if (i > 1) onDelta({ content: reason });
          return { toolCalls: [next], usage: undefined };
        }
        onDelta({ content: `${reason}\ndone` });
        return { toolCalls: [], usage: undefined };
      });
      const t = setup();
      const r = await runTurn(t.config, t.cb);
      // Each reread still asks, but none counts, so no check-in comes.
      for (let n = 2; n <= 7; n++) expect(resultOf(r.messages, `r${n}`)).toContain(WHY_AGAIN);
      expect(r.messages.some((m) => m.checkIn)).toBe(false);
    }
  });
});
