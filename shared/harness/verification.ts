// Verification (the verification loop): one run on a finished chat reply, the way
// reviewStep looks at a finished plan step. Most of the time is spent in
// conversations, and a reply that answers the wrong question, or states what
// it never looked at, costs a whole extra round with the user. Verification first
// checks that every part of the question is answered (a missing part wins the
// one FIX over a fact fix), then reads with the same read-only tools as the step
// check and answers with one line: OK, or `FIX: <what>`. An answer it can't parse is "unclear" and asks for
// nothing, so noise never starts a correction.
// Who calls it and what a FIX does is up to the turn loop (agent.ts); this
// file only asks and reads the answer.

import type { Host } from "./host.ts";
import type { Api, ModelOptions, Kind, ChatMessage, ToolCall, VerificationResult, VerificationUsage, Usage } from "../types/index.ts";
import { CHECK_TOOLS, reviewEntries } from "./plan.ts";
import { isHandoff } from "./handoff.ts";

// Reads verification makes before it must answer; it answers without tools then.
export const MAX_VERIFICATION_ROUNDS = 8;
const MAX_REPLY_CHARS = 12000;
const MAX_CHAT_CHARS = 8000;
const MAX_FIX_CHARS = 300;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n… (cut)` : s);

export const VERIFICATION_PROMPT =
  "You check whether one chat reply really answers the user's question. You get the question, a short " +
  "summary of the chat so far, what the reply's tool calls read or printed, and the reply. You have four " +
  "read-only tools: read_file (takes start_line and max_lines), grep, find_files and list_directory. " +
  "First, list each thing the user asked: every question and every request in their message. Check that " +
  "the reply answers each one directly, with the answer first. A part is unanswered when the reply skips " +
  "it, answers it only indirectly by talking about something else, or only describes corrections or what " +
  "changed. If any part is unanswered, the FIX names that unanswered part, and this takes priority over " +
  "any fact fix. " +
  "Then check the claims. Reasoning about what should be true is not checking. Every claim in the reply that one of these tools " +
  "can settle — what a file contains, whether a path exists, what a command printed, the state of the " +
  "system — must be checked with the tools before you judge, even when the reply sounds sure; if the " +
  "reply's own tool calls already show the read, that read counts. A claim no read-only tool can settle " +
  "(a live web page, for example) is an unknown, not a failure. The reply is answered when all of these " +
  "hold: it gives a direct answer to the question first, for every part of it; its claims rest on what was looked at (in its " +
  "tool calls or in what you read), not on memory or guesses; the only unknowns it leaves are ones a " +
  "read-only look couldn't settle; and an earlier claim in the chat that turned out wrong is corrected. " +
  "Don't judge style, length or wording. When you're done reading, answer with exactly one line: OK, or " +
  "`FIX: <one short plain sentence saying what to fix, no more than about 25 words>`. Keep it short: the " +
  "line is shown as you write it.";

// Sent as a user message before verification's last round, which has no tools.
export const VERIFICATION_ANSWER_NOW =
  "You have used all your reads and have no tools now. Do not write tool calls. Answer now with exactly " +
  "one line: OK, or `FIX: <what to fix, in about 25 words or fewer>`.";

export type VerificationVerdict = VerificationResult;

// The verification correction: what the turn loop tells the model when
// verification asks for a fix. Sent as a user message (conversation bucket)
// after the first reply, which stays. It repeats the user's question (cut
// short), so the corrected reply answers it instead of only listing changes.
const MAX_CORRECTION_QUESTION_CHARS = 300;
export const verificationCorrectionPrompt = (fix: string, question: string) => {
  const q = question.trim();
  const asked = q.length > MAX_CORRECTION_QUESTION_CHARS ? `${q.slice(0, MAX_CORRECTION_QUESTION_CHARS)}…` : q;
  return (
    `Verification of your reply found this: ${fix} ` +
    (asked ? `The user's question was: "${asked}" ` : "") +
    "Read what you need, then answer that question fully first, and after that say plainly what changed."
  );
};

