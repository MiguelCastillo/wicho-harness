import { describe, expect, it } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";
import { runTurn } from "../agent";
import { COMPACT_REFUSAL, MAX_COMPACT_ROUNDS, MAX_COMPACT_TRIES, STEP_CONTINUE_NOTE, stepHistory } from "../compact";
import { requestLines } from "../toolResults";
import type { Host } from "../host";
import type { ChatMessage, ChatRequest, StepContext, Usage } from "../../types/index";

// A plan step with the `stepContext` preference set to "compact" (compact.ts):
// its requests cut nothing (keepAll), and between two tool rounds, when the
// next request would reach the start line, it asks for a summary first, inside
// the step. Trim mode, and a chat reply, are as before. No model and no
// server: a fake host answers every request.

const WINDOW = 100_000;
const START = requestLines(WINDOW).start; // 80,000
const INSTRUCTION = "Write a summary of the step so far.";
const RESULT_CHARS = 100; // 25 estimated tokens a result

// The last message of a compaction request is the instruction, or the refusal
// of a call the summary made; a work request right after one ends with the summary.
const isCompaction = (req: ChatRequest) => {
  const last = req.messages.at(-1) as ChatMessage | undefined;
  return !!last?.compaction && last.role !== "assistant";
};

interface Run {
  // The real count each work request reports, by its place; undefined reports no usage.
  sizes?: (number | undefined)[];
  rounds?: number;
  resultChars?: number;
  contextSize?: number;
  // null: left out of the turn's config.
  stepContext?: StepContext | null;
  planStep?: string | null;
  // What each compaction request answers, in order: text, or a tool call.
  summaries?: ({ text: string } | { call: true } | { fail: true })[];
  instruction?: (() => Promise<string>) | null;
}

async function run({ sizes = [], rounds = 4, resultChars = RESULT_CHARS, contextSize = WINDOW, stepContext = "compact", planStep = "s1", summaries = [{ text: "The summary." }], instruction }: Run = {}) {
  const requests: ChatRequest[] = [];
  const usages: { u: Usage | undefined; round?: string }[] = [];
  const ran: string[] = [];
  let work = 0;
  let compactions = 0;
  const host: Host = {
    ...testHost,
    streamChat: async (req, onDelta) => {
      requests.push(req);
      if (isCompaction(req)) {
        const answer = summaries[Math.min(compactions++, summaries.length - 1)];
        const usage = { contextTokens: 60_000, inputTokens: 5, outputTokens: 3 } as Usage;
        if ("fail" in answer) throw new Error("server refused");
        if ("call" in answer) return { toolCalls: [{ id: `x${compactions}`, name: "read_file", arguments: "{}" }], usage };
        onDelta({ content: answer.text });
        return { toolCalls: [], usage };
      }
      const n = work++;
      const size = sizes[n];
      const usage = size === undefined ? undefined : ({ contextTokens: size, inputTokens: 10, outputTokens: 2 } as Usage);
      if (n >= rounds) {
        onDelta({ content: "Step done." });
        return { toolCalls: [], usage };
      }
      return { toolCalls: [{ id: `c${n}`, name: "run_command", arguments: JSON.stringify({ command: `echo ${n}` }) }], usage };
    },
    runTool: async (call) => {
      ran.push(call.id);
      return { result: `${String.fromCharCode(97 + ran.length)}:`.padEnd(resultChars, "x") };
    },
    ...(instruction === null ? {} : { compactInstruction: instruction ?? (async () => INSTRUCTION) }),
  };
  const cb: Partial<RunTurnCallbacks> = {
    host,
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setAbort: () => {},
    setUsage: (u, round) => usages.push({ u, ...(round ? { round } : {}) }),
    refreshModels: () => {}, askUser: async () => true,
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: !!planStep },
    planAnchor: null, planContext: null, planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [{ name: "run_command" }], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "Do step 1",
    ...(contextSize ? { contextSize } : {}),
    ...(planStep ? { planStep } : {}),
    ...(stepContext ? { stepContext } : {}),
  };
  const result = await runTurn(config, cb as RunTurnCallbacks);
  // Each request's kind, in order: "w" for the step's work, "c" for a compaction.
  const order = requests.map((r) => (isCompaction(r) ? "c" : "w")).join("");
  return { requests, usages, ran, result, order };
}

// The third reply's count plus its result (25 tokens) is exactly the start line.
const AT_LINE = [20_000, 50_000, START - 25, 30_000, 30_000];
const BELOW_LINE = [20_000, 50_000, START - 26, 30_000, 30_000];

