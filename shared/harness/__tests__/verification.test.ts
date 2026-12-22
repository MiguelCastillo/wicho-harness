import { describe, it, expect, vi } from "vitest";
import type { ChatMessage } from "../../types/index";
import { VERIFICATION_ANSWER_NOW, VERIFICATION_PROMPT, verifyAnswer, parseVerificationVerdict } from "../verification";

describe("parseVerificationVerdict", () => {
  it("reads OK", () => {
    expect(parseVerificationVerdict("OK")).toEqual({ ok: true });
    expect(parseVerificationVerdict("**OK**")).toEqual({ ok: true });
    expect(parseVerificationVerdict("I read the file.\n\nOK")).toEqual({ ok: true });
  });

  it("reads FIX anywhere, and it wins over OK", () => {
    expect(parseVerificationVerdict("FIX: say that a second plan reuses the thread")).toEqual({
      ok: false,
      fix: "say that a second plan reuses the thread",
    });
    expect(parseVerificationVerdict("OK\n`FIX: the default is wrong`")).toEqual({ ok: false, fix: "the default is wrong" });
    expect(parseVerificationVerdict("**Fix:** answer the question first")).toEqual({ ok: false, fix: "answer the question first" });
  });

  it("gives null when there is no clear answer", () => {
    expect(parseVerificationVerdict("")).toBeNull();
    expect(parseVerificationVerdict("NOT OK")).toBeNull();
    expect(parseVerificationVerdict("The reply looks ok to me")).toBeNull();
    expect(parseVerificationVerdict("FIX:")).toBeNull();
  });
});

describe("VERIFICATION_PROMPT", () => {
  it("states the answered-when test and the one-line verdict", () => {
    expect(VERIFICATION_PROMPT).toContain("direct answer to the question first");
    expect(VERIFICATION_PROMPT).toContain("rest on what was looked at");
    expect(VERIFICATION_PROMPT).toContain("a read-only look couldn't settle");
    expect(VERIFICATION_PROMPT).toContain("is corrected");
    expect(VERIFICATION_PROMPT).toContain("OK, or `FIX: <");
  });

  it("checks every part of the question first, and a missing part wins over a fact fix", () => {
    expect(VERIFICATION_PROMPT).toContain("list each thing the user asked: every question and every request");
    expect(VERIFICATION_PROMPT).toContain("answers each one directly, with the answer first");
    expect(VERIFICATION_PROMPT).toContain("only describes corrections or what changed");
    expect(VERIFICATION_PROMPT).toContain("the FIX names that unanswered part");
    expect(VERIFICATION_PROMPT).toContain("takes priority over any fact fix");
    // The every-part rule comes before the claim checks.
    expect(VERIFICATION_PROMPT.indexOf("list each thing the user asked")).toBeLessThan(
      VERIFICATION_PROMPT.indexOf("Reasoning about what should be true is not checking"),
    );
  });

  it("says reasoning alone is not checking and tools must settle claims", () => {
    expect(VERIFICATION_PROMPT).toContain("Reasoning about what should be true is not checking");
    expect(VERIFICATION_PROMPT).toContain("must be checked with the tools before you judge");
    expect(VERIFICATION_PROMPT).toContain("even when the reply sounds sure");
  });

  it("names the four read-only tools it can use", () => {
    expect(VERIFICATION_PROMPT).toContain("read_file");
    expect(VERIFICATION_PROMPT).toContain("grep");
    expect(VERIFICATION_PROMPT).toContain("find_files");
    expect(VERIFICATION_PROMPT).toContain("list_directory");
  });

  it("counts a read the reply's own tool calls already show", () => {
    expect(VERIFICATION_PROMPT).toContain("if the");
    expect(VERIFICATION_PROMPT).toContain("reply's own tool calls already show the read, that read counts");
  });

  it("treats a claim no read-only tool can settle as unknown, not failure", () => {
    expect(VERIFICATION_PROMPT).toContain("A claim no read-only tool can settle");
    expect(VERIFICATION_PROMPT).toContain("is an unknown, not a failure");
  });
});