// A short summary of the chat before the question, for verification: the last
// few user and assistant texts, each cut short. Tool calls and results are
// left out (verification gets this reply's own reads apart), and so are side
// questions, plan steps, compaction turns and plan handoff turns.
export function chatSoFar(history: ChatMessage[], max = 6, each = 600): string {
  return history
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim() && !m.aside && !m.planStep && !m.compaction && !isHandoff(m))
    .slice(-max)
    .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${clip(m.content.trim(), each)}`)
    .join("\n\n");
}

// Verification's answer: `FIX: <what>` anywhere wins, or else a line that is OK
// (the last such line wins). "NOT OK" or an OK inside a sentence is no
// verdict. Markup a model wraps the word in (`**OK**`) is ignored. null means
// no clear answer.
export function parseVerificationVerdict(answer: string): { ok: boolean; fix?: string } | null {
  const fix = answer.match(/FIX:\s*(.+)/i);
  if (fix) {
    const what = fix[1].replace(/[*_`]/g, "").trim();
    if (what) return { ok: false, fix: clip(what, MAX_FIX_CHARS) };
  }
  const lines = answer.split("\n").map((l) => l.replace(/[*_`>#]/g, "").trim());
  const ok = lines.reverse().find((l) => /^OK\b/i.test(l) || /\bNOT\s+OK\b/i.test(l));
  return ok && /^OK\b/i.test(ok) && !/\bnot\b/i.test(ok) ? { ok: true } : null;
}

// Asks the model whether `reply` (the reply's messages: its assistant rounds
// and tool results, from after the question on) answers `question`.
// `chatSoFar` is a short summary of the earlier chat, made by the caller.
// `tools` are the read-only tools' definitions; `read` runs one of their calls.
export async function verifyAnswer(
  host: Pick<Host, "streamChat">,
  {
    connectorId,
    kind,
    api,
    model,
    options,
    tools,
    read,
  }: {
    connectorId: string;
    kind?: Kind;
    api?: Api;
    model: string;
    options?: ModelOptions;
    tools: unknown[];
    read: (call: ToolCall) => Promise<string>;
  },
  question: string,
  chatSoFar: string,
  reply: ChatMessage[],
  signal: AbortSignal,
): Promise<VerificationVerdict> {
  const started = Date.now();
  const replyText = reply
    .filter((m) => m.role === "assistant" && m.content.trim())
    .map((m) => m.content)
    .join("\n\n");
  const looked = reviewEntries(reply);
  const history: ChatMessage[] = [
    { role: "system", content: VERIFICATION_PROMPT },
    {
      role: "user",
      content:
        `The question:\n${clip(question, MAX_CHAT_CHARS) || "(empty)"}\n\n` +
        `The chat so far:\n${clip(chatSoFar, MAX_CHAT_CHARS) || "(nothing earlier)"}\n\n` +
        `What the reply's tool calls read or printed:\n${looked || "(no tool calls)"}\n\n` +
        `The reply:\n${clip(replyText, MAX_REPLY_CHARS) || "(empty)"}`,
    },
  ];
  let answer = "";
  let rounds = 0;
  // Summed over the rounds; stays undefined when no round reported counts.
  let usage: VerificationUsage | undefined;
  for (let round = 0; ; round++) {
    answer = "";
    rounds = round + 1;
    const last = round >= MAX_VERIFICATION_ROUNDS;
    // The last round has no tools; say so, or the model writes a tool call as text.
    if (last) history.push({ role: "user", content: VERIFICATION_ANSWER_NOW });
    const { toolCalls, usage: u } = await host.streamChat(
      // The connection decides what the settings mean for verification's rounds.
      { connectorId, kind, api, model, options, purpose: { kind: "verification", round }, messages: history, tools: last ? undefined : tools },
      (d) => (answer += d.content ?? ""),
      signal,
    );
    usage = addUsage(usage, u);
    if (last || toolCalls.length === 0) break;
    history.push({ role: "assistant", content: answer, toolCalls });
    for (const call of toolCalls) {
      const result = CHECK_TOOLS.has(call.name) ? await read(call) : `Error: ${call.name} isn't available to the check`;
      history.push({ role: "tool", toolCallId: call.id, content: result });
    }
  }
  const ms = Date.now() - started;
  const v = parseVerificationVerdict(answer);
  const counted = usage ? { usage } : {};
  if (!v) return { verdict: "unclear", rounds, ms, ...counted };
  return v.ok ? { verdict: "ok", rounds, ms, ...counted } : { verdict: "fix", fix: v.fix, rounds, ms, ...counted };
}

// Adds one round's reported counts to the running total. A round with no
// counts at all leaves the total as it was (undefined stays undefined).
export function addUsage(total: VerificationUsage | undefined, u: Usage | undefined): VerificationUsage | undefined {
  if (!u) return total;
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = u;
  if (inputTokens === undefined && outputTokens === undefined && cacheReadTokens === undefined && cacheWriteTokens === undefined) return total;
  const t = total ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  return {
    input: t.input + (inputTokens ?? 0),
    output: t.output + (outputTokens ?? 0),
    cacheRead: t.cacheRead + (cacheReadTokens ?? 0),
    cacheWrite: t.cacheWrite + (cacheWriteTokens ?? 0),
  };
}