describe("a plan step that compacts", () => {
  it("asks for the summary before the request that would reach the start line", async () => {
    const { order, result } = await run({ sizes: AT_LINE });
    expect(result.ok).toBe(true);
    expect(order).toBe("wwwcww");
  });

  it("not below the line", async () => {
    const { order } = await run({ sizes: BELOW_LINE });
    expect(order).toBe("wwwww");
  });

  it("cuts nothing: every request of the step carries keepAll, the compaction's too", async () => {
    const { requests } = await run({ sizes: AT_LINE });
    expect(requests.every((r) => r.keepAll === true)).toBe(true);
  });

  it("sends the compaction as the step's request: system prompt, tools, the instruction last", async () => {
    const { requests } = await run({ sizes: AT_LINE });
    const c = requests.find(isCompaction)!;
    expect(c.messages[0]).toMatchObject({ role: "system", content: "sys" });
    expect(c.tools).toEqual([{ name: "run_command" }]);
    expect(c.purpose.kind).toBe("planStep");
    expect(c.messages.at(-1)).toMatchObject({ role: "user", content: INSTRUCTION, compaction: true, planStep: "s1" });
    // The round before it is whole: its call and result are just before the instruction.
    expect(c.messages.at(-2)).toMatchObject({ role: "tool", toolCallId: "c2" });
  });

  it("keeps the request and the summary as compaction messages of the step, and every other message", async () => {
    const { result } = await run({ sizes: AT_LINE });
    const at = result.messages.findIndex((m) => m.compaction);
    expect(result.messages[at]).toMatchObject({ role: "user", content: INSTRUCTION, compaction: true, planStep: "s1" });
    expect(result.messages[at + 1]).toMatchObject({ role: "assistant", content: "The summary.", compaction: true, planStep: "s1" });
    // Nothing before it was removed: the step's opening message and all three rounds.
    expect(result.messages[0]).toMatchObject({ role: "user", content: "Do step 1" });
    expect(result.messages.slice(0, at).filter((m) => m.role === "tool").map((m) => m.toolCallId)).toEqual(["c0", "c1", "c2"]);
    expect(result.messages.slice(0, at).some((m) => m.compaction)).toBe(false);
    expect(result.messages.slice(at + 2).some((m) => m.compaction)).toBe(false);
    expect(result.messages.at(-1)).toMatchObject({ role: "assistant", content: "Step done." });
  });

  it("reports the compaction's usage as round compaction, apart from the step's", async () => {
    const { usages } = await run({ sizes: AT_LINE });
    expect(usages.filter((x) => x.round === "compaction")).toEqual([{ u: expect.objectContaining({ contextTokens: 60_000 }), round: "compaction" }]);
    expect(usages.filter((x) => !x.round).length).toBe(5);
  });

  it("refuses a tool the summary calls without running it, and asks again", async () => {
    const { ran, result, order } = await run({ sizes: AT_LINE, summaries: [{ call: true }, { text: "From what I know." }] });
    expect(order).toBe("wwwccww");
    expect(ran).toEqual(["c0", "c1", "c2", "c3"]);
    const refusal = result.messages.find((m) => m.role === "tool" && m.compaction);
    expect(refusal).toMatchObject({ content: `Error: ${COMPACT_REFUSAL}`, planStep: "s1" });
    expect(result.messages.find((m) => m.role === "assistant" && m.compaction && m.content)).toMatchObject({ content: "From what I know." });
  });

  it("measures from the estimate when no real count is reported", async () => {
    // 8,000-character results: 2,000 estimated tokens each, against a start line
    // of 8,000 on a 10,000 window. The fourth result takes the next request past it.
    const { order } = await run({ contextSize: 10_000, resultChars: 8_000, rounds: 5 });
    expect(order.indexOf("c")).toBe(4);
  });
});

