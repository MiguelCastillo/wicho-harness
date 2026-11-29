import { describe, it, expect, vi } from "vitest";
import type { ChatMessage } from "../../types/index";
import { ANSWER_CHECK_PROMPT, checkAnswer, parseAnswerVerdict } from "../answerCheck";

describe("parseAnswerVerdict", () => {
  it("reads OK", () => {
    expect(parseAnswerVerdict("OK")).toEqual({ ok: true });
    expect(parseAnswerVerdict("**OK**")).toEqual({ ok: true });
    expect(parseAnswerVerdict("I read the file.\n\nOK")).toEqual({ ok: true });
  });

  it("reads FIX anywhere, and it wins over OK", () => {
    expect(parseAnswerVerdict("FIX: say that a second plan reuses the thread")).toEqual({
      ok: false,
      fix: "say that a second plan reuses the thread",
    });
    expect(parseAnswerVerdict("OK\n`FIX: the default is wrong`")).toEqual({ ok: false, fix: "the default is wrong" });
    expect(parseAnswerVerdict("**Fix:** answer the question first")).toEqual({ ok: false, fix: "answer the question first" });
  });

  it("gives null when there is no clear answer", () => {
    expect(parseAnswerVerdict("")).toBeNull();
    expect(parseAnswerVerdict("NOT OK")).toBeNull();
    expect(parseAnswerVerdict("The reply looks ok to me")).toBeNull();
    expect(parseAnswerVerdict("FIX:")).toBeNull();
  });
});

describe("ANSWER_CHECK_PROMPT", () => {
  it("states the answered-when test and the one-line verdict", () => {
    expect(ANSWER_CHECK_PROMPT).toContain("direct answer to the question first");
    expect(ANSWER_CHECK_PROMPT).toContain("rest on what was looked at");
    expect(ANSWER_CHECK_PROMPT).toContain("a read-only look couldn't settle");
    expect(ANSWER_CHECK_PROMPT).toContain("is corrected");
    expect(ANSWER_CHECK_PROMPT).toContain("OK, or `FIX: <");
  });
});

