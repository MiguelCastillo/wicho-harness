import { describe, expect, it } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";
import { runTurn } from "../agent";
import { CHAT_CONTINUE_NOTE, COMPACT_REFUSAL, COMPACT_SHARE, compactReplyLimit, MAX_COMPACT_ROUNDS, MAX_COMPACT_TRIES, STEP_CONTINUE_NOTE, stepHistory } from "../compact";
import { windowFullError } from "../helpers";
import { tokensOf } from "../toolResults";
import type { Host } from "../host";
import type { ChatMessage, ChatRequest, Usage } from "../../types/index";

// Compaction inside a reply (compact.ts), always on, for a chat reply and a
// plan step alike, with smart trimming on or off: between two tool rounds,
// when the next request would reach 92% of the window, the reply asks for a
// summary first and goes on from it. Only when every try fails does it stop
// with the window-full failure. No model and no server: a fake host answers
// every request.

const WINDOW = 100_000;
const FULL = COMPACT_SHARE * WINDOW; // 92,000
const INSTRUCTION = "Write a summary of the work so far.";
const RESULT_CHARS = 100; // 25 estimated tokens a result

// The last message of a compaction request is the instruction, or the refusal
// of a call the summary made; a work request right after one ends with the note.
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
  smartTrimming?: boolean | null;
  planStep?: string | null;
  // What each compaction request answers, in order: text, or a tool call.
  // `cut`: text that stopped at the output limit (the wire's cutAtLimit).
  summaries?: ({ text: string } | { call: true } | { fail: true } | { cut: string })[];
  instruction?: (() => Promise<string>) | null;
}

async function run({ sizes = [], rounds = 4, resultChars = RESULT_CHARS, contextSize = WINDOW, smartTrimming = false, planStep = "s1", summaries = [{ text: "The summary." }], instruction }: Run = {}) {
  const requests: ChatRequest[] = [];
  const usages: { u: Usage | undefined; round?: string }[] = [];
  const ran: string[] = [];
  const forgot: string[] = [];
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
        if ("cut" in answer) {
          onDelta({ content: answer.cut });
          return { toolCalls: [], usage, stopReason: "length", cutAtLimit: true };
        }
        onDelta({ content: answer.text });
        return { toolCalls: [], usage };
      }
      const n = work++;
      const size = sizes[n];
      // Nothing is cut by this fake: every result it was sent is kept.
      const kept = req.messages.filter((m) => m.role === "tool").reduce((t, m) => t + tokensOf(m.content.length), 0);
      const usage = size === undefined ? undefined : ({ contextTokens: size, inputTokens: 10, outputTokens: 2, keptResultTokens: kept } as Usage);
      if (n >= rounds) {
        onDelta({ content: "All done." });
        return { toolCalls: [], usage };
      }
      return { toolCalls: [{ id: `c${n}`, name: "run_command", arguments: JSON.stringify({ command: `echo ${n}` }) }], usage };
    },
    runTool: async (call) => {
      ran.push(call.id);
      return { result: `${String.fromCharCode(97 + ran.length)}:`.padEnd(resultChars, "x") };
    },
    forgetReads: (id) => forgot.push(id),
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
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [{ name: "run_command" }], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "Do the work",
    ...(contextSize ? { contextSize } : {}),
    ...(planStep ? { planStep } : {}),
    ...(typeof smartTrimming === "boolean" ? { smartTrimming } : {}),
  };
  const result = await runTurn(config, cb as RunTurnCallbacks);
  // Each request's kind, in order: "w" for the reply's work, "c" for a compaction.
  const order = requests.map((r) => (isCompaction(r) ? "c" : "w")).join("");
  return { requests, usages, ran, forgot, result, order };
}

// The third reply's count plus its result (25 tokens) passes 92% of the window
// by one token; nothing in these runs can be cut away, so trimming on or off
// both see the next request there.
const AT_FULL = [20_000, 50_000, FULL - 24, 30_000, 30_000];
const BELOW_FULL = [20_000, 50_000, FULL - 26, 30_000, 30_000];

const cases = [
  { who: "a plan step", planStep: "s1", note: STEP_CONTINUE_NOTE },
  { who: "a chat reply", planStep: null, note: CHAT_CONTINUE_NOTE },
] as const;

