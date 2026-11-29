// The chat answer check inside the turn loop: when a main-chat reply ends it
// is checked once; a FIX adds one correction message and one more reply, and
// OK or unclear add nothing. Plan steps, side questions and compaction are
// never checked.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";
import type { AnswerCheckResult, ChatMessage } from "../../types/index";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn } from "../agent";
import { answerFixPrompt } from "../answerCheck";

// Each model call answers with the next text, and no tool calls.
function answers(...texts: string[]) {
  for (const t of texts) {
    mockStream.mockImplementationOnce(async (_req: unknown, onDelta: (d: { content?: string }) => void) => {
      onDelta({ content: t });
      return { toolCalls: [], usage: undefined };
    });
  }
}

function setup(verdicts: AnswerCheckResult[], patch: Partial<RunTurnConfig> = {}) {
  const asked: { question: string; chatSoFar: string; reply: ChatMessage[] }[] = [];
  const checkAnswer = vi.fn(async (question: string, chatSoFar: string, reply: ChatMessage[]) => {
    asked.push({ question, chatSoFar, reply });
    return verdicts.shift() ?? { verdict: "ok" as const, rounds: 1, ms: 1 };
  });
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true,
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
    planAnchor: null, planContext: null, planSummary: null,
    checkAnswer,
  };
  const config: RunTurnConfig = {
    connectorId: "c", model: "m", toolsOn: true, modelOptions: {}, planning: true, checkAnswers: true,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [{ role: "user", content: "earlier question" }, { role: "assistant", content: "earlier answer" }],
    forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "the question",
    ...patch,
  };
  return { config, cb: cb as RunTurnCallbacks, checkAnswer, asked };
}

const ok: AnswerCheckResult = { verdict: "ok", rounds: 2, ms: 10 };
const unclear: AnswerCheckResult = { verdict: "unclear", rounds: 1, ms: 5 };
const fix: AnswerCheckResult = { verdict: "fix", fix: "The reply never read the file it quotes.", rounds: 3, ms: 20 };

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("the chat answer check in a turn", () => {
  it("checks a main-chat reply once, with the question, the chat so far and the reply", async () => {
    answers("the answer");
    const t = setup([ok]);
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(t.checkAnswer).toHaveBeenCalledTimes(1);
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
    expect(t.checkAnswer).toHaveBeenCalledTimes(1);
    const mine = r.messages.slice(2);
    expect(mine.map((m) => [m.role, m.content])).toEqual([
      ["user", "the question"],
      ["assistant", "wrong answer"],
      ["user", answerFixPrompt(fix.fix!)],
      ["assistant", "corrected answer"],
    ]);
    expect(mine[1].answerCheck).toEqual(fix);
    expect(mine[2].answerCheck).toEqual(fix);
    expect(mine[3].answerCheck).toBeUndefined();
    // The correction is sent to the model as a user message.
    const sent = mockStream.mock.calls[1][0].messages as ChatMessage[];
    expect(sent.at(-1)).toMatchObject({ role: "user", content: answerFixPrompt(fix.fix!) });
  });

  it.each([
    ["a plan step", { planStep: "s1", planning: false }],
    ["a side question", { aside: true, planning: false }],
    ["a compaction", { compact: true }],
    ["the setting off", { checkAnswers: false }],
    ["tools off", { toolsOn: false }],
  ] as const)("is skipped for %s", async (_n, patch) => {
    answers("the answer");
    const t = setup([fix], patch as Partial<RunTurnConfig>);
    const r = await runTurn(t.config, t.cb);
    expect(t.checkAnswer).not.toHaveBeenCalled();
    expect(mockStream).toHaveBeenCalledTimes(1);
    expect(r.messages.some((m) => m.answerCheck)).toBe(false);
  });

  it("a check that fails to run leaves the reply as it is", async () => {
    answers("the answer");
    const t = setup([]);
    t.checkAnswer.mockRejectedValueOnce(new Error("down"));
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(mockStream).toHaveBeenCalledTimes(1);
    expect(r.messages.some((m) => m.answerCheck)).toBe(false);
  });
});
