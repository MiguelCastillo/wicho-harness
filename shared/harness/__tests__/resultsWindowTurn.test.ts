import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";
import type { ChatMessage, ChatRequest } from "../../types/index";
import { requestCount, requestLines, tokensOf } from "../toolResults";
import { failureLine } from "../helpers";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../agent";

// Each round after a reply's first sets the marks for its results from what the
// round before really cost (the real prompt the connection reported, not the
// app's estimate). A reply on content that costs more real tokens per estimated
// one hides more; with no real count, or no known window, the fixed marks stay.

const WINDOW = 196_608;
// What can't be hidden in the fake run: system, tools, the model's own text.
const FIXED = 75_000;
const ROUNDS = 50;

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

// A model that makes one tool call a round for ROUNDS rounds, then answers.
// Every request is kept. `scale` is how many real tokens one estimated token
// is; undefined makes it report no usage at all. A request that answers a
// check-in (checkIn.ts) gets one more call, which is refused; it is kept in
// `all` only, so `requests` are the ROUNDS rounds of work and their answer,
// and its reply adds only the short status line (a new approach, so the
// reply goes on).
async function run({ scale, contextSize = WINDOW, fixed = () => FIXED, cut = false, planStep, failed, resultChars = 4_000, rounds = ROUNDS, argChars = 0, text = "go", smartTrimming }: { scale?: number; contextSize?: number; fixed?: (round: number) => number; cut?: boolean; planStep?: string; failed?: (e: string | null) => void; resultChars?: number; rounds?: number; argChars?: number; text?: string; smartTrimming?: boolean }) {
  const requests: ChatRequest[] = [];
  const all: ChatRequest[] = [];
  mockStream.mockImplementation(async (req: ChatRequest, onDelta: (d: { content?: string }) => void) => {
    const answering = !!(req.messages.at(-1) as ChatMessage | undefined)?.checkIn;
    all.push(req);
    if (!answering) requests.push(req);
    const n = requests.length - 1;
    // The count is the request's prompt, fixed(n) and its results, plus the reply it
    // got (the model's text grows by fixed(n + 1) - fixed(n)), as a server reports it.
    // With `cut`, the request leaves out what its marks say, as the real one
    // does, and nothing when it keeps everything.
    const results = req.messages.filter((m) => m.role === "tool");
    const kept = results.slice(cut && !req.keepAll ? requestCount(req.messages as ChatMessage[], req.resultsWindow) : 0).reduce((t, m) => t + tokensOf(m.content.length), 0);
    const usage =
      scale === undefined ? undefined : { contextTokens: Math.round(fixed(n + 1) + kept * scale), scale, keptResultTokens: kept };
    if (answering) onDelta({ content: "STATUS: changing approach" });
    if (answering) return { toolCalls: [{ id: `k${all.length}`, name: "run_command", arguments: JSON.stringify({ command: "echo again" }) }], usage };
    if (n >= rounds) onDelta({ content: "Done." });
    return { toolCalls: n < rounds ? [{ id: `c${n}`, name: "run_command", arguments: JSON.stringify({ command: `echo ${n}`.padEnd(argChars, " ") }) }] : [], usage };
  });
  // Each result starts with a new word: a number alone would read as the same
  // output (numbers are taken out when results are compared) and bring
  // nothing-new check-ins this fake run is not about.
  let k = 0;
  const word = (i: number): string => (i < 26 ? "" : word(Math.floor(i / 26) - 1)) + String.fromCharCode(97 + (i % 26));
  mockRunTool.mockImplementation(async () => ({ result: `${word(k++)}:`.padEnd(resultChars, "x") }));
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError: () => {}, setFailed: (e: string | null) => failed?.(e), setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true,
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text,
    ...(contextSize ? { contextSize } : {}),
    ...(planStep ? { planStep } : {}),
    ...(smartTrimming !== undefined ? { smartTrimming } : {}),
  };
  const result = await runTurn(config, cb as RunTurnCallbacks);
  return { requests, all, result };
}