describe("checkAnswer", () => {
  const reply: ChatMessage[] = [
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "grep", arguments: JSON.stringify({ pattern: "isFreshPlan" }) }] },
    { role: "tool", toolCallId: "c1", content: "shared/harness/planThread.ts:10: export function isFreshPlan" },
    { role: "assistant", content: "Yes, every plan gets a new thread." },
  ];
  const cfg = (read: (c: { name: string }) => Promise<string>) => ({ connectorId: "c", model: "m", tools: [{ t: 1 }], read: read as any });

  it("reads with a tool, then answers FIX", async () => {
    const answers = [
      { text: "", toolCalls: [{ id: "r1", name: "read_file", arguments: '{"path":"shared/harness/planThread.ts"}' }] },
      { text: "FIX: a second plan in a thread reuses it; isFreshPlan says so", toolCalls: [] },
    ];
    const streamChat = vi.fn(async (_req: any, onDelta: (d: { content?: string }) => void) => {
      const a = answers.shift()!;
      onDelta({ content: a.text });
      return { toolCalls: a.toolCalls };
    });
    const read = vi.fn(async () => "function isFreshPlan() {}");
    const r = await checkAnswer({ streamChat } as any, cfg(read), "Does a second plan get a new thread?", "", reply, new AbortController().signal);

    expect(r.verdict).toBe("fix");
    expect(r.fix).toBe("a second plan in a thread reuses it; isFreshPlan says so");
    expect(r.rounds).toBe(2);
    expect(r.ms).toBeGreaterThanOrEqual(0);
    expect(read).toHaveBeenCalledTimes(1);

    const first = streamChat.mock.calls[0][0];
    expect(first.purpose).toEqual({ kind: "answerCheck", round: 0 });
    expect(streamChat.mock.calls[1][0].purpose).toEqual({ kind: "answerCheck", round: 1 });
    const sent: string = first.messages.find((m: ChatMessage) => m.role === "user").content;
    expect(sent).toContain("The question:\nDoes a second plan get a new thread?");
    expect(sent).toContain("$ grep isFreshPlan");
    expect(sent).toContain("The reply:\nYes, every plan gets a new thread.");
    // The tool's result goes back to the check.
    expect(streamChat.mock.calls[1][0].messages.at(-1)).toEqual({ role: "tool", toolCallId: "r1", content: "function isFreshPlan() {}" });
  });

  it("refuses tools that aren't read-only", async () => {
    const answers = [
      { text: "", toolCalls: [{ id: "w1", name: "write_file", arguments: "{}" }] },
      { text: "OK", toolCalls: [] },
    ];
    const streamChat = vi.fn(async (_req: any, onDelta: (d: { content?: string }) => void) => {
      const a = answers.shift()!;
      onDelta({ content: a.text });
      return { toolCalls: a.toolCalls };
    });
    const read = vi.fn(async () => "x");
    const r = await checkAnswer({ streamChat } as any, cfg(read), "q", "", reply, new AbortController().signal);
    expect(r.verdict).toBe("ok");
    expect(read).not.toHaveBeenCalled();
    expect(streamChat.mock.calls[1][0].messages.at(-1).content).toContain("isn't available to the check");
  });

  it("calls an answer it can't read unclear", async () => {
    const streamChat = vi.fn(async (_req: any, onDelta: (d: { content?: string }) => void) => {
      onDelta({ content: "Looks mostly fine." });
      return { toolCalls: [] };
    });
    const r = await checkAnswer({ streamChat } as any, cfg(async () => ""), "q", "", reply, new AbortController().signal);
    expect(r).toMatchObject({ verdict: "unclear", rounds: 1 });
    expect(r.fix).toBeUndefined();
  });

  it("stops reading after 8 rounds and asks without tools", async () => {
    const streamChat = vi.fn(async (req: any, onDelta: (d: { content?: string }) => void) => {
      if (req.tools) return { toolCalls: [{ id: `r${req.purpose.round}`, name: "grep", arguments: "{}" }] };
      onDelta({ content: "OK" });
      return { toolCalls: [] };
    });
    const r = await checkAnswer({ streamChat } as any, cfg(async () => ""), "q", "", reply, new AbortController().signal);
    expect(r).toMatchObject({ verdict: "ok", rounds: 9 });
    expect(streamChat.mock.calls.at(-1)![0].tools).toBeUndefined();
  });

  it("sums the tokens each round reported", async () => {
    const answers = [
      {
        text: "",
        toolCalls: [{ id: "r1", name: "grep", arguments: "{}" }],
        usage: { contextTokens: 0, inputTokens: 1200, outputTokens: 40, cacheReadTokens: 3000, cacheWriteTokens: 500 },
      },
      { text: "OK", toolCalls: [], usage: { contextTokens: 0, inputTokens: 300, outputTokens: 5, cacheReadTokens: 4200 } },
    ];
    const streamChat = vi.fn(async (_req: any, onDelta: (d: { content?: string }) => void) => {
      const a = answers.shift()!;
      onDelta({ content: a.text });
      return { toolCalls: a.toolCalls, usage: a.usage };
    });
    const r = await checkAnswer({ streamChat } as any, cfg(async () => "x"), "q", "", reply, new AbortController().signal);
    expect(r.verdict).toBe("ok");
    expect(r.usage).toEqual({ input: 1500, output: 45, cacheRead: 7200, cacheWrite: 500 });
  });

  it("leaves usage out when the provider gave no counts", async () => {
    const answers = [
      { text: "", toolCalls: [{ id: "r1", name: "grep", arguments: "{}" }], usage: { contextTokens: 900 } },
      { text: "FIX: answer first", toolCalls: [] },
    ];
    const streamChat = vi.fn(async (_req: any, onDelta: (d: { content?: string }) => void) => {
      const a = answers.shift()!;
      onDelta({ content: a.text });
      return { toolCalls: a.toolCalls, usage: (a as any).usage };
    });
    const r = await checkAnswer({ streamChat } as any, cfg(async () => "x"), "q", "", reply, new AbortController().signal);
    expect(r.verdict).toBe("fix");
    expect("usage" in r).toBe(false);
  });
});