describe("verifyAnswer", () => {
  const reply: ChatMessage[] = [
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "grep", arguments: JSON.stringify({ pattern: "isFreshPlan" }) }] },
    { role: "tool", toolCallId: "c1", content: "shared/harness/planThread.ts:10: export function isFreshPlan" },
    { role: "assistant", content: "Yes, every plan gets a new thread." },
  ];
  const cfg = (read: (c: { name: string }) => Promise<string>) => ({ connectorId: "c", kind: "llama" as const, model: "m", tools: [{ t: 1 }], read: read as any });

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
    const r = await verifyAnswer({ streamChat } as any, cfg(read), "Does a second plan get a new thread?", "", reply, new AbortController().signal);

    expect(r.verdict).toBe("fix");
    expect(r.fix).toBe("a second plan in a thread reuses it; isFreshPlan says so");
    expect(r.rounds).toBe(2);
    expect(r.ms).toBeGreaterThanOrEqual(0);
    expect(read).toHaveBeenCalledTimes(1);

    const first = streamChat.mock.calls[0][0];
    expect(first.purpose).toEqual({ kind: "verification", round: 0 });
    expect(streamChat.mock.calls[1][0].purpose).toEqual({ kind: "verification", round: 1 });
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
    const r = await verifyAnswer({ streamChat } as any, cfg(read), "q", "", reply, new AbortController().signal);
    expect(r.verdict).toBe("ok");
    expect(read).not.toHaveBeenCalled();
    expect(streamChat.mock.calls[1][0].messages.at(-1).content).toContain("isn't available to the check");
  });

  it("calls an answer it can't read unclear", async () => {
    const streamChat = vi.fn(async (_req: any, onDelta: (d: { content?: string }) => void) => {
      onDelta({ content: "Looks mostly fine." });
      return { toolCalls: [] };
    });
    const r = await verifyAnswer({ streamChat } as any, cfg(async () => ""), "q", "", reply, new AbortController().signal);
    expect(r).toMatchObject({ verdict: "unclear", rounds: 1 });
    expect(r.fix).toBeUndefined();
  });

  it("stops reading after 8 rounds and asks without tools", async () => {
    const streamChat = vi.fn(async (req: any, onDelta: (d: { content?: string }) => void) => {
      if (req.tools) return { toolCalls: [{ id: `r${req.purpose.round}`, name: "grep", arguments: "{}" }] };
      onDelta({ content: "OK" });
      return { toolCalls: [] };
    });
    const r = await verifyAnswer({ streamChat } as any, cfg(async () => ""), "q", "", reply, new AbortController().signal);
    expect(r).toMatchObject({ verdict: "ok", rounds: 9 });
    expect(streamChat.mock.calls.at(-1)![0].tools).toBeUndefined();
  });

  it("tells the model on its last round to answer now, without tool calls", async () => {
    const streamChat = vi.fn(async (req: any, onDelta: (d: { content?: string }) => void) => {
      if (req.tools) return { toolCalls: [{ id: `r${req.purpose.round}`, name: "grep", arguments: "{}" }] };
      onDelta({ content: "OK" });
      return { toolCalls: [] };
    });
    await verifyAnswer({ streamChat } as any, cfg(async () => ""), "q", "", reply, new AbortController().signal);
    const lastReq = streamChat.mock.calls.at(-1)![0];
    expect(lastReq.tools).toBeUndefined();
    expect(lastReq.messages.at(-1)).toEqual({ role: "user", content: VERIFICATION_ANSWER_NOW });
    expect(VERIFICATION_ANSWER_NOW).toContain("OK");
    expect(VERIFICATION_ANSWER_NOW).toContain("FIX:");
  });

  it("calls the verification unclear when it writes a tool call as text, without asking again", async () => {
    const streamChat = vi.fn(async (req: any, onDelta: (d: { content?: string }) => void) => {
      if (req.tools) return { toolCalls: [{ id: `r${req.purpose.round}`, name: "grep", arguments: "{}" }] };
      onDelta({ content: "<tool_call><function=read_file><parameter=path>a.ts</parameter></function></tool_call>" });
      return { toolCalls: [] };
    });
    const r = await verifyAnswer({ streamChat } as any, cfg(async () => ""), "q", "", reply, new AbortController().signal);
    expect(r.verdict).toBe("unclear");
    expect(r.fix).toBeUndefined();
    // 8 reads and the tool-less round; no retry.
    expect(streamChat).toHaveBeenCalledTimes(9);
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
    const r = await verifyAnswer({ streamChat } as any, cfg(async () => "x"), "q", "", reply, new AbortController().signal);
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
    const r = await verifyAnswer({ streamChat } as any, cfg(async () => "x"), "q", "", reply, new AbortController().signal);
    expect(r.verdict).toBe("fix");
    expect("usage" in r).toBe(false);
  });
});
