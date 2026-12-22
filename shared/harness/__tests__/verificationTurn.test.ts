// Verification inside the turn loop: when a main-chat reply ends it is
// verified once; a FIX adds one verification correction and one more reply, and
// OK or unclear add nothing. Plan steps, side questions and compaction are
// never verified.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";
import type { VerificationResult, ChatMessage } from "../../types/index";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../agent";
import { verificationCorrectionPrompt } from "../verification";

// Each model call answers with the next text, and no tool calls.
function answers(...texts: string[]) {
  for (const t of texts) {
    mockStream.mockImplementationOnce(async (_req: unknown, onDelta: (d: { content?: string }) => void) => {
      onDelta({ content: t });
      return { toolCalls: [], usage: undefined };
    });
  }
}

function setup(verdicts: VerificationResult[], patch: Partial<RunTurnConfig> = {}) {
  const asked: { question: string; chatSoFar: string; reply: ChatMessage[] }[] = [];
  const verifyAnswer = vi.fn(async (question: string, chatSoFar: string, reply: ChatMessage[]) => {
    asked.push({ question, chatSoFar, reply });
    return verdicts.shift() ?? { verdict: "ok" as const, rounds: 1, ms: 1 };
  });
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true,
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
    planAnchor: null, planContext: null, planSummary: null,
    verifyAnswer,
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: true, verifyAnswers: true,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [{ role: "user", content: "earlier question" }, { role: "assistant", content: "earlier answer" }],
    forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "the question",
    ...patch,
  };
  return { config, cb: cb as RunTurnCallbacks, verifyAnswer, asked };
}

