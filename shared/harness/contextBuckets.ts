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
import type { Buckets, ToolResultSize } from "../types/index.ts";

export const SKILL_TOOL = "load_skill";

// `sentChars`: the message's size as its connection sends it, when that is not
// just its text and tool calls (Claude's saved blocks). Asked of the connection
// by countRequest; left out, the plain size counts.
type Piece = { role: string; content: string; toolCalls?: { id: string; name: string; arguments?: string }[]; toolCallId?: string; sentChars?: number };

const charsOf = (m: Piece) => m.sentChars ?? m.content.length + (m.toolCalls ?? []).reduce((n, c) => n + c.name.length + (c.arguments ?? "").length, 0);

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
// Images on a message count toward the conversation bucket, same as their text:
// they are part of the message (a tool result's images with it) and charsOf
// counts the content length; no separate code path is needed.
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

export const SCALE_MIN = 0.5;
export const SCALE_MAX = 3;

// Scales the estimates so the pieces really in this request add up to the real
// prompt (what the server counted, without the model's own reply). Those pieces
// are system, skills, conversation, and tools unless `toolsCarried` (the
// request had no tool definitions, so tools holds an earlier figure that is
// left as it is and stays out of the sum). The factor is kept between
// SCALE_MIN and SCALE_MAX; when it had to be clamped the rows add up to less or
// more than the real prompt and the leftover row shows the difference. With no
// basis (no real prompt, or estimates of 0) the buckets come back unchanged and
// there is no factor. Pure: no React, no I/O.
export function scaleBuckets(buckets: Buckets, realPrompt: number | undefined, toolsCarried: boolean): { buckets: Buckets; scale?: number } {
  const keys: (keyof Buckets)[] = toolsCarried ? ["system", "skills", "conversation"] : ["system", "tools", "skills", "conversation"];
  const base = keys.reduce((n, k) => n + buckets[k], 0);
  if (realPrompt === undefined || !Number.isFinite(realPrompt) || realPrompt <= 0 || base <= 0) return { buckets };
  const raw = realPrompt / base;
  const scale = Math.min(SCALE_MAX, Math.max(SCALE_MIN, raw));
  const out = { ...buckets };
  if (scale !== raw) {
    for (const k of keys) out[k] = Math.round(buckets[k] * scale);
    return { buckets: out, scale };
  }
  // Exact sum: floor each, then give the left-over tokens to the largest remainders.
  const parts = keys.map((k) => ({ k, exact: buckets[k] * scale }));
  let left = Math.round(realPrompt) - parts.reduce((n, p) => n + Math.floor(p.exact), 0);
  for (const p of parts) out[p.k] = Math.floor(p.exact);
  const order = parts.filter((p) => buckets[p.k] > 0).sort((a, b) => (b.exact - Math.floor(b.exact)) - (a.exact - Math.floor(a.exact)));
  for (let i = 0; left > 0 && order.length; i++, left--) out[order[i % order.length].k] += 1;
  return { buckets: out, scale };
}

// How many real tokens one estimated token was worth in the request just sent:
// the real prompt (contextTokens minus outputTokens, not the fresh-only
// promptTokens) over the estimate of that same request, kept between SCALE_MIN
// and SCALE_MAX. 1 when there is no real count or nothing was estimated, so the
// estimates are used as they are. It is the factor scaleBuckets already applies
// to the rows. Pure: no React, no I/O.
export function calibrationScale(buckets: Buckets, realPrompt: number | undefined, toolsCarried: boolean): number {
  return scaleBuckets(buckets, realPrompt, toolsCarried).scale ?? 1;
}

// The rows once the system prompt and the tool definitions are counted exactly.
// `real` is the stored real prompt (contextTokens minus outputTokens). What is
// left after the system prompt, and the tools when this request carried them,
// is the conversation and the skills; it is split by the stored rows' ratio and
// never goes below zero. Tools that were not in the request are shown but not
// taken off the prompt (the same as scaleBuckets keeps a carried figure outside
// the base). Pure: the server counts and calls this.
export function exactBuckets(real: number, system: number, tools: number, stored: Buckets, toolsInRequest: boolean): Buckets {
  const rest = Math.max(0, real - system - (toolsInRequest ? tools : 0));
  const pair = stored.skills + stored.conversation;
  const skills = pair > 0 ? Math.min(rest, Math.round((rest * stored.skills) / pair)) : 0;
  return { system, tools, skills, conversation: rest - skills };
}
