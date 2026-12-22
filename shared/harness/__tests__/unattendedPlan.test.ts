// Plans run unattended: a step whose model loops for a while (the same test
// failing again, debug lines added and taken out, files read again) gets
// feedback, notes on its calls and check-ins, and is never stopped or sent
// back to pending by it. Only the hard limits end a step. Then a replay shaped
// like the chat that made this necessary (cdc75323: one test failing with
// output that differs only by its timings, debug prints added and removed in
// two files, re-reads), from synthetic calls and never from a session file:
// same-failure and edit-churn feedback must come within the first 40 calls.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunPlanCallbacks, RunTurnCallbacks, RunTurnConfig } from "../agent";
import type { ChatMessage, PlanStep, ToolCall } from "../../types/index";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runPlan, runTurn } from "../agent";
import { violationKind } from "../violations";
import { CHECK_ANSWER_DEFINITIONS, checkCall } from "./support/checkAnswer.ts";
import { reported } from "./support/stepResult.ts";

const TOOLS = ["read_file", "edit_file", "write_file", "run_command"];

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
    toolDefinitions: TOOLS.map((name) => ({ type: "function", function: { name } })),
    toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/w", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "go",
  };
  return { config, cb: cb as RunTurnCallbacks, errors };
}

let ids = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `t${++ids}`, name, arguments: JSON.stringify(args) });
const testOf = (file: string) => `npx vitest run ${file.replace(/\.ts$/, ".test.ts")}`;
const DEBUG = (file: string) => `console.log("dbg ${file}"); // here`;

// The fake tools. A test fails with output that differs only by its timings
// until its file has been fixed; then it passes.
let runs = 0;
const fixed = new Set<string>();
function result(c: ToolCall): string {
  const a = JSON.parse(c.arguments);
  if (c.name === "read_file") return `${a.path}\n1 export function f() {\n2   // here\n3 }`;
  if (c.name === "edit_file") {
    if (String(a.new_text).includes("fixed")) fixed.add(a.path);
    return `Edited ${a.path}`;
  }
  if (c.name === "write_file") return `Wrote ${a.path}`;
  runs++;
  const file = /run (\S+)\.test\.ts/.exec(a.command)![1] + ".ts";
  const took = `Duration  ${1 + (runs % 7)}.${(runs * 37) % 100}s (transform ${runs * 13}ms)`;
  return fixed.has(file)
    ? `$ ${a.command}\n✓ f works\nTests  1 passed (1)\n${took}\n[exit code 0]`
    : `$ ${a.command}\nFAIL f works: expected 2, got undefined\nTests  1 failed (1)\n${took}\n[exit code 1]`;
}

// One looping cycle on a file: read it, read it again, add a debug line, run
// its test (fails), take the debug line out, run the test (fails the same way).
function loop(file: string): ToolCall[] {
  return [
    call("read_file", { path: file }),
    call("read_file", { path: file }),
    call("edit_file", { path: file, old_text: "// here", new_text: DEBUG(file) }),
    call("run_command", { command: testOf(file) }),
    call("edit_file", { path: file, old_text: DEBUG(file), new_text: "// here" }),
    call("run_command", { command: testOf(file) }),
  ];
}

// The way out: one real fix, then the test passes.
const finish = (file: string): ToolCall[] => [
  call("edit_file", { path: file, old_text: "// here", new_text: "return 2; // fixed" }),
  call("run_command", { command: testOf(file) }),
];

// A model working through `scripts` in order, one script per reply: one call
// a round, then "done" when the script runs out. Answers every check-in with
// a plain line and every step check with a done call.
function scripted(scripts: ToolCall[][]) {
  let s = 0;
  let at = 0;
  const checkIns: number[] = [];
  let made = 0;
  mockStream.mockImplementation(async (req: any, onDelta: (d: { content?: string }) => void) => {
    if (req.purpose?.kind === "stepCheck") return { ...checkCall("DONE"), usage: undefined };
    const last: ChatMessage | undefined = req.messages.at(-1);
    if (last?.checkIn && last.content.startsWith("Check-in:")) {
      checkIns.push(made);
      onDelta({ content: "My guess: the fixture isn't loaded. If f() returns 2 with it loaded, I'm wrong." });
      return { toolCalls: [], usage: undefined };
    }
    const script = scripts[s] ?? [];
    if (at < script.length) {
      made++;
      return { toolCalls: [script[at++]], usage: undefined };
    }
    s++;
    at = 0;
    onDelta({ content: "done" });
    return { toolCalls: [], usage: undefined };
  });
  return { checkIns, made: () => made };
}

const toolResults = (ms: ChatMessage[]) => ms.filter((m) => m.role === "tool");
const checkInPrompts = (ms: ChatMessage[]) => ms.filter((m) => m.checkIn && m.content.startsWith("Check-in:"));
const NOTES = {
  reread: "and it hasn't changed since",
  "same-failure": "failed with the same output as an earlier run",
  "edit-churn": "puts back text an earlier edit",
};

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
  ids = 0;
  runs = 0;
  fixed.clear();
  mockRunTool.mockImplementation(async (c: ToolCall) => ({ result: result(c) }));
});