const ok: VerificationResult = { verdict: "ok", rounds: 2, ms: 10 };
const unclear: VerificationResult = { verdict: "unclear", rounds: 1, ms: 5 };
const fix: VerificationResult = { verdict: "fix", fix: "The reply never read the file it quotes.", rounds: 3, ms: 20 };

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("verification in a turn", () => {
  it("verifies a main-chat reply once, with the question, the chat so far and the reply", async () => {
    answers("the answer");
    const t = setup([ok]);
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(t.verifyAnswer).toHaveBeenCalledTimes(1);
    expect(t.asked[0].question).toBe("the question");
    expect(t.asked[0].chatSoFar).toContain("earlier answer");
    expect(t.asked[0].reply.map((m) => m.content)).toEqual(["the answer"]);
  });

  it.each([["ok", ok], ["unclear", unclear]] as const)("%s saves the result on the reply and adds nothing", async (_n, v) => {
    answers("the answer");
    const t = setup([v]);
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(1);
    expect(r.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(r.messages.at(-1)!.answerCheck).toEqual(v);
  });

  it("a fix adds one correction and one more reply, and the first reply stays", async () => {
    answers("wrong answer", "corrected answer");
    const t = setup([fix, fix]);
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(mockStream).toHaveBeenCalledTimes(2);
    expect(t.verifyAnswer).toHaveBeenCalledTimes(1);
    const mine = r.messages.slice(2);
    expect(mine.map((m) => [m.role, m.content])).toEqual([
      ["user", "the question"],
      ["assistant", "wrong answer"],
      ["user", verificationCorrectionPrompt(fix.fix!, "the question")],
      ["assistant", "corrected answer"],
    ]);
    expect(mine[1].answerCheck).toEqual(fix);
    expect(mine[2].answerCheck).toEqual(fix);
    expect(mine[3].answerCheck).toBeUndefined();
    // The correction is sent to the model as a user message.
    const sent = mockStream.mock.calls[1][0].messages as ChatMessage[];
    expect(sent.at(-1)).toMatchObject({ role: "user", content: verificationCorrectionPrompt(fix.fix!, "the question") });
  });

  it("the correction repeats the user's question and asks to answer it first", async () => {
    answers("wrong answer", "corrected answer");
    const t = setup([fix]);
    const r = await runTurn(t.config, t.cb);
    const correction = r.messages.slice(2)[2].content;
    expect(correction).toContain(fix.fix!);
    expect(correction).toContain('"the question"');
    expect(correction).toMatch(/answer that question fully first/);
    expect(correction).toMatch(/what changed/);
  });

  it("the correction cuts a long question short", () => {
    const long = "x".repeat(1000);
    const msg = verificationCorrectionPrompt("f", long);
    expect(msg).toContain("x".repeat(300));
    expect(msg).not.toContain("x".repeat(301));
  });

  it.each([
    ["a plan step", { planStep: "s1", planning: false }],
    ["a side question", { aside: true, planning: false }],
    ["a compaction", { compact: true }],
    ["the setting off", { verifyAnswers: false }],
    ["tools off", { toolsOn: false }],
  ] as const)("is skipped for %s", async (_n, patch) => {
    answers("the answer");
    const t = setup([fix], patch as Partial<RunTurnConfig>);
    const r = await runTurn(t.config, t.cb);
    expect(t.verifyAnswer).not.toHaveBeenCalled();
    expect(mockStream).toHaveBeenCalledTimes(1);
    expect(r.messages.some((m) => m.answerCheck)).toBe(false);
  });

  describe("puts the verifying mark on the reply while it is verified", () => {
    // What the page was shown last before the check started, and after.
    function watch(t: ReturnType<typeof setup>) {
      const shown: ChatMessage[][] = [];
      t.cb.setMessages = (msgs) => shown.push(msgs);
      let during: ChatMessage[] | undefined;
      const inner = t.verifyAnswer.getMockImplementation()!;
      t.verifyAnswer.mockImplementation(async (...args) => {
        during = shown.at(-1);
        return inner(...args);
      });
      return { shown, during: () => during };
    }

    it.each([["ok", ok], ["unclear", unclear], ["fix", fix]] as const)("%s: on during the check, off after", async (_n, v) => {
      answers("the answer", "corrected answer");
      const t = setup([v]);
      const w = watch(t);
      const r = await runTurn(t.config, t.cb);
      expect(w.during()!.at(-1)).toMatchObject({ role: "assistant", content: "the answer", answerChecking: true });
      // What the check itself is handed carries no mark.
      expect(t.asked[0].reply.some((m) => "answerChecking" in m)).toBe(false);
      expect(r.messages.some((m) => "answerChecking" in m)).toBe(false);
      expect(w.shown.at(-1)!.some((m) => "answerChecking" in m)).toBe(false);
    });

    it("off after a verification that throws", async () => {
      answers("the answer");
      const t = setup([]);
      const w = watch(t);
      t.verifyAnswer.mockImplementationOnce(async () => {
        expect(w.shown.at(-1)!.at(-1)!.answerChecking).toBe(true);
        throw new Error("down");
      });
      const r = await runTurn(t.config, t.cb);
      expect(t.verifyAnswer).toHaveBeenCalledTimes(1);
      expect(r.messages.some((m) => "answerChecking" in m)).toBe(false);
      expect(w.shown.at(-1)!.some((m) => "answerChecking" in m)).toBe(false);
    });

    it("off after a stop during verification", async () => {
      answers("the answer");
      const t = setup([]);
      const w = watch(t);
      t.verifyAnswer.mockImplementationOnce(async () => {
        t.config.controller.abort();
        return ok;
      });
      const r = await runTurn(t.config, t.cb);
      expect(r.messages.some((m) => "answerChecking" in m)).toBe(false);
      expect(w.shown.at(-1)!.some((m) => "answerChecking" in m)).toBe(false);
    });
  });

  it("a verification that fails to run leaves the reply as it is", async () => {
    answers("the answer");
    const t = setup([]);
    t.verifyAnswer.mockRejectedValueOnce(new Error("down"));
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(mockStream).toHaveBeenCalledTimes(1);
    expect(r.messages.some((m) => m.answerCheck)).toBe(false);
  });
});