// How many results the last request of a reply leaves out, as the request decides it.
const leftOut = (req: ChatRequest) => requestCount(req.messages as ChatMessage[], req.resultsWindow);

describe("the marks of a reply's requests", () => {
  it("none on the first request; every later one carries marks worked out from the round before", async () => {
    const { requests } = await run({ scale: 1.4 });
    expect(requests[0].resultsWindow).toBeUndefined();
    expect(requests.slice(1).every((r) => r.resultsWindow && r.resultsWindow.high >= r.resultsWindow.low)).toBe(true);
  });

  it("code-heavy content (1.4) hides more than prose (1.1), and keeps the whole request under the start line", async () => {
    const code = (await run({ scale: 1.4 })).requests;
    const prose = (await run({ scale: 1.1 })).requests;
    const lastCode = code[code.length - 1];
    const lastProse = prose[prose.length - 1];
    expect(lastCode.resultsWindow!.high).toBeLessThan(lastProse.resultsWindow!.high);
    const real = (req: ChatRequest, scale: number) => {
      const results = req.messages.filter((m) => m.role === "tool");
      const kept = results.slice(leftOut(req)).reduce((t, m) => t + tokensOf(m.content.length), 0);
      return FIXED + kept * scale;
    };
    // How many go depends on where in its cut-back cycle each run ends; what
    // holds is that every request, results kept at their real size, is under
    // the start line.
    for (const [requests, scale] of [[code, 1.4], [prose, 1.1]] as const) {
      requests.slice(1).forEach((req) => expect(real(req, scale)).toBeLessThanOrEqual(requestLines(WINDOW).start));
    }
  });

  it("the marks it hands on keep the real size of the results within the start line less what can't go", async () => {
    const { requests } = await run({ scale: 1.4 });
    const w = requests[requests.length - 1].resultsWindow!;
    expect(w.high * 1.4).toBeLessThanOrEqual(requestLines(WINDOW).start - FIXED);
  });

  it("the turn reports its last marks", async () => {
    const { requests, result } = await run({ scale: 1.4 });
    expect(result.resultsWindow).toEqual(requests[requests.length - 1].resultsWindow);
  });

  it("with no real count reported, no request carries marks: the fixed window as before", async () => {
    const { requests, result } = await run({});
    expect(requests.length).toBe(ROUNDS + 1);
    expect(requests.some((r) => r.resultsWindow)).toBe(false);
    expect(result.resultsWindow).toBeUndefined();
  });

  it("with no known context size, none either", async () => {
    const { requests } = await run({ scale: 1.4, contextSize: 0 });
    expect(requests.some((r) => r.resultsWindow)).toBe(false);
  });
});

// Smart trimming (the `smartTrimming` preference): on or left out, a chat
// reply's requests and a plan step's cut the same way, by the whole history's
// weight; off, none of them cuts anything.
describe("smart trimming, the same for a chat reply and a plan step", () => {
  // Heavy results: 12,000 characters (3k estimated) a round at 1.4 real each,
  // so the requests pass the start line and the cut has work to do.
  const heavy = { scale: 1.4, cut: true, resultChars: 12_000, rounds: 30 };

  for (const planStep of [undefined, "s1"]) {
    const who = planStep ? "a plan step" : "a chat reply";

    it(`on (or left out), ${who}'s requests cut old results, and none keeps everything`, async () => {
      for (const smartTrimming of [undefined, true]) {
        const { all } = await run({ ...heavy, planStep, smartTrimming });
        expect(all.some((r) => r.keepAll)).toBe(false);
        expect(all.some((r) => leftOut(r) > 0)).toBe(true);
      }
    });

    it(`off, every request of ${who} keeps everything`, async () => {
      const { all } = await run({ scale: 1.4, resultChars: 12_000, rounds: 5, planStep, smartTrimming: false });
      expect(all.length).toBeGreaterThan(1);
      expect(all.every((r) => r.keepAll === true)).toBe(true);
    });
  }

  it("on, a chat reply and a plan step leave out the same results of the same history", async () => {
    const chat = (await run(heavy)).all;
    const step = (await run({ ...heavy, planStep: "s1" })).all;
    const n = Math.min(chat.length, step.length);
    expect(n).toBeGreaterThan(1);
    for (let i = 0; i < n; i++) expect(leftOut(step[i])).toBe(leftOut(chat[i]));
  });
});

