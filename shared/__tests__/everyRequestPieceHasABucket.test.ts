// Guard: every piece of a request belongs to exactly one of the four buckets,
// and the four estimates plus the leftover always equal the server's total.
// If a new kind of text is added to the request (a new message role, a new
// bucket) without being assigned, this fails.
import { describe, expect, it } from "vitest";
import { VERIFICATION_PROMPT, verificationCorrectionPrompt, checkInPrompt, CHECKIN_RESUME, breakdownRows, verifyAnswer, countBuckets, scaleBuckets, SKILL_TOOL, STEP_REPORTS_INTRO, withStepReports, withoutOldThinking, keptItemTokens, STEP_CONTINUE_NOTE, stepHistory, CHAT_CONTINUE_NOTE, chatHistory, REASONING_RETRY_NOTE, stepStopMessage, jobsUpdate, jobWakeEntry, PLAN_STEPS_TOOL } from "../harness/index";
import type { Buckets, ChatMessage } from "../types/index";
import { countRequest } from "../api";
import { connection } from "../connections/index";

const BUCKETS = ["system", "tools", "skills", "conversation"] as const;
// Every role a message can have (the role type in api.ts). A new role must be
// added here, and so must be given a bucket in countBuckets.
const ROLES: ChatMessage["role"][] = ["system", "user", "assistant", "tool"];
const sum = (b: Buckets) => BUCKETS.reduce((n, k) => n + b[k], 0);

