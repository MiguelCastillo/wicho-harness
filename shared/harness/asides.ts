// Side questions in a session's messages (see backend/sessions/aside.ts). While a plan
// runs the plan owns the message list: every reply it makes writes back the
// whole list it has, which has no side question in it. So the run keeps the
// side questions apart, as groups placed by how many other messages came before
// them, and weaves them back into the session's messages after each change.
// Pure functions, no React.

import type { ChatMessage, PlanStep } from "../types/index.ts";
import { stepLine } from "./plan.ts";

// Messages of side questions that came after `at` other messages.
export interface AsideGroup {
  at: number;
  messages: ChatMessage[];
}

export const isAside = (m: ChatMessage): boolean => m.aside === true;

// The messages the plan works with: no side question in them. The same array
// when there is none.
export function withoutAsides(messages: ChatMessage[]): ChatMessage[] {
  return messages.some(isAside) ? messages.filter((m) => !isAside(m)) : messages;
}

// The plan's own messages, and the side questions in them as groups, so that
// weaveAsides(plain, groups) puts them back where they were.
export function splitAsides(messages: ChatMessage[]): { plain: ChatMessage[]; groups: AsideGroup[] } {
  const plain: ChatMessage[] = [];
  const groups: AsideGroup[] = [];
  for (const m of messages) {
    if (!isAside(m)) {
      plain.push(m);
      continue;
    }
    const last = groups[groups.length - 1];
    if (last && last.at === plain.length) last.messages.push(m);
    else groups.push({ at: plain.length, messages: [m] });
  }
  return { plain, groups };
}

// ============================================================================
// KNOWN WEAK SPOT: READ THIS BEFORE CHANGING HOW SIDE QUESTIONS ARE SAVED.
//
// What went wrong (chat 32f76300-d6ee-4d38-815e-6eb9036bb5ff):
//   A side question is asked while a plan runs. The plan owns the message list
//   and writes back its own list on every reply, so the run keeps side
//   questions apart as groups, each placed by `at` = how many plan messages
//   came before it, and weaves them back in after every change.
//   If the question is asked while a tool call is waiting, `at` is the
//   position right after the assistant message holding the call. The result
//   has not been saved yet. When it arrives, the plan's list grows by the
//   result, and a plain weave put the group at `at`, which is now BETWEEN the
//   call and its result:
//       assistant (tool call) -> side question -> side answer -> tool result
//   Anthropic needs the result directly after the call and answers 400
//   "tool_use ids were found without tool_result blocks" on the next reply, so
//   the chat could not be continued.
//
// What this does about it:
//   weaveAsides never puts a group before a tool result. A group that would
//   land inside a call and its results goes after the whole run of results.
//   It also repairs the order when an already broken session is read back
//   (splitAsides, then weaveAsides). The fix is in what is SAVED; nothing
//   reorders at send time on purpose.
//
// Why it is only a patch:
//   Side questions are mixed into the same list the model's history is built
//   from, and held in place by a position count that the plan's own writes can
//   shift. Any other place that inserts into or reads that list can break the
//   call/result pairing again. The lasting fix is to keep side questions out of
//   the plan's message list (their own list, drawn beside the chat). See the
//   todo "Revamp how side questions are stored".
// ============================================================================

// The session's messages: `plain` with each group before the message it was
// asked ahead of (at the end if the plan has fewer messages by now). Groups at
// the same place keep their order. A group never lands between a tool call and
// its results: one that would go before a tool result goes after the run of
// results instead (the API needs the results right after the call).
export function weaveAsides(plain: ChatMessage[], groups: AsideGroup[]): ChatMessage[] {
  if (!groups.length) return plain;
  const ordered = groups.map((g, i) => ({ g, i })).sort((a, b) => a.g.at - b.g.at || a.i - b.i).map((x) => x.g);
  const out: ChatMessage[] = [];
  let next = 0;
  for (let i = 0; i < plain.length; i++) {
    const insideResults = i > 0 && plain[i].role === "tool";
    if (!insideResults) while (next < ordered.length && ordered[next].at <= i) out.push(...ordered[next++].messages);
    out.push(plain[i]);
  }
  while (next < ordered.length) out.push(...ordered[next++].messages);
  return out;
}

// How many of the first `n` messages are not side questions: a position in the
// session's messages as the plan counts it.
export const plainCount = (messages: ChatMessage[], n: number): number => messages.slice(0, n).filter((m) => !isAside(m)).length;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

// The note that goes with a side question: what it is, that it can only read,
// and where the plan stands, as of now. A step starts with a fresh context, so
// the model has not seen the steps' own messages; this is what it knows of them.
export const ASIDE_NOTE =
  "This is a side question, asked while a plan is running in this chat. The plan goes on by itself and never sees this exchange. " +
  "Answer from what you know and what you can read with the tools. You can only read: you can't change files, run commands or " +
  "change the plan. If the user wants something changed, say they can tell the plan, or ask again when it has finished.";

export function asideNote(steps: PlanStep[] | null | undefined, latest?: string): string {
  const list = (steps ?? []).map((s, i) => {
    const state = s.status === "done" ? "done" : s.status;
    const note = s.note && s.status !== "done" ? ` (${clip(s.note.replace(/\s+/g, " ").trim(), 200)})` : "";
    return `${i + 1}. [${state}] ${clip(stepLine(s), 300)}${note}`;
  });
  const parts = [ASIDE_NOTE];
  if (list.length) parts.push(`The plan now:\n${list.join("\n")}`);
  const said = latest?.trim();
  if (said) parts.push(`The latest thing the running step said:\n${clip(said, 1500)}`);
  return parts.join("\n\n");
}