for (const { who, planStep, note } of cases) {
  for (const smartTrimming of [false, true]) {
    const trimming = smartTrimming ? "on" : "off";
    const base = { planStep, smartTrimming };
    const own = planStep ? { planStep } : {};

    describe(`${who}, smart trimming ${trimming}: compaction at 92% of the window`, () => {
      it("asks for the summary before the request that would reach the line, and goes on from it", async () => {
        const { order, result } = await run({ ...base, sizes: AT_FULL });
        expect(result.ok).toBe(true);
        expect(order).toBe("wwwcww");
      });

      it("not below the line", async () => {
        const { order } = await run({ ...base, sizes: BELOW_FULL });
        expect(order).toBe("wwwww");
      });

      it(`its requests, the compaction's too, ${smartTrimming ? "cut (no keepAll)" : "keep everything (keepAll)"}`, async () => {
        const { requests } = await run({ ...base, sizes: AT_FULL });
        expect(requests.some(isCompaction)).toBe(true);
        expect(requests.every((r) => (r.keepAll === true) === !smartTrimming)).toBe(true);
      });

      it("sends the compaction as the reply's own request: system prompt, tools, purpose, the instruction last", async () => {
        const { requests } = await run({ ...base, sizes: AT_FULL });
        const c = requests.find(isCompaction)!;
        expect(c.messages[0]).toMatchObject({ role: "system", content: "sys" });
        expect(c.tools).toEqual([{ name: "run_command" }]);
        expect(c.purpose.kind).toBe(requests[0].purpose.kind);
        expect(c.purpose.kind).toBe(planStep ? "planStep" : requests[0].purpose.kind);
        expect(c.messages.at(-1)).toMatchObject({ role: "user", content: INSTRUCTION, compaction: true, ...own });
        // The round before it is whole: its call and result are just before the instruction.
        expect(c.messages.at(-2)).toMatchObject({ role: "tool", toolCallId: "c2" });
      });

      it("keeps the request and the summary as compaction messages, and every other message", async () => {
        const { result } = await run({ ...base, sizes: AT_FULL });
        const at = result.messages.findIndex((m) => m.compaction);
        expect(result.messages[at]).toMatchObject({ role: "user", content: INSTRUCTION, compaction: true, ...own });
        expect(result.messages[at + 1]).toMatchObject({ role: "assistant", content: "The summary.", compaction: true, ...own });
        if (!planStep) expect(result.messages[at].planStep).toBeUndefined();
        expect(result.messages[0]).toMatchObject({ role: "user", content: "Do the work" });
        expect(result.messages.slice(0, at).filter((m) => m.role === "tool").map((m) => m.toolCallId)).toEqual(["c0", "c1", "c2"]);
        expect(result.messages.slice(at + 2).some((m) => m.compaction)).toBe(false);
        expect(result.messages.at(-1)).toMatchObject({ role: "assistant", content: "All done." });
      });

      it("then sends the opening message, the request, the summary and the note, and only what came after", async () => {
        const { requests, result } = await run({ ...base, sizes: AT_FULL });
        expect(requests[4].messages.map((m) => ({ role: m.role, content: m.content }))).toEqual([
          { role: "system", content: "sys" },
          { role: "user", content: "Do the work" },
          { role: "user", content: INSTRUCTION },
          { role: "assistant", content: "The summary." },
          { role: "user", content: note },
        ]);
        expect(requests[5].messages.filter((m) => m.role === "tool").map((m) => m.toolCallId)).toEqual(["c3"]);
        // The saved messages keep everything; the note is never saved.
        expect(result.messages.filter((m) => m.role === "tool").map((m) => m.toolCallId)).toEqual(["c0", "c1", "c2", "c3"]);
        expect(result.messages.some((m) => m.content === note)).toBe(false);
      });

      it("a second compaction starts from the first summary, and the reply then from the second", async () => {
        const sizes = [20_000, 50_000, FULL - 24, FULL - 24, 30_000, 30_000];
        const { requests, order } = await run({ ...base, sizes, rounds: 5, summaries: [{ text: "First." }, { text: "Second." }] });
        expect(order).toBe("wwwcwcww");
        expect(requests[5].messages.map((m) => m.content).slice(0, 5)).toEqual(["sys", "Do the work", INSTRUCTION, "First.", note]);
        expect(requests[6].messages.map((m) => m.content)).toEqual(["sys", "Do the work", INSTRUCTION, "Second.", note]);
      });

      it("reports the compaction's usage as round compaction, and forgets the session's reads once", async () => {
        const { usages, forgot } = await run({ ...base, sizes: AT_FULL });
        expect(usages.filter((x) => x.round === "compaction")).toEqual([{ u: expect.objectContaining({ contextTokens: 60_000 }), round: "compaction" }]);
        expect(forgot).toEqual(["a"]);
      });

      it("refuses a tool the summary calls without running it, asks again, and leaves the refusal out after", async () => {
        const { ran, result, order, requests } = await run({ ...base, sizes: AT_FULL, summaries: [{ call: true }, { text: "From what I know." }] });
        expect(order).toBe("wwwccww");
        expect(ran).toEqual(["c0", "c1", "c2", "c3"]);
        expect(result.messages.find((m) => m.role === "tool" && m.compaction)).toMatchObject({ content: `Error: ${COMPACT_REFUSAL}` });
        expect(requests[5].messages.some((m) => m.role === "tool" && m.compaction)).toBe(false);
      });

      it("a try with no summary is tried again, and one that gets it is used", async () => {
        const { result, order } = await run({ ...base, sizes: AT_FULL, summaries: [{ text: "" }, { text: "Second try." }] });
        expect(order).toBe("wwwccww");
        expect(result.ok).toBe(true);
        expect(result.messages.filter((m) => m.compaction).map((m) => m.content)).toEqual([INSTRUCTION, "Second try."]);
      });

      it(`fails after MAX_COMPACT_TRIES tries: takes them back out and stops with the window-full failure`, async () => {
        expect(MAX_COMPACT_TRIES).toBe(2);
        const made = 3;
        const failure = windowFullError(made, !!planStep);
        for (const summaries of [[{ text: "" }], [{ fail: true as const }]]) {
          const { result, order, forgot } = await run({ ...base, sizes: AT_FULL, summaries });
          expect(order).toBe(`www${"c".repeat(MAX_COMPACT_TRIES)}`);
          expect(result.ok).toBe(false);
          expect(result.error).toContain(failure);
          expect(result.messages.some((m) => m.compaction)).toBe(false);
          expect(forgot).toEqual([]);
        }
        const calls = await run({ ...base, sizes: AT_FULL, summaries: [{ call: true }] });
        expect(calls.order).toBe(`www${"c".repeat(MAX_COMPACT_ROUNDS * MAX_COMPACT_TRIES)}`);
        expect(calls.result.ok).toBe(false);
      });

      it("limits the compaction's output so it fits what the window has left; work requests get no limit", async () => {
        const { requests } = await run({ ...base, sizes: AT_FULL });
        const [compaction, ...others] = [requests.find(isCompaction)!, ...requests.filter((r) => !isCompaction(r))];
        expect(compaction.maxOutput).toBe(compactReplyLimit(WINDOW));
        expect(others.every((r) => r.maxOutput === undefined)).toBe(true);
      });

      it("a summary cut off by the limit is a failed try: taken back out, and tried again", async () => {
        const { result, order } = await run({ ...base, sizes: AT_FULL, summaries: [{ cut: "Half a summ" }, { text: "Whole summary." }] });
        expect(order).toBe("wwwccww");
        expect(result.ok).toBe(true);
        expect(result.messages.filter((m) => m.compaction).map((m) => m.content)).toEqual([INSTRUCTION, "Whole summary."]);
        expect(result.messages.some((m) => m.content === "Half a summ")).toBe(false);
      });

      it("every try cut off by the limit: the window-full failure, nothing kept", async () => {
        const { result, order, forgot } = await run({ ...base, sizes: AT_FULL, summaries: [{ cut: "Half a summ" }] });
        expect(order).toBe(`www${"c".repeat(MAX_COMPACT_TRIES)}`);
        expect(result.ok).toBe(false);
        expect(result.error).toContain(windowFullError(3, !!planStep));
        expect(result.messages.some((m) => m.compaction)).toBe(false);
        expect(forgot).toEqual([]);
      });

      it("stops at once, with no request, without an instruction; tries again when it can't be read", async () => {
        const none = await run({ ...base, sizes: AT_FULL, instruction: null });
        expect(none.order).toBe("www");
        expect(none.result.error).toContain(windowFullError(3, !!planStep));
        let reads = 0;
        const unreadable = await run({ ...base, sizes: AT_FULL, instruction: () => (reads++, Promise.reject(new Error("missing file"))) });
        expect(unreadable.order).toBe("www");
        expect(reads).toBe(MAX_COMPACT_TRIES);
        expect(unreadable.result.ok).toBe(false);
      });
    });
  }

  describe(`${who}, with no real count reported`, () => {
    // 8,000-character results: 2,000 estimated tokens each, on a 10,000
    // window (the line at 9,200). The fifth result takes the next request past it.
    it("trimming off measures the whole next request estimated", async () => {
      const { order } = await run({ planStep, smartTrimming: false, contextSize: 10_000, resultChars: 8_000, rounds: 6 });
      expect(order.indexOf("c")).toBe(5);
    });

    it("trimming on never compacts or stops on an estimate: the request is cut first", async () => {
      const { order, result } = await run({ planStep, smartTrimming: true, contextSize: 10_000, resultChars: 8_000, rounds: 6 });
      expect(order).not.toContain("c");
      expect(result.ok).toBe(true);
    });
  });
}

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

describe("turns that never compact inside themselves", () => {
  it("no reply log records a fallback any more", async () => {
    const { result } = await run({ sizes: AT_FULL, summaries: [{ text: "" }] });
    expect(result.messages.some((m) => m.replyLog && "compactionFallback" in m.replyLog)).toBe(false);
  });
});
