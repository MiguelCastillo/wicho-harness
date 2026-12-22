import { beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn, MAX_TOOL_ROUNDS } from "../agent";
import { FEEDBACK_NOTE_HITS } from "../progress";
import { NOTHING_NEW_CALLS } from "../violations";

// A failing command's run until the same-failure signal makes a check-in due:
// the first failure, its noted repeats, then one more.
const SAME_FAILURES = FEEDBACK_NOTE_HITS + 2;

// The model and the tool server are mocks. What's checked is that a stuck
// reply gets feedback (a check-in) and keeps running, that only the hard
// limits end it, and that a long reply is left alone.

function setup() {
  const errors: (string | null)[] = [];
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {},
    setError: (e) => errors.push(e),
    setFailed: () => {},
    setUsage: () => {},
    setAbort: () => {},
    refreshModels: () => {},
    askUser: async () => true,
    attach: () => {},
    setWorkingDir: () => {},
    todosRef: { current: [] },
    planRef: { current: null },
    planRunningRef: { current: false },
    planAnchor: null,
    planContext: null,
    planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/w", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "go",
  };
  return { config, cb: cb as RunTurnCallbacks, errors };
}

const runCall = (i: number, command: string) => ({ id: `r${i}`, name: "run_command", arguments: JSON.stringify({ command }) });

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

// A model that answers a check-in in text (no calls) and otherwise makes the
// calls `next` gives it, until `next` returns null; then it says "done".
function model(next: () => ReturnType<typeof runCall> | null) {
  mockStream.mockImplementation(async (req: any, onDelta: (d: { content?: string }) => void) => {
    if (req.messages.at(-1)?.checkIn && req.messages.at(-1)?.content.startsWith("Check-in:")) {
      onDelta({ content: "My guess was wrong; I will try another way." });
      return { toolCalls: [], usage: undefined };
    }
    const call = next();
    if (call) return { toolCalls: [call], usage: undefined };
    onDelta({ content: "done" });
    return { toolCalls: [], usage: undefined };
  });
}

// A failing run as the server prints it, with its timing (which changes each run).
let ms = 0;
const sameFailure = () => `FAIL x\nError: expected undefined to be defined (${++ms}ms)\n[exit code 1]`;
const checkInsOf = (r: { messages: { checkIn?: boolean; content: string }[] }) =>
  r.messages.filter((m) => m.checkIn && m.content.startsWith("Check-in:"));