// The guard: a reply whose model text keeps growing, so that even with every
// result left out to the floor the next request would pass 92% of the window,
// is not sent on. It ends with a plain line; nothing already said is cut.
describe("the guard against a request that cannot fit", () => {
  // The model's own text and calls grow 4,000 real tokens a round, from 60,000.
  const growing = (n: number) => 60_000 + n * 4_000;
  const realSize = (req: ChatRequest, fixed: number, scale: number) => {
    const kept = req.messages.filter((m) => m.role === "tool").slice(leftOut(req)).reduce((t, m) => t + tokensOf(m.content.length), 0);
    return fixed + kept * scale;
  };

  it("stops a main-chat reply before the request that would not fit, with the failure line", async () => {
    const failures: (string | null)[] = [];
    const { requests, all, result } = await run({ scale: 1.4, fixed: growing, cut: true, resultChars: 12_000, failed: (e) => failures.push(e) });
    expect(requests.length).toBeLessThan(ROUNDS + 1);
    expect(result.ok).toBe(false);
    // Every call counts, the refused one in a check-in's answer too.
    const made = all.length;
    expect(result.error).toContain(`window is full after ${made} tool calls`);
    expect(failureLine(result.error!)).toBe(
      `This reply has used the model's whole window after ${made} tool calls, so no more requests were sent. Nothing was cut from the chat.`,
    );
    expect(failures.at(-1)).toBe(result.error);
    // No request that was sent was over the window.
    requests.forEach((req, n) => expect(realSize(req, growing(n), 1.4)).toBeLessThan(WINDOW));
  });

  it("keeps the whole history: every call and result is still in the saved chat", async () => {
    const { all, result } = await run({ scale: 1.4, fixed: growing, cut: true, resultChars: 12_000 });
    const tools = result.messages.filter((m) => m.role === "tool");
    expect(tools.length).toBe(all.length);
    expect(tools.every((m) => !m.content.startsWith("[Removed"))).toBe(true);
  });

  it("ends a plan step with the step's line, which says Continue picks it up, summarizing it first if it still doesn't fit", async () => {
    const failures: (string | null)[] = [];
    const { all, result } = await run({ scale: 1.4, fixed: growing, cut: true, resultChars: 12_000, planStep: "s1", failed: (e) => failures.push(e) });
    expect(result.ok).toBe(false);
    expect(failureLine(result.error!)).toBe(
      `This step has used the model's whole window after ${all.length} tool calls, so no more requests were sent. Continue picks the step up where it stopped, summarizing it first if it still doesn't fit; work saved in files stays.`,
    );
    // A step's failure goes to the plan's step note, not the chat's failed mark.
    expect(failures.filter(Boolean)).toEqual([]);
  });

  it("leaves a run that stays small untouched", async () => {
    const { requests, result } = await run({ scale: 1.4, cut: true });
    expect(result.ok).toBe(true);
    expect(result.error).toBeUndefined();
    expect(requests.length).toBe(ROUNDS + 1);
  });

  it("does not fire without a known window or a real count", async () => {
    const noWindow = await run({ scale: 1.4, contextSize: 0, fixed: growing, cut: true, resultChars: 12_000 });
    expect(noWindow.result.ok).toBe(true);
    const noCount = await run({ fixed: growing, cut: true, resultChars: 12_000 });
    expect(noCount.result.ok).toBe(true);
  });
});