describe("the history a step sends after its summary", () => {
  const body = (req: ChatRequest) => req.messages.map((m) => ({ role: m.role, content: m.content }));

  it("the opening message, the request, the summary and the note, then only what came after", async () => {
    const { requests, result } = await run({ sizes: AT_LINE });
    // The first request after the compaction: nothing of the three rounds before it.
    expect(body(requests[4])).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "Do step 1" },
      { role: "user", content: INSTRUCTION },
      { role: "assistant", content: "The summary." },
      { role: "user", content: STEP_CONTINUE_NOTE },
    ]);
    // The next one adds the round made after it, and still nothing before.
    const next = requests[5].messages;
    expect(next.slice(0, 5).map((m) => m.content)).toEqual(["sys", "Do step 1", INSTRUCTION, "The summary.", STEP_CONTINUE_NOTE]);
    expect(next.filter((m) => m.role === "tool").map((m) => m.toolCallId)).toEqual(["c3"]);
    // The saved messages keep everything; the note is never saved.
    expect(result.messages.filter((m) => m.role === "tool").map((m) => m.toolCallId)).toEqual(["c0", "c1", "c2", "c3"]);
    expect(result.messages.some((m) => m.content === STEP_CONTINUE_NOTE)).toBe(false);
  });

  it("a second compaction starts from the first summary, and the step then from the second", async () => {
    const sizes = [20_000, 50_000, START - 25, START - 25, 30_000, 30_000];
    const { requests, order, result } = await run({ sizes, rounds: 5, summaries: [{ text: "First." }, { text: "Second." }] });
    expect(order).toBe("wwwcwcww");
    // The second compaction request: the first summary and the round after it.
    expect(requests[5].messages.map((m) => m.content).slice(0, 5)).toEqual(["sys", "Do step 1", INSTRUCTION, "First.", STEP_CONTINUE_NOTE]);
    expect(requests[5].messages.filter((m) => m.role === "tool").map((m) => m.toolCallId)).toEqual(["c3"]);
    expect(requests[5].messages.at(-1)).toMatchObject({ content: INSTRUCTION, compaction: true });
    // The work after it: the latest summary only.
    expect(body(requests[6])).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "Do step 1" },
      { role: "user", content: INSTRUCTION },
      { role: "assistant", content: "Second." },
      { role: "user", content: STEP_CONTINUE_NOTE },
    ]);
    expect(result.messages.filter((m) => m.role === "assistant" && m.compaction).map((m) => m.content)).toEqual(["First.", "Second."]);
  });

  it("leaves out the summary's refused calls, so every call sent has its result", async () => {
    const { requests } = await run({ sizes: AT_LINE, summaries: [{ call: true }, { text: "From what I know." }] });
    const after = requests[5].messages;
    expect(after.some((m) => m.role === "tool" && m.compaction)).toBe(false);
    expect(after.filter((m) => m.compaction).map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(after.find((m) => m.content === "From what I know.")?.toolCalls).toBeUndefined();
  });

  it("trim mode sends the history whole", async () => {
    const { requests } = await run({ sizes: AT_LINE, stepContext: "trim" });
    expect(requests.at(-1)!.messages.filter((m) => m.role === "tool").length).toBe(4);
  });
});

describe("stepHistory", () => {
  const open: ChatMessage = { role: "user", content: "Do step 1", planStep: "s1" };
  const round = (id: string): ChatMessage[] => [
    { role: "assistant", content: "", toolCalls: [{ id, name: "read_file", arguments: "{}" }], planStep: "s1" },
    { role: "tool", content: `r ${id}`, toolCallId: id, planStep: "s1" },
  ];
  const compaction = (summary: string, step = "s1"): ChatMessage[] => [
    { role: "user", content: INSTRUCTION, compaction: true, planStep: step },
    { role: "assistant", content: summary, compaction: true, planStep: step },
  ];

  it("no compaction, one with no summary, or another step's: the messages as they are", () => {
    const plain = [open, ...round("a")];
    expect(stepHistory(plain, "s1")).toBe(plain);
    const empty = [open, ...round("a"), ...compaction("  "), ...round("b")];
    expect(stepHistory(empty, "s1")).toBe(empty);
    const other = [open, ...round("a"), ...compaction("S", "s2"), ...round("b")];
    expect(stepHistory(other, "s1")).toBe(other);
  });

  it("a later compaction with no summary leaves the latest one that has one in force", () => {
    const ms = [open, ...round("a"), ...compaction("S1"), ...round("b"), ...compaction(""), ...round("c")];
    const sent = stepHistory(ms, "s1");
    expect(sent.map((m) => m.content)).toEqual(["Do step 1", INSTRUCTION, "S1", STEP_CONTINUE_NOTE, "", "r b", INSTRUCTION, "", "", "r c"]);
  });
});