describe("a reply that is stuck", () => {
  it("keeps running when the same failure keeps coming back whatever the command, and gets a check-in each time it loops", async () => {
    let i = 0;
    // The first failure, then three rounds of FEEDBACK_NOTE_HITS + 1 repeats:
    // each round of repeats brings one check-in.
    const calls = 1 + 3 * (FEEDBACK_NOTE_HITS + 1);
    // A different command each time (a comment on the end), the same failure each time.
    model(() => (i < calls ? runCall(++i, `npx vitest run # ${i}`) : null));
    mockRunTool.mockImplementation(async () => ({ result: sameFailure() }));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(t.errors.filter(Boolean)).toEqual([]);
    // Every call ran: a hit is feedback, never a refusal.
    expect(mockRunTool).toHaveBeenCalledTimes(calls);
    expect(r.messages.some((m) => m.role === "tool" && /No more tools will run/.test(m.content))).toBe(false);
    // One check-in naming the failure per round of repeats (other triggers
    // may add check-ins of their own), each with its request; the later ones
    // quote the answer before and ask whether it happened.
    const named = checkInsOf(r).filter((c) => /Calls that failed again with the same output/.test(c.content));
    expect(named).toHaveLength(3);
    for (const c of named) expect(c.content).toContain("write one guess at the cause and the result that would disprove it");
    expect(named[0].content).not.toContain("Did that happen?");
    expect(named[1].content).toContain('you wrote: "My guess was wrong; I will try another way." Did that happen?');
  });

  it("gives the same feedback when the results are what the server really prints, with the command on top", async () => {
    let i = 0;
    model(() => (i < SAME_FAILURES ? runCall(++i, `npx vitest run # ${i}`) : null));
    mockRunTool.mockImplementation(async (call: any) => ({ result: `$ ${JSON.parse(call.arguments).command}\n${sameFailure()}` }));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(t.errors.filter(Boolean)).toEqual([]);
    expect(checkInsOf(r)[0].content).toMatch(/Calls that failed again with the same output/);
  });

  it("keeps running when nothing new comes back, with a check-in that asks for a different way of finding out", async () => {
    let i = 0;
    // A different command each time that passes and prints the same thing
    // (timings and line numbers aside), with an edit before each run: an edit
    // alone is not news.
    const calls = 1 + NOTHING_NEW_CALLS * (FEEDBACK_NOTE_HITS + 1);
    model(() => {
      if (i >= calls * 2) return null;
      i++;
      return i % 2
        ? { id: `e${i}`, name: "edit_file", arguments: JSON.stringify({ path: "/w/a.ts", old_text: `o${i}`, new_text: `n${i}` }) }
        : runCall(i, `node probe.js # ${i}`);
    });
    mockRunTool.mockImplementation(async (call: any) =>
      call.name === "edit_file" ? { result: "Edited." } : { result: `value: undefined at probe.js:${++ms}:3 (${ms}ms)\n[exit code 0]` },
    );
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(t.errors.filter(Boolean)).toEqual([]);
    const named = checkInsOf(r).filter((c) => /calls in a row that brought nothing new/.test(c.content));
    expect(named.length).toBeGreaterThan(0);
    expect(named[0].content).toContain("try a different way of finding out");
  });

  it("keeps the system prompt and the tools on the last request", async () => {
    let i = 0;
    const requests: any[] = [];
    mockStream.mockImplementation(async (req: any) => {
      requests.push(req);
      if (i < 3) return { toolCalls: [runCall(++i, `npx vitest run # ${i}`)], usage: undefined };
      return { toolCalls: [], usage: undefined };
    });
    mockRunTool.mockResolvedValue({ result: "FAIL x\nError: expected undefined to be defined" });
    const t = setup();
    t.config.toolDefinitions = [{ type: "function", function: { name: "run_command" } }];
    await runTurn(t.config, t.cb);
    const last = requests.at(-1);
    expect(last.tools).toEqual([{ type: "function", function: { name: "run_command" } }]);
    expect(last.messages[0]).toEqual({ role: "system", content: "sys" });
  });

  it("sends the user's rules even with tools off, and after a compaction (history starts later)", async () => {
    const requests: any[] = [];
    mockStream.mockImplementation(async (req: any) => {
      requests.push(req);
      return { toolCalls: [], usage: undefined };
    });
    const t = setup();
    t.config.toolsOn = false;
    t.config.systemPrompt = "Standing rules from the user. ...";
    t.config.toolDefinitions = [{ type: "function", function: { name: "run_command" } }];
    // What the model is sent after a compaction: only the messages from the
    // history start (the request for the summary and its reply, then the new
    // message). The earlier messages stay saved but are not in the history.
    t.config.history = [
      { role: "user", content: "summarize", compaction: true },
      { role: "assistant", content: "The summary.", compaction: true },
      { role: "user", content: "after the compaction" },
    ] as any;
    await runTurn(t.config, t.cb);
    expect(requests[0].tools).toBeUndefined();
    expect(requests[0].messages[0]).toEqual({ role: "system", content: "Standing rules from the user. ..." });
  });

  it("is ended only by the round limit when it never stops repeating the same failure", async () => {
    let i = 0;
    // Check-ins come every few rounds and are answered in text, so some of the
    // rounds near the cap answer one: the cap holds all the same.
    model(() => runCall(++i, `npx vitest run # ${i}`));
    mockRunTool.mockImplementation(async () => ({ result: sameFailure() }));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(false);
    expect(t.errors.filter(Boolean)).toEqual([`Stopped after ${MAX_TOOL_ROUNDS} rounds of tool calls.`]);
    expect(checkInsOf(r).length).toBeGreaterThan(1);
  }, 30000);
});

describe("a long reply that keeps getting somewhere", () => {
  it("is not stopped after 50 rounds", async () => {
    let i = 0;
    // Check-ins are answered with a new approach (with a call, refused), so they never stop it.
    mockStream.mockImplementation(async (req: any, onDelta: (d: { content?: string }) => void) => {
      i++;
      if (req.messages.at(-1)?.checkIn) onDelta({ content: "STATUS: changing approach" });
      return i > 80 ? { toolCalls: [], usage: undefined } : { toolCalls: [runCall(i, `npx vitest run # ${i}`)], usage: undefined };
    });
    // Every result is different: the number of failures goes down, then it passes.
    mockRunTool.mockImplementation(async (call: any) => ({ result: `Error: expected undefined to be defined\nTests  ${100 - Number(JSON.parse(call.arguments).command.split("# ")[1])} failed` }));
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(i).toBeGreaterThan(80);
    expect(t.errors.filter(Boolean)).toEqual([]);
  });
});
