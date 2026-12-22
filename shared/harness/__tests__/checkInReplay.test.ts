// A replay of the loop that made check-ins necessary: a plan step that spent
// ~480 messages adding a debug print, re-running one test and doing it again.
// Built from synthetic calls shaped like that step's (mostly one call a round:
// read a file, edit it, re-run the same test, its output a little different
// each time because of the new print), never from a real session file. The
// check-in must come early and keep coming while the pattern goes on, and no
// answer to it ever stops the reply: a check-in is feedback, not a stop.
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

const ROUNDS = 150;
const TEST = 'npx vitest run backend/__tests__/drainWait.test.ts -t "drain answers"';

function setup() {
  const errors: (string | null)[] = [];
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError: (e) => errors.push(e), setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true, attach: () => {}, setWorkingDir: () => {},
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
    planAnchor: null, planContext: null, planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys",
    toolDefinitions: ["read_file", "edit_file", "write_file", "run_command"].map((name) => ({ type: "function", function: { name } })),
    toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/w", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "go",
  };
  return { config, cb: cb as RunTurnCallbacks, errors };
}

const call = (id: string, name: string, args: Record<string, unknown>): ToolCall => ({ id, name, arguments: JSON.stringify(args) });

// The looping step: two files, each read, given one more debug print and
// followed by the same test, whose output carries the new print and still fails.
function loopingCall(round: number): ToolCall {
  const file = Math.floor(round / 3) % 2 === 0 ? "/w/backend/sessions/runStart.ts" : "/w/backend/sessions/drain.ts";
  const id = `t${round}`;
  switch (round % 3) {
    case 0: return call(id, "read_file", { path: file });
    case 1: return call(id, "edit_file", { path: file, old_text: "// here", new_text: `console.log("dbg ${round}"); // here` });
    default: return call(id, "run_command", { command: TEST });
  }
}

// A healthy run: each cycle writes a new file and its test, runs the test
// (failing), fixes the file and runs it again (passing).
function healthyCall(round: number): ToolCall {
  const n = Math.floor(round / 4);
  const id = `t${round}`;
  switch (round % 4) {
    case 0: return call(id, "write_file", { path: `/w/src/part${n}.ts`, content: `export const part${n} = 0;` });
    case 1: return call(id, "run_command", { command: `npx vitest run src/__tests__/part${n}.test.ts` });
    case 2: return call(id, "edit_file", { path: `/w/src/part${n}.ts`, old_text: "0", new_text: `${n}` });
    default: return call(id, "run_command", { command: `npx vitest run src/__tests__/part${n}.test.ts` });
  }
}

// What a tool returns. The looping test fails every time with the newest print
// in its output; the healthy tests fail once, then pass.
let printed = 0;
const fixed = new Set<string>();
function result(c: ToolCall): string {
  const a = JSON.parse(c.arguments);
  if (c.name === "read_file") return `${a.path}\n1 // file text, ${printed} prints so far`;
  if (c.name === "edit_file") {
    if (String(a.new_text).includes("dbg")) printed++;
    else fixed.add(a.path);
    return `Edited ${a.path}`;
  }
  if (c.name === "write_file") return `Wrote ${a.path}`;
  if (a.command === TEST) {
    const prints = Array.from({ length: printed }, (_, i) => `dbg ${i}`).slice(-3).join("\n");
    return `$ ${a.command}\n${prints}\nFAIL drain answers after the run is parked\n1 failed\n[exit code 1]`;
  }
  const part = /part(\d+)/.exec(a.command)![1];
  return fixed.has(`/w/src/part${part}.ts`)
    ? `$ ${a.command}\n✓ part${part}\n1 passed\n[exit code 0]`
    : `$ ${a.command}\nFAIL part${part}: expected ${part}, got 0\n1 failed\n[exit code 1]`;
}

// A model that does `work(round)` for ROUNDS rounds, then says done, and gives
// `answer` to every check-in. Records the work round each check-in came at.
function scripted(work: (round: number) => ToolCall, answer: string) {
  let round = 0;
  const checkIns: number[] = [];
  mockStream.mockImplementation(async (req: any, onDelta: (d: { content?: string }) => void) => {
    const last: ChatMessage | undefined = req.messages.at(-1);
    if (last?.checkIn && last.content.startsWith("Check-in:")) {
      checkIns.push(round);
      onDelta({ content: answer });
      return { toolCalls: [], usage: undefined };
    }
    if (round < ROUNDS) return { toolCalls: [work(round++)], usage: undefined };
    onDelta({ content: "done" });
    return { toolCalls: [], usage: undefined };
  });
  return { checkIns, rounds: () => round };
}

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
  printed = 0;
  fixed.clear();
  mockRunTool.mockImplementation(async (c: ToolCall) => ({ result: result(c) }));
});

describe("replaying the looping step", () => {
  it("the old stuck signals never fire on it: without a check-in it would run all 150 rounds", async () => {
    const s = scripted(loopingCall, "Changing approach.");
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(t.errors.filter(Boolean)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(s.rounds()).toBe(ROUNDS);
  });

  // Each of the two files is edited once every 6 rounds, each edit followed by
  // the failing test, so edit-churn hits from round 13 and reaches its
  // check-in level by round 20; the same failure coming back may ask sooner.
  // The round timer that used to come is gone: only a sign of a loop asks.
  it("a check-in comes within the first 20 rounds", async () => {
    const s = scripted(loopingCall, "STATUS: changing approach");
    const t = setup();
    await runTurn(t.config, t.cb);
    expect(s.checkIns.length).toBeGreaterThan(0);
    expect(s.checkIns[0]).toBeLessThanOrEqual(20);
  });

  it("a model that says it is fine every time while the loop goes on is never stopped by a check-in, and keeps being asked", async () => {
    const s = scripted(loopingCall, "STATUS: on track");
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(t.errors.filter(Boolean)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(s.rounds()).toBe(ROUNDS);
    expect(s.checkIns.length).toBeGreaterThan(2);
  });
});

describe("a healthy run", () => {
  it("new files and tests going from failing to passing: never asked, never stopped", async () => {
    const s = scripted(healthyCall, "STATUS: on track");
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(t.errors.filter(Boolean)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(s.rounds()).toBe(ROUNDS);
    expect(s.checkIns).toEqual([]);
  });
});