describe("a step's compaction that gets no summary", () => {
  // The step's replies, in order, and what each one's log says about a fallback.
  const fallbacks = (messages: ChatMessage[]) =>
    messages.filter((m) => m.role === "assistant" && !m.compaction).map((m) => m.replyLog?.compactionFallback ?? null);

  it("is tried again, and a second try that gets one is used as usual", async () => {
    const { requests, result, order } = await run({ sizes: AT_LINE, summaries: [{ text: "" }, { text: "Second try." }] });
    expect(order).toBe("wwwccww");
    // Only the try that worked is kept; the step then sends from it, uncut.
    expect(result.messages.filter((m) => m.compaction).map((m) => m.content)).toEqual([INSTRUCTION, "Second try."]);
    expect(requests[5].keepAll).toBe(true);
    expect(requests[5].messages.map((m) => m.content).slice(0, 5)).toEqual(["sys", "Do step 1", INSTRUCTION, "Second try.", STEP_CONTINUE_NOTE]);
    expect(fallbacks(result.messages).every((f) => f === null)).toBe(true);
  });

  it("after MAX_COMPACT_TRIES tries, takes them back out, cuts the next request as in trim mode and logs it", async () => {
    expect(MAX_COMPACT_TRIES).toBe(2);
    const { requests, result, order } = await run({ sizes: AT_LINE, summaries: [{ text: "" }] });
    expect(order).toBe(`www${"c".repeat(MAX_COMPACT_TRIES)}ww`);
    expect(result.ok).toBe(true);
    expect(result.messages.some((m) => m.compaction)).toBe(false);
    const after = requests.slice(3 + MAX_COMPACT_TRIES);
    expect(after[0].keepAll).toBeUndefined();
    // Only that one request: the next goes back to keeping everything.
    expect(after[1].keepAll).toBe(true);
    // The trimmed request's reply records the fallback; no other reply does.
    expect(fallbacks(result.messages)).toEqual([null, null, null, { tries: MAX_COMPACT_TRIES, reason: "no summary" }, null]);
  });

  it("the same when the request fails, and when the summary keeps calling tools", async () => {
    const failed = await run({ sizes: AT_LINE, summaries: [{ fail: true }] });
    expect(failed.order).toBe(`www${"c".repeat(MAX_COMPACT_TRIES)}ww`);
    expect(failed.result.ok).toBe(true);
    expect(failed.result.messages.some((m) => m.compaction)).toBe(false);
    expect(fallbacks(failed.result.messages)[3]).toEqual({ tries: MAX_COMPACT_TRIES, reason: "request failed" });
    const calls = await run({ sizes: AT_LINE, summaries: [{ call: true }] });
    expect(calls.order).toBe(`www${"c".repeat(MAX_COMPACT_ROUNDS * MAX_COMPACT_TRIES)}ww`);
    expect(calls.result.messages.some((m) => m.compaction)).toBe(false);
    expect(calls.requests[3 + MAX_COMPACT_ROUNDS * MAX_COMPACT_TRIES].keepAll).toBeUndefined();
    expect(fallbacks(calls.result.messages)[3]).toEqual({ tries: MAX_COMPACT_TRIES, reason: "no summary" });
  });

  it("makes no request without an instruction (tried once), or when it can't be read (tried again)", async () => {
    const none = await run({ sizes: AT_LINE, instruction: null });
    expect(none.order).toBe("wwwww");
    expect(none.requests[3].keepAll).toBeUndefined();
    expect(fallbacks(none.result.messages)[3]).toEqual({ tries: 1, reason: "no instruction" });
    let reads = 0;
    const unreadable = await run({ sizes: AT_LINE, instruction: () => (reads++, Promise.reject(new Error("missing file"))) });
    expect(unreadable.order).toBe("wwwww");
    expect(reads).toBe(MAX_COMPACT_TRIES);
    expect(fallbacks(unreadable.result.messages)[3]).toEqual({ tries: MAX_COMPACT_TRIES, reason: "instruction unreadable" });
  });

  it("a step with no failure, and trim mode, log no fallback", async () => {
    for (const stepContext of ["compact", "trim"] as const) {
      const { result } = await run({ sizes: AT_LINE, stepContext });
      expect(result.messages.some((m) => m.replyLog && "compactionFallback" in m.replyLog)).toBe(false);
    }
  });
});

describe("trim mode and chat replies are unchanged", () => {
  it("trim: no compaction and no keepAll, at the line or past it", async () => {
    for (const stepContext of ["trim", null] as const) {
      const { requests, order, result } = await run({ sizes: AT_LINE, stepContext });
      expect(order).toBe("wwwww");
      expect(requests.some((r) => "keepAll" in r)).toBe(false);
      expect(result.messages.some((m) => m.compaction)).toBe(false);
    }
  });

  it("a chat reply given compact: no compaction, no keepAll", async () => {
    const { requests, order } = await run({ sizes: AT_LINE, planStep: null });
    expect(order).toBe("wwwww");
    expect(requests.some((r) => "keepAll" in r)).toBe(false);
  });
});
