// A replay of the looping plan step's repeat patterns, with made-up calls: the
// same two files read again with mostly overlapping ranges, exact repeated
// calls, and edit-then-read pairs. Each kind of repeat-loop violation
// (violations.ts) gets its reminder on the first FEEDBACK_NOTE_HITS, a
// check-in after the round of the next (a hit counts at once); no answer to a
// check-in ends the reply. A healthy run (new files, reads after an edit,
// reads after the results window dropped the earlier result) gets neither.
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

function setup() {
  const setError = vi.fn();
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true, attach: () => {}, setWorkingDir: () => {},
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
    planAnchor: null, planContext: null, planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [{ type: "function", function: { name: "read_file" } }],
    toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/w", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "go",
  };
  return { config, cb: cb as RunTurnCallbacks, setError };
}

const A = "/w/src/a.ts";
const B = "/w/src/b.ts";
// A file read once only: never a repeat, a round for a counted hit's check-in.
const NEW = "/w/src/new.ts";
// A file longer than the read tool's 2000-line limit, and one whose read is
// cut for length.
const BIG = "/w/src/big.ts";
const LONG = "/w/src/long.ts";
const read = (id: string, path: string, start: number, end: number): ToolCall => ({
  id, name: "read_file", arguments: JSON.stringify({ path, start_line: start, max_lines: end - start + 1 }),
});
const readAll = (id: string, path: string): ToolCall => ({ id, name: "read_file", arguments: JSON.stringify({ path }) });

// A read_file result in the read tool's own shape (backend/tools/disk.ts):
// "<file> (lines S-E of T)", the lines, and "… (N more lines; continue with
// start_line=E+1)" whenever E < T, even for a range the model asked for.
// Files are 300 lines, BIG 5000; LONG comes back cut at 500 characters.
// `pad` is an extra line among the lines, to make the result heavy.
function shaped(call: ToolCall, pad = ""): string {
  const { path, start_line, max_lines } = JSON.parse(call.arguments) as { path: string; start_line?: number; max_lines?: number };
  const total = path === BIG ? 5000 : 300;
  const start = Math.max(1, start_line ?? 1);
  const end = Math.min(total, start + Math.min(2000, max_lines ?? 2000) - 1);
  const lines = Array.from({ length: end - start + 1 }, (_, i) => `line ${start + i}`).join("\n");
  const more = end < total ? `\n… (${total - end} more lines; continue with start_line=${end + 1})` : "";
  const result = `${path} (lines ${start}-${end} of ${total})\n${lines}${pad ? `\n${pad}` : ""}${more}`;
  return path === LONG ? `${result.slice(0, 500)}\n… (output cut at 500 characters)` : result;
}
const grep = (id: string): ToolCall => ({ id, name: "grep", arguments: JSON.stringify({ pattern: "callKey", path: "/w/src" }) });
const edit = (id: string, path: string): ToolCall => ({ id, name: "edit_file", arguments: JSON.stringify({ path, old_text: "a", new_text: "b" }) });

// The model makes one call per round, from `calls`, then answers in text. A
// check-in is answered in text only, with "STATUS: on track".
function model(calls: ToolCall[]) {
  let i = 0;
  mockStream.mockImplementation(async (req: any, onDelta: (d: { content?: string }) => void) => {
    const last = req.messages.at(-1);
    if (last?.checkIn && last.content.startsWith("Check-in:")) {
      onDelta({ content: "STATUS: on track\nStill narrowing it down." });
      return { toolCalls: [], usage: undefined };
    }
    const next = calls[i++];
    if (next) return { toolCalls: [next], usage: undefined };
    onDelta({ content: "done" });
    return { toolCalls: [], usage: undefined };
  });
}

