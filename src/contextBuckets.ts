// What a request is made of, in four buckets, as estimated tokens. Every piece
// of the request belongs to exactly one, decided by a recorded fact and never
// by reading the text:
//   system        the system prompt (skills list, project instructions, rules,
//                 persona, the attached/off note)
//   tools         the tool definitions
//   skills        the results of load_skill (the call that produced a tool
//                 result is found by its tool call id and name)
//   conversation  every other message
// The count is made on the request as it is really sent (after old results
// were replaced by the removed note), so a skill replaced by the note counts
// as the note's size. Pure: no React, no I/O.

import { tokensOf } from "./toolResults.ts";

export const SKILL_TOOL = "load_skill";

export type Buckets = { system: number; tools: number; skills: number; conversation: number };

// `sentChars`: the message's size as its connection sends it, when that is not
// just its text and tool calls (Claude's saved blocks). Asked of the connection
// by countRequest; left out, the plain size counts.
type Piece = { role: string; content: string; toolCalls?: { id: string; name: string; arguments?: string }[]; toolCallId?: string; sentChars?: number };

const charsOf = (m: Piece) => m.sentChars ?? m.content.length + (m.toolCalls ?? []).reduce((n, c) => n + c.name.length + (c.arguments ?? "").length, 0);

// One tool result of a request, in the order it is sent: its estimated size and
// whether it is an opened skill. A connection that clears old results on its
// own side takes them off the buckets by these (see accountClearing).
export type ToolResultSize = { tokens: number; skill: boolean };

export type BreakdownRow = { key: keyof Buckets | "leftover"; label: string; tokens: number; percent: number };

// The rows the context popover draws: one per bucket, then the leftover (the
// server's real total minus the estimates, never below zero). The percent is
// each row's width in the bar. The page draws these and works out nothing.
export function breakdownRows(total: number, buckets: Buckets): BreakdownRow[] {
  const counted = buckets.system + buckets.tools + buckets.skills + buckets.conversation;
  const leftover = Math.max(0, total - counted);
  const whole = counted + leftover || 1;
  const row = (key: BreakdownRow["key"], label: string, tokens: number): BreakdownRow => ({ key, label, tokens, percent: (tokens / whole) * 100 });
  return [
    row("system", "System", buckets.system),
    row("tools", "Tools", buckets.tools),
    row("skills", "Skills", buckets.skills),
    row("conversation", "Conversation", buckets.conversation),
    row("leftover", "Not accounted for", leftover),
  ];
}

// `tools` is the definitions as sent, or undefined/empty when the request carries none.
export function countBuckets(system: string, tools: unknown[] | undefined, messages: Piece[]): Buckets {
  const skillCalls = new Set<string>();
  for (const m of messages) for (const c of m.toolCalls ?? []) if (c.name === SKILL_TOOL) skillCalls.add(c.id);
  let skills = 0;
  let conversation = 0;
  for (const m of messages) {
    const chars = charsOf(m);
    if (m.role === "tool" && m.toolCallId !== undefined && skillCalls.has(m.toolCallId)) skills += tokensOf(chars);
    else conversation += tokensOf(chars);
  }
  return {
    system: tokensOf(system.length),
    tools: tools && tools.length ? tokensOf(JSON.stringify(tools).length) : 0,
    skills,
    conversation,
  };
}

// The request's tool results in sent order, sized the way countBuckets sizes
// them, so the sizes add up to the skills bucket plus the rest of the results.
export function toolResultSizes(messages: Piece[]): ToolResultSize[] {
  const skillCalls = new Set<string>();
  for (const m of messages) for (const c of m.toolCalls ?? []) if (c.name === SKILL_TOOL) skillCalls.add(c.id);
  return messages
    .filter((m) => m.role === "tool")
    .map((m) => ({ tokens: tokensOf(charsOf(m)), skill: m.toolCallId !== undefined && skillCalls.has(m.toolCallId) }));
}