describe("every request piece has a bucket", () => {
  it("the counter answers with exactly the four named buckets", () => {
    const b = countBuckets("s", [{ name: "t" }], [{ role: "user", content: "hi" }]);
    expect(Object.keys(b).sort()).toEqual([...BUCKETS].sort());
  });

  it.each(ROLES)("a %s message of 400 characters is counted in exactly one bucket", (role) => {
    const before = countBuckets("", undefined, []);
    const msg = { role, content: "x".repeat(400), toolCallId: "c1" };
    const after = countBuckets("", undefined, [msg]);
    const grown = BUCKETS.filter((k) => after[k] > before[k]);
    expect(grown).toHaveLength(1);
  });

  it("a tool result goes to skills only when its call was load_skill", () => {
    const calls = (name: string) => [
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name, arguments: "{}" }] },
      { role: "tool", content: "y".repeat(400), toolCallId: "c1" },
    ];
    expect(countBuckets("", undefined, calls(SKILL_TOOL)).skills).toBeGreaterThan(90);
    expect(countBuckets("", undefined, calls("read_file")).skills).toBe(0);
  });

  it("an assistant reply that kept its blocks is counted as they are sent, in conversation", () => {
    const blocks = [
      { type: "thinking", thinking: "t".repeat(4000), signature: "sig" },
      { type: "text", text: "x".repeat(400) },
    ];
    const msg = { role: "assistant", content: "x".repeat(400), blocks } as ChatMessage;
    const asked = (kind: "anthropic" | "llama") => countRequest([msg], undefined, undefined, connection(kind));
    // Claude sends the blocks, so the 4,000 thinking characters count too.
    expect(asked("anthropic").conversation).toBeGreaterThan(1000);
    // llama.cpp never sends blocks: only the text counts.
    expect(asked("llama").conversation).toBeLessThan(200);
    const b = asked("anthropic");
    expect(BUCKETS.filter((k) => b[k] > 0)).toEqual(["conversation"]);
  });

  it("the shown text of a reply that was a note is counted in conversation, in one bucket", () => {
    const msg = {
      role: "assistant",
      content: "x".repeat(400),
      fromNote: true,
      blocks: [{ type: "thinking", thinking: "t".repeat(4000), signature: "sig" }],
    } as ChatMessage;
    const asked = (kind: "anthropic" | "llama") => countRequest([msg], undefined, undefined, connection(kind));
    // Claude sends the shown text too, so it counts with the blocks; llama.cpp
    // sends neither the blocks nor the mark, so only the text counts.
    const plain = countRequest([msg], undefined, undefined, connection("llama")).conversation;
    expect(asked("anthropic").conversation).toBeGreaterThan(plain + 400);
    expect(asked("llama").conversation).toBeLessThan(plain + 1);
    for (const kind of ["anthropic", "llama"] as const) {
      expect(BUCKETS.filter((k) => asked(kind)[k] > 0)).toEqual(["conversation"]);
    }
  });

  it("the verification request: its prompt is system, its question and reads are conversation", async () => {
    const sent: { messages: ChatMessage[]; tools?: unknown[] }[] = [];
    const answers = [
      { text: "", toolCalls: [{ id: "r1", name: "read_file", arguments: '{"path":"a.ts"}' }] },
      { text: "OK", toolCalls: [] },
    ];
    const streamChat = async (req: any, onDelta: (d: { content?: string }) => void) => {
      sent.push({ messages: structuredClone(req.messages), tools: req.tools });
      const a = answers.shift()!;
      onDelta({ content: a.text });
      return { toolCalls: a.toolCalls };
    };
    const reply: ChatMessage[] = [{ role: "assistant", content: "x".repeat(400) }];
    const tools = [{ name: "read_file", description: "d".repeat(200) }];
    await verifyAnswer({ streamChat } as any, { connectorId: "c", kind: "llama", model: "m", tools, read: async () => "y".repeat(400) }, "q".repeat(400), "", reply, new AbortController().signal);
    expect(sent).toHaveLength(2);
    for (const conn of [connection("llama"), connection("anthropic")]) {
      const first = countRequest(sent[0].messages, sent[0].tools, undefined, conn);
      expect(first.system).toBeGreaterThanOrEqual(Math.floor(VERIFICATION_PROMPT.length / 4));
      expect(first.conversation).toBeGreaterThan(200);
      expect(first.tools).toBeGreaterThan(0);
      expect(first.skills).toBe(0);
      // Each read the check makes adds to conversation, and to nothing else.
      const second = countRequest(sent[1].messages, sent[1].tools, undefined, conn);
      expect(BUCKETS.filter((k) => second[k] !== first[k])).toEqual(["conversation"]);
    }
  });

  it("the verification correction is conversation, and nothing else", () => {
    const before = countBuckets("", undefined, []);
    const fix = { verdict: "fix" as const, fix: "f".repeat(200), rounds: 1, ms: 1 };
    const msg: ChatMessage = { role: "user", content: verificationCorrectionPrompt(fix.fix, "q".repeat(200)), answerCheck: fix };
    const after = countBuckets("", undefined, [msg]);
    expect(BUCKETS.filter((k) => after[k] > before[k])).toEqual(["conversation"]);
  });

  it("the ended background jobs in the chat update are conversation, and nothing else", () => {
    const job = { id: "job-a", command: "npm test", cwd: "/r", status: "done" as const, exitCode: 1, signal: null, startedAt: 1, endedAt: 2, owner: { serverId: "s", pid: 1 }, tail: "f".repeat(400) };
    const msg: ChatMessage = { role: "user", content: "go", update: jobsUpdate([job], []) };
    for (const conn of [connection("llama"), connection("anthropic")]) {
      const before = countRequest([{ role: "user", content: "go" }], undefined, undefined, conn);
      const after = countRequest([msg], undefined, undefined, conn);
      expect(BUCKETS.filter((k) => after[k] > before[k])).toEqual(["conversation"]);
    }
  });

  it("the job wake entry (a wake reply's opening message) is conversation, and nothing else", () => {
    const job = { id: "job-a", command: "npm test", cwd: "/r", status: "done" as const, exitCode: 0, signal: null, startedAt: 1, endedAt: 2, owner: { serverId: "s", pid: 1 }, tail: "f".repeat(400), whenDone: "rebuild the page" };
    const msg: ChatMessage = { role: "user", content: jobWakeEntry(job) };
    for (const conn of [connection("llama"), connection("anthropic")]) {
      const before = countRequest([], undefined, undefined, conn);
      const after = countRequest([msg], undefined, undefined, conn);
      expect(BUCKETS.filter((k) => after[k] > before[k])).toEqual(["conversation"]);
    }
  });

  it("the check-in is conversation, and nothing else", () => {
    const digest = { rounds: 20, edits: { "a.ts": 5 }, commands: 8, distinctOutputs: 3, failed: 2, rereads: 1, violations: {}, due: [] };
    // The check-in, and the message that lets the reply go on after a
    // text-only answer.
    for (const content of [checkInPrompt(digest), CHECKIN_RESUME]) {
      const msg: ChatMessage = { role: "user", content, checkIn: true };
      for (const conn of [connection("llama"), connection("anthropic")]) {
        const before = countRequest([], undefined, undefined, conn);
        const after = countRequest([msg], undefined, undefined, conn);
        expect(BUCKETS.filter((k) => after[k] > before[k])).toEqual(["conversation"]);
      }
    }
  });

  it("the note after a round that ended on its reasoning alone is conversation, and nothing else", () => {
    const msg: ChatMessage = { role: "user", content: REASONING_RETRY_NOTE };
    for (const conn of [connection("llama"), connection("anthropic")]) {
      const before = countRequest([], undefined, undefined, conn);
      const after = countRequest([msg], undefined, undefined, conn);
      expect(BUCKETS.filter((k) => after[k] > before[k])).toEqual(["conversation"]);
    }
  });

  it("the note when a stopped step is picked up is conversation, and nothing else", () => {
    const stops = [{ kind: "userStopped" as const }, { kind: "checkCommand" as const, command: "npm test", output: "o".repeat(400) }];
    for (const stop of stops) {
      const msg = stepStopMessage(stop, "s1");
      for (const conn of [connection("llama"), connection("anthropic")]) {
        const before = countRequest([], undefined, undefined, conn);
        const after = countRequest([msg], undefined, undefined, conn);
        expect(BUCKETS.filter((k) => after[k] > before[k])).toEqual(["conversation"]);
      }
    }
  });

  it("the plan step reports message is conversation, and nothing else", () => {
    const steps: ChatMessage[] = [
      { role: "user", content: "Do step 1", planStep: "s1" },
      { role: "assistant", content: "done", planStep: "s1" },
    ];
    const reports = [{ stepId: "s1", text: "Step 1 (done): r".padEnd(400, "r") }];
    const [msg] = withStepReports(steps, reports).messages;
    expect(msg.content.startsWith(STEP_REPORTS_INTRO)).toBe(true);
    for (const conn of [connection("llama"), connection("anthropic")]) {
      const before = countRequest([], undefined, undefined, conn);
      const after = countRequest([msg], undefined, undefined, conn);
      expect(BUCKETS.filter((k) => after[k] > before[k])).toEqual(["conversation"]);
    }
  });

  it("a step sent from its summary: the summary and the note to continue are conversation, and nothing else", () => {
    const step: ChatMessage[] = [
      { role: "user", content: "Do step 1", planStep: "s1" },
      { role: "user", content: "q".repeat(400), compaction: true, planStep: "s1" },
      { role: "assistant", content: "s".repeat(400), compaction: true, planStep: "s1" },
    ];
    const sent = stepHistory(step, "s1");
    expect(sent.at(-1)!.content).toBe(STEP_CONTINUE_NOTE);
    for (const conn of [connection("llama"), connection("anthropic")]) {
      const before = countRequest([], undefined, undefined, conn);
      const after = countRequest(sent, undefined, undefined, conn);
      expect(BUCKETS.filter((k) => after[k] > before[k])).toEqual(["conversation"]);
      const note = countRequest(sent.slice(-1), undefined, undefined, conn);
      expect(BUCKETS.filter((k) => note[k] > before[k])).toEqual(["conversation"]);
    }
  });

  it("a chat reply sent from its own summary: the summary and the note to continue are conversation, and nothing else", () => {
    const chat: ChatMessage[] = [
      { role: "user", content: "Fix it" },
      { role: "user", content: "q".repeat(400), compaction: true },
      { role: "assistant", content: "s".repeat(400), compaction: true },
    ];
    const sent = chatHistory(chat, 0);
    expect(sent.at(-1)!.content).toBe(CHAT_CONTINUE_NOTE);
    for (const conn of [connection("llama"), connection("anthropic")]) {
      const before = countRequest([], undefined, undefined, conn);
      const after = countRequest(sent, undefined, undefined, conn);
      expect(BUCKETS.filter((k) => after[k] > before[k])).toEqual(["conversation"]);
      const note = countRequest(sent.slice(-1), undefined, undefined, conn);
      expect(BUCKETS.filter((k) => note[k] > before[k])).toEqual(["conversation"]);
    }
  });

  it("the plan handoff request and its summary are conversation, and nothing else, like compaction", () => {
    // The wording (content/prompts/plan-handoff-instructions.md, read by the
    // server and handed in through Host.handoffInstruction) goes as a user
    // message, and the model's summary is its answer.
    const sent: ChatMessage[] = [
      { role: "user", content: "h".repeat(400) },
      { role: "assistant", content: "s".repeat(400) },
    ];
    for (const conn of [connection("llama"), connection("anthropic")]) {
      const before = countRequest([], undefined, undefined, conn);
      const ask = countRequest(sent.slice(0, 1), undefined, undefined, conn);
      expect(BUCKETS.filter((k) => ask[k] > before[k])).toEqual(["conversation"]);
      const after = countRequest(sent, undefined, undefined, conn);
      expect(BUCKETS.filter((k) => after[k] > before[k])).toEqual(["conversation"]);
    }
  });

  it("the plan steps request is conversation, and the answer tool it offers is tools", () => {
    // The wording (content/prompts/plan-steps-instructions.md, read by the
    // server and handed in through Host.planStepsInstruction) goes as a user
    // message after the handoff summary; the model answers with one tool call,
    // whose arguments are conversation, and the tool's definition is tools.
    const ask: ChatMessage = { role: "user", content: "p".repeat(400) };
    const answer: ChatMessage = { role: "assistant", content: "", toolCalls: [{ id: "a1", name: PLAN_STEPS_TOOL, arguments: JSON.stringify({ summary: "g".repeat(100), steps: [{ summary: "s", text: "t".repeat(300) }] }) }] };
    const tool = [{ name: PLAN_STEPS_TOOL, description: "d".repeat(400) }];
    for (const conn of [connection("llama"), connection("anthropic")]) {
      const before = countRequest([], undefined, undefined, conn);
      const asked = countRequest([ask], undefined, undefined, conn);
      expect(BUCKETS.filter((k) => asked[k] > before[k])).toEqual(["conversation"]);
      const answered = countRequest([ask, answer], undefined, undefined, conn);
      expect(BUCKETS.filter((k) => answered[k] > asked[k])).toEqual(["conversation"]);
      const offered = countRequest([ask], tool, undefined, conn);
      expect(BUCKETS.filter((k) => offered[k] > asked[k])).toEqual(["tools"]);
    }
  });

  it("the note left for dropped thinking is conversation, and nothing else", () => {
    // One reply with a skill call and a file read, one without calls: the notes
    // go on the file result and on the next user message.
    const steps: ChatMessage[] = [
      { role: "user", content: "q" },
      { role: "assistant", content: "", reasoning: "a".repeat(4000), toolCalls: [{ id: "k", name: SKILL_TOOL, arguments: "{}" }, { id: "r", name: "read_file", arguments: "{}" }] },
      { role: "tool", content: "s".repeat(400), toolCallId: "k" },
      { role: "tool", content: "f".repeat(400), toolCallId: "r" },
      { role: "assistant", content: "done", reasoning: "b".repeat(4000) },
      { role: "user", content: "next" },
    ];
    const { messages, dropped } = withoutOldThinking(steps, 4, { thinking: true });
    expect(dropped).toBe(2);
    const plain = steps.map(({ reasoning: _r, ...m }) => m);
    for (const conn of [connection("llama"), connection("anthropic")]) {
      const before = countRequest(plain, undefined, undefined, conn);
      const after = countRequest(messages, undefined, undefined, conn);
      expect(BUCKETS.filter((k) => after[k] !== before[k])).toEqual(["conversation"]);
    }
  });

  describe("thinking sent back is counted exactly when it is sent", () => {
    // Two replies whose thinking the cut drops (their notes go on the file
    // result and the user message) and a newest one whose thinking it keeps.
    const steps: ChatMessage[] = [
      { role: "user", content: "q" },
      { role: "assistant", content: "", reasoning: "a".repeat(4000), toolCalls: [{ id: "k", name: SKILL_TOOL, arguments: "{}" }, { id: "r", name: "read_file", arguments: "{}" }] },
      { role: "tool", content: "s".repeat(400), toolCallId: "k" },
      { role: "tool", content: "f".repeat(400), toolCallId: "r" },
      { role: "assistant", content: "done", reasoning: "b".repeat(4000) },
      { role: "user", content: "next" },
      { role: "assistant", content: "ok", reasoning: "c".repeat(4000) },
    ];
    const items = { thinking: true };
    const { messages, dropped } = withoutOldThinking(steps, 4, items);
    const plain = { form: "plain" as const };

    it("on llama.cpp only the kept reasoning counts, in conversation, as keptItemTokens counts it", () => {
      expect(dropped).toBe(2);
      const conn = connection("llama");
      const without = countRequest(messages, undefined, undefined, conn);
      const sent = countRequest(messages, undefined, undefined, conn, plain);
      expect(BUCKETS.filter((k) => sent[k] !== without[k])).toEqual(["conversation"]);
      // Only "c" is still on a message: the dropped two weigh as their notes.
      expect(sent.conversation - without.conversation).toBe(Math.ceil(4000 / 4));
      // The kept items after the dropped ones are the two results and "c"; past
      // the results, what the cut can still leave out is "c", the same figure.
      expect(keptItemTokens(messages, 4 - dropped, items)).toBe(sent.conversation - without.conversation);
    });

    it("on llama.cpp no reasoning counts when thinking does not go back", () => {
      const conn = connection("llama");
      const without = countRequest(messages, undefined, undefined, conn);
      expect(countRequest(messages, undefined, undefined, conn, { form: "none" })).toEqual(without);
      expect(countRequest(steps, undefined, undefined, conn, { form: "none" })).toEqual(countRequest(steps, undefined, undefined, conn));
    });

    it("on Claude the count is unchanged: it sizes its saved blocks, never plain reasoning", () => {
      const conn = connection("anthropic");
      for (const back of [plain, { form: "signed" as const }, { form: "none" as const }]) {
        expect(countRequest(messages, undefined, undefined, conn, back)).toEqual(countRequest(messages, undefined, undefined, conn));
      }
    });
  });

  it("scaled rows add up to the real prompt, and the rows plus the leftover equal the server's total", () => {
    const b = countBuckets("system text ".repeat(50), [{ name: "t", description: "d".repeat(200) }], [
      { role: "user", content: "hello there ".repeat(80) },
    ]);
    const outputTokens = 40;
    const realPrompt = Math.round(sum(b) * 1.8);
    const { buckets, scale } = scaleBuckets(b, realPrompt, false);
    expect(scale).toBeCloseTo(1.8, 1);
    expect(sum(buckets)).toBe(realPrompt);
    // The server's total holds the reply too, so the leftover is the reply tokens.
    const rows = breakdownRows(realPrompt + outputTokens, buckets);
    expect(rows.find((r) => r.key === "leftover")?.tokens).toBe(outputTokens);
    expect(rows.reduce((n, r) => n + r.tokens, 0)).toBe(realPrompt + outputTokens);
  });

  it("a carried tools figure is not rescaled and stays out of the sum", () => {
    const b = countBuckets("system text ".repeat(50), [{ name: "t" }], [{ role: "user", content: "hello ".repeat(100) }]);
    const realPrompt = Math.round((sum(b) - b.tools) * 2);
    const { buckets } = scaleBuckets(b, realPrompt, true);
    expect(buckets.tools).toBe(b.tools);
    expect(sum(buckets) - buckets.tools).toBe(realPrompt);
  });

  it("the estimates plus the leftover equal the server's total, whatever the total", () => {
    const b = countBuckets("system text", [{ name: "t" }], [{ role: "user", content: "hello there" }]);
    for (const total of [0, 1, sum(b), sum(b) + 500]) {
      const rows = breakdownRows(total, b);
      expect(rows.map((r) => r.key)).toEqual([...BUCKETS, "leftover"]);
      // Below the estimates the leftover is 0 and the rows show the estimates.
      expect(rows.reduce((n, r) => n + r.tokens, 0)).toBe(Math.max(total, sum(b)));
    }
  });
});