// The run on chat 0b56dd84 that the server refused (196,772 tokens against a
// window of 196,608), rebuilt with fake data: one plan step of 287 tool calls on
// code-heavy content (1.414 real tokens to an estimated one). Results total about
// 118k estimated tokens, the model's own text and calls 41k estimated, the prompt
// 12,000 characters, system 11,227 and tools 5,809 real. The saved usage's total is
// more than those parts add up to; the rest (call ids, role markers) is OTHER. The
// fixed marks it ran under (40% and 20% of the window, OLD_MARKS; the app no longer
// has them) keep at most 78,643 estimated (111k real) of the results, so the
// refused request could pass the window only by a hair; the result size is chosen
// so the last request is at that top, as it was in the refused run.
describe("the run that was refused, replayed", () => {
  const OLD_MARKS = { high: 78_643, low: 39_321 };
  const CALLS = 287;
  const SCALE = 1.414;
  const SYSTEM = 11_227;
  const TOOLS = 5_809;
  const PROMPT_CHARS = 12_000;
  const TEXT_EST = 41_000;
  const OTHER = 9_000;
  const RESULT_CHARS = 1_640; // 410 estimated tokens a result, 117,670 in all
  // Request n holds n calls and their results: the text grows with the calls.
  const fixed = (n: number) => SYSTEM + TOOLS + OTHER + Math.round((PROMPT_CHARS / 4 + (TEXT_EST * n) / CALLS) * SCALE);
  const real = (req: ChatRequest, n: number, left: number) =>
    fixed(n) + req.messages.filter((m) => m.role === "tool").slice(left).reduce((t, m) => t + tokensOf(m.content.length), 0) * SCALE;
  const replay = () => run({ scale: SCALE, fixed, cut: true, planStep: "s1", rounds: CALLS, resultChars: RESULT_CHARS, argChars: Math.round((TEXT_EST * 4) / CALLS), text: "p".repeat(PROMPT_CHARS) });

  // The refused run had no check-ins: its requests are these without them (the
  // check-in messages, and the refused call answering each, with its result).
  const withoutCheckIns = (req: ChatRequest): ChatRequest => {
    const refused = new Set(req.messages.flatMap((m) => ((m as ChatMessage).toolCalls ?? []).filter((c) => c.id.startsWith("k")).map((c) => c.id)));
    const messages = req.messages.filter((m) => {
      const c = m as ChatMessage;
      if (c.checkIn) return false;
      if (c.role === "tool" && refused.has(c.toolCallId ?? "")) return false;
      return !(c.toolCalls?.length && c.toolCalls.every((t) => refused.has(t.id)));
    });
    return { ...req, messages };
  };

  it("under the fixed marks the projected real request passes the window", async () => {
    const { requests } = await replay();
    expect(requests.length).toBe(CALLS + 1);
    const old = requests.map(withoutCheckIns).map((req, n) => real(req, n, requestCount(req.messages as ChatMessage[], OLD_MARKS)));
    const last = old[old.length - 1];
    expect(last).toBeGreaterThan(WINDOW);
    expect(Math.abs(last - 196_772)).toBeLessThan(0.03 * 196_772);
  });

  it("under the marks from the real count no request passes 92% of the window, and the step finishes", async () => {
    const { requests, result } = await replay();
    expect(result.ok).toBe(true);
    expect(result.error).toBeUndefined();
    expect(requests.length).toBe(CALLS + 1);
    requests.forEach((req, n) => expect(real(req, n, leftOut(req))).toBeLessThanOrEqual(0.92 * WINDOW));
  });

  it("the first request, which has no real count yet, is far under the window as it is", async () => {
    const { requests } = await replay();
    expect(requests[0].resultsWindow).toBeUndefined();
    expect(real(requests[0], 0, 0)).toBeLessThan(0.2 * WINDOW);
  });
});