const resultOf = (messages: ChatMessage[], id: string) => messages.find((m) => m.role === "tool" && m.toolCallId === id)!.content;
const checkInsOf = (messages: ChatMessage[]) => messages.flatMap((m, i) => (m.checkIn && m.content.startsWith("Check-in:") ? [i] : []));
const indexOf = (messages: ChatMessage[], id: string) => messages.findIndex((m) => m.role === "tool" && m.toolCallId === id);

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
  mockRunTool.mockImplementation(async (call: ToolCall) => ({ result: call.name === "read_file" ? shaped(call) : `contents of ${call.arguments}` }));
});

describe("the looping step's repeat patterns, replayed", () => {
  it(`rereads of two files with mostly overlapping ranges: reminders on ${FEEDBACK_NOTE_HITS}, a check-in on the next`, async () => {
    model([read("a1", A, 1, 80), read("b1", B, 1, 60), read("a2", A, 20, 100), read("b2", B, 10, 70), read("a3", A, 1, 120), read("n1", NEW, 1, 10)]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);

    expect(resultOf(r.messages, "a1")).not.toContain("Note:");
    expect(resultOf(r.messages, "b1")).not.toContain("Note:");
    expect(resultOf(r.messages, "a2")).toBe(`${shaped(read("a2", A, 20, 100))}\n\nNote: you read lines 1-80 of ${A} 2 calls ago and it hasn't changed since.`);
    expect(resultOf(r.messages, "b2")).toContain(`Note: you read lines 1-60 of ${B} 2 calls ago and it hasn't changed since.`);
    // The third counts at once: no note, the check-in follows its round, and only once.
    expect(resultOf(r.messages, "a3")).not.toContain("Note:");
    expect(checkInsOf(r.messages)).toEqual([indexOf(r.messages, "a3") + 1]);
    expect(r.ok).toBe(true);
  });

  it("exact repeated calls: the first repeat gets a note, the repeat guard refuses the next, a check-in on the third", async () => {
    model([grep("g1"), grep("g2"), grep("g3"), grep("g4"), read("n1", NEW, 1, 10)]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);

    expect(resultOf(r.messages, "g1")).not.toContain("Note:");
    expect(resultOf(r.messages, "g2")).toBe(`contents of ${grep("g2").arguments}\n\nNote: this exact call already ran, with nothing changed on disk since.`);
    expect(resultOf(r.messages, "g3")).toMatch(/^Error:/);
    expect(resultOf(r.messages, "g4")).toMatch(/^Error:/);
    // The third counts at once: the check-in follows its round.
    expect(checkInsOf(r.messages)).toEqual([indexOf(r.messages, "g4") + 1]);
  });

  it("a mixed run counts each kind on its own, and an edit-then-read pair is not a repeat", async () => {
    model([
      read("r1", A, 1, 80),
      edit("e1", A),
      read("r2", A, 1, 80), // after the edit: new
      read("r3", A, 1, 80), // exact repeat: a reread (1), not a same-call
      grep("g1"),
      grep("g2"), // same-call (1)
      read("r4", B, 1, 50),
      read("r5", B, 20, 70), // reread (2)
      grep("g3"), // same-call (2): the repeat guard refuses it
      read("r6", A, 20, 100), // reread (3): counted at once, then the check-in
      read("n1", NEW, 1, 10),
    ]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);

    for (const id of ["r1", "e1", "r2", "r4", "g1"]) expect(resultOf(r.messages, id)).not.toContain("Note:");
    expect(resultOf(r.messages, "r3")).toContain(`Note: you read lines 1-80 of ${A} 1 call ago`);
    expect(resultOf(r.messages, "g2")).toContain(`Note: this exact call already ran`);
    expect(resultOf(r.messages, "r5")).toContain(`Note: you read lines 1-50 of ${B} 1 call ago`);
    expect(resultOf(r.messages, "g3")).toMatch(/^Error:/);
    // Two of each kind is still only reminders; the third reread is the
    // check-in, with no note of its own.
    expect(resultOf(r.messages, "r6")).not.toContain("Note:");
    expect(checkInsOf(r.messages)).toEqual([indexOf(r.messages, "r6") + 1]);
  });

  it("goes on when the model says 'on track' at two check-ins in a row while it keeps rereading: a check-in never stops", async () => {
    model([
      read("r1", A, 1, 80), read("r2", A, 20, 100), read("r3", A, 50, 120), read("r4", A, 1, 40),
      // After the first check-in the counts start again.
      read("r5", A, 30, 90), read("r6", A, 60, 160), read("r7", A, 1, 200),
      // After the second, two more rereads: notes only.
      read("r8", A, 1, 10), read("r9", A, 5, 15),
      read("n1", NEW, 1, 10),
    ]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);

    // The first two rereads after each check-in get a note; the third brings the check-in.
    for (const id of ["r2", "r3", "r5", "r6", "r8", "r9"]) expect(resultOf(r.messages, id)).toContain("Note: you read");
    for (const id of ["r4", "r7"]) expect(resultOf(r.messages, id)).not.toContain("Note:");
    // Two check-ins, both answered "on track", and neither ends the reply.
    expect(checkInsOf(r.messages)).toHaveLength(2);
    expect(r.ok).toBe(true);
    expect(t.setError.mock.calls.filter(([e]) => e)).toEqual([]);
    expect(r.messages.some((m) => m.role === "tool" && m.toolCallId === "n1")).toBe(true);
  });

  it("a healthy run gets no reminders and no check-in: new files, reads after edits, reads after dropped results", async () => {
    // Big results, so the turn's own results get heavy and the oldest are
    // left out of the request (toolResults.ts): reading those again is fine.
    mockRunTool.mockImplementation(async (call: ToolCall) => ({
      result: call.name === "read_file" ? shaped(call, "x".repeat(48_000)) : "Edited.",
    }));
    model([
      read("n1", "/w/src/one.ts", 1, 80),
      read("n2", "/w/src/two.ts", 1, 80),
      read("n3", "/w/src/three.ts", 1, 80),
      // The newest three are always kept (the floor): a fourth lets the first go.
      read("n4", "/w/src/four.ts", 1, 80),
      // The first two results are left out of this request: not rereads.
      read("d1", "/w/src/one.ts", 1, 80),
      read("d2", "/w/src/two.ts", 20, 100),
      // Edit-then-read pairs, again and again.
      edit("e1", A), read("x1", A, 1, 80),
      edit("e2", A), read("x2", A, 40, 120),
      edit("e3", A), read("x3", A, 1, 80),
      edit("e4", B), read("x4", B, 1, 60),
    ]);
    // A 40,000 window: its start line (24,000) is passed by the third read.
    const t = setup();
    t.config.contextSize = 40_000;
    const r = await runTurn(t.config, t.cb);

    const results = r.messages.filter((m) => m.role === "tool");
    expect(results).toHaveLength(14);
    for (const m of results) {
      expect(m.content).not.toContain("Note:");
      expect(m.content).not.toMatch(/^Error:/);
    }
    expect(checkInsOf(r.messages)).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("distinct sections of one file are no rereads and bring no check-in; the same range twice is one (chat cdc75323)", async () => {
    model([
      read("s1", BIG, 260, 340), read("s2", BIG, 640, 700), read("s3", BIG, 800, 870), read("s4", BIG, 1, 120),
      read("s5", BIG, 100, 280), // touches 1-120 by 21 of 181 lines: new
      read("s6", BIG, 100, 280), // the same range again: a reread
      read("n1", NEW, 1, 10),
    ]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);

    for (const id of ["s1", "s2", "s3", "s4", "s5", "n1"]) expect(resultOf(r.messages, id)).not.toContain("Note:");
    expect(resultOf(r.messages, "s6")).toContain(`Note: you read lines 100-280 of ${BIG} 1 call ago and it hasn't changed since.`);
    expect(checkInsOf(r.messages)).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("a clean run's rereads count only when recent: notes 1, 3 and 13 calls on, none 40 and 44 on, no check-in (chat 6cef571c)", async () => {
    // Reads of files read once only, to space the rereads out: `n` of them,
    // numbered from `from`.
    const others = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => read(`f${from + i}`, `/w/src/f${from + i}.ts`, 1, 10));
    model([
      read("a1", A, 40, 120), // call 1
      read("a2", A, 60, 140), // call 2: 1 call on from a1, a reread (1)
      read("b1", B, 1, 80), // call 3
      ...others(4, 2), // calls 4-5
      read("b2", B, 10, 90), // call 6: 3 calls on from b1, a reread (2)
      ...others(7, 3), // calls 7-9
      read("a3", A, 200, 280), // call 10: lines not read before
      ...others(11, 12), // calls 11-22: 16 calls with no hit since call 6
      read("a4", A, 210, 290), // call 23: 13 calls on from a3, a reread (1 again)
      ...others(24, 18), // calls 24-41
      read("a5", A, 41, 120), // call 42: 40 calls on from a2, too old to count
      ...others(43, 7), // calls 43-49
      read("b3", B, 5, 85), // call 50: 44 calls on from b2, too old to count
    ]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);

    expect(resultOf(r.messages, "a2")).toBe(`${shaped(read("a2", A, 60, 140))}\n\nNote: you read lines 40-120 of ${A} 1 call ago and it hasn't changed since.`);
    expect(resultOf(r.messages, "b2")).toBe(`${shaped(read("b2", B, 10, 90))}\n\nNote: you read lines 1-80 of ${B} 3 calls ago and it hasn't changed since.`);
    expect(resultOf(r.messages, "a4")).toBe(`${shaped(read("a4", A, 210, 290))}\n\nNote: you read lines 200-280 of ${A} 13 calls ago and it hasn't changed since.`);
    for (const id of ["a1", "b1", "a3", "a5", "b3"]) expect(resultOf(r.messages, id)).not.toContain("Note:");
    // The notes state the fact only: no request for a reason.
    for (const m of r.messages) expect(m.content).not.toContain("Reason:");
    expect(r.messages.filter((m) => m.role === "tool")).toHaveLength(50);
    expect(checkInsOf(r.messages)).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("the same reads with small results are rereads: nothing was dropped", async () => {
    model([read("n1", "/w/src/one.ts", 1, 80), read("n2", "/w/src/two.ts", 1, 80), read("n3", "/w/src/three.ts", 1, 80), read("d1", "/w/src/one.ts", 1, 80)]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(resultOf(r.messages, "d1")).toContain("Note: you read lines 1-80 of /w/src/one.ts 3 calls ago");
  });

  it("reads cut at the 2000-line limit or for length are not rereads, nor are repeats of them, and the repeat guard lets them through", async () => {
    model([
      readAll("b1", BIG), // lines 1-2000 of 5000: cut by the limit
      read("b2", BIG, 1500, 1600),
      readAll("l1", LONG), // cut at 500 characters
      readAll("l2", LONG),
      readAll("l3", LONG),
      read("n1", NEW, 1, 10),
    ]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);

    expect(resultOf(r.messages, "b1")).toContain(`${BIG} (lines 1-2000 of 5000)`);
    expect(resultOf(r.messages, "l1")).toContain("(output cut at 500 characters)");
    for (const id of ["b1", "b2", "l1", "l2", "l3", "n1"]) {
      expect(resultOf(r.messages, id)).not.toContain("Note:");
      expect(resultOf(r.messages, id)).not.toMatch(/^Error:/);
    }
    expect(checkInsOf(r.messages)).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("repeats of a read capped at the limit are not rereads either", async () => {
    model([readAll("b1", BIG), readAll("b2", BIG), readAll("b3", BIG), read("n1", NEW, 1, 10)]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    for (const id of ["b1", "b2", "b3"]) {
      expect(resultOf(r.messages, id)).not.toContain("Note:");
      expect(resultOf(r.messages, id)).not.toMatch(/^Error:/);
    }
    expect(checkInsOf(r.messages)).toEqual([]);
  });
});