describe("a plan whose steps loop for a while, then finish", () => {
  it("runs unattended: every step ends done, none is ever sent back to pending, and feedback appeared", async () => {
    const files = ["/w/src/a.ts", "/w/src/b.ts", "/w/src/c.ts"];
    // Each step loops five cycles (30 calls) before it finds the fix.
    const scripts = files.map((f) => [...Array.from({ length: 5 }, () => loop(f)).flat(), ...finish(f)]);
    const s = scripted(scripts);
    const planRef: { current: PlanStep[] } = {
      current: files.map((f, i) => ({ id: `s${i + 1}`, text: `Make f in ${f} return 2`, status: "pending" })),
    };
    const setStep = vi.fn((id: string, patch: Partial<PlanStep>) => {
      planRef.current = planRef.current.map((st) => (st.id === id ? { ...st, ...patch } : st));
    });
    const t = setup();
    let all: ChatMessage[] = [];
    const cb: RunPlanCallbacks = {
      host: testHost,
      connector: { id: "c" } as any,
      model: "m",
      abort: null,
      planRunningRef: { current: false },
      setPlanRunning: vi.fn(),
      messages: [],
      planRef,
      setStep,
      reply: async (text: string, before: ChatMessage[], opts?: { planStep?: string }) => {
        const r = await runTurn({ ...t.config, text, history: before, planStep: opts?.planStep }, t.cb);
        all = r.messages;
        // The step's report that it finished is added after the turn: this
        // test is about looping, not the report (a step is done only on it).
        return r.ok ? { ...r, messages: [...r.messages, ...reported(opts?.planStep)] } : r;
      },
      setError: vi.fn(),
      setAbort: vi.fn(),
      modelLoaded: vi.fn().mockResolvedValue(true),
      models: [{ id: "m" }] as any[],
      workingDir: null,
      attachments: [],
      checkCommands: {},
      attachedPaths: () => [],
      sessionId: "s",
      modelOptions: {},
      toolDefinitions: [],
      checkAnswerDefinitions: CHECK_ANSWER_DEFINITIONS,
    };
    await runPlan(cb);

    expect(planRef.current.map((st) => st.status)).toEqual(["done", "done", "done"]);
    expect(setStep.mock.calls.some(([, patch]) => patch.status === "pending")).toBe(false);
    expect(t.errors.filter(Boolean)).toEqual([]);
    expect(s.made()).toBe(scripts.flat().length);
    expect(all.some((m) => /^(Error: )?Stopped/.test(m.content))).toBe(false);
    // Feedback: each signal's note on some call, and check-ins in every step.
    const results = toolResults(all);
    for (const note of Object.values(NOTES)) expect(results.some((m) => m.content.includes(note))).toBe(true);
    for (const st of planRef.current) expect(checkInPrompts(all.filter((m) => m.planStep === st.id)).length).toBeGreaterThan(0);
    expect(s.checkIns.length).toBeGreaterThanOrEqual(files.length);
  });
});

describe("replaying the cdc75323 pattern", () => {
  const TEST = "npx vitest run /w/backend/sessions/drain.test.ts";
  const A = "/w/backend/sessions/drain.ts";
  const B = "/w/backend/sessions/runStart.ts";
  // Debug prints added to both files and taken out again around the same
  // failing test, with re-reads in between: 10 calls a cycle.
  const cycle = (): ToolCall[] => [
    call("read_file", { path: A }),
    call("edit_file", { path: A, old_text: "// here", new_text: DEBUG(A) }),
    call("read_file", { path: B }),
    call("read_file", { path: B }),
    call("edit_file", { path: B, old_text: "// here", new_text: DEBUG(B) }),
    call("run_command", { command: TEST }),
    call("edit_file", { path: A, old_text: DEBUG(A), new_text: "// here" }),
    call("edit_file", { path: B, old_text: DEBUG(B), new_text: "// here" }),
    call("run_command", { command: TEST }),
    call("read_file", { path: A }),
  ];

  it("same-failure and edit-churn feedback come within the first 40 calls, and the reply is never stopped", async () => {
    const script = Array.from({ length: 10 }, cycle).flat();
    const s = scripted([script]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(t.errors.filter(Boolean)).toEqual([]);
    expect(s.made()).toBe(script.length);

    // The call each signal's note first came on, counting from 1.
    const results = toolResults(r.messages);
    const first = (note: string) => results.findIndex((m) => m.content.includes(note)) + 1;
    expect(first(NOTES["same-failure"])).toBeGreaterThan(0);
    expect(first(NOTES["same-failure"])).toBeLessThanOrEqual(40);
    expect(first(NOTES["edit-churn"])).toBeGreaterThan(0);
    expect(first(NOTES["edit-churn"])).toBeLessThanOrEqual(40);

    // And each reaches its check-in, with its own request, within 40 calls.
    const asked = checkInPrompts(r.messages);
    const askedAt = (kind: string) => {
      const i = asked.findIndex((m) => m.content.includes(violationKind(kind)!.request));
      return i < 0 ? Infinity : s.checkIns[i];
    };
    expect(askedAt("same-failure")).toBeLessThanOrEqual(40);
    expect(askedAt("edit-churn")).toBeLessThanOrEqual(40);
  });
});
