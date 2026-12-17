// Where a new request stops matching what the server already had: the
// conversation comparison the wire recordings viewer uses
// (frontend/components/wire/WireViewer.tsx).
//
// A server that keeps a prompt cache (llama.cpp's slots, Anthropic's cache)
// holds the previous request plus the reply it wrote itself, and reuses as
// much of that as the new request repeats from the start. So "what the server
// had" is the previous request's system prompt, tools and messages, plus one
// assistant message made of the reply's parts in order. This compares that
// with the new request piece by piece (system prompt, tools, then each
// message's role and parts) and names where the first real difference falls,
// instead of a raw-text position that always lands where the newest turn was
// added.
//
// It works only on the vendor-neutral views the wires build
// (shared/connections/requestView.ts, replyView.ts), so it reads no vendor
// field and is not a wire's module. Parameters (stream, temperature, ...) are
// listed apart: they don't change the conversation. Cache markers (`cached`)
// are ignored: wicho moves them every turn and they are not conversation text.
// The views pretty-print tool call arguments, so a difference in JSON
// whitespace alone doesn't show here; a change of keys, order or values does.
// Pure: no React, no I/O.

import type { RequestView, ViewMessage, ViewPart, ViewTool } from "../connections/requestView";
import type { ReplyPart, ReplyView } from "../connections/replyView";
import { compareRequests } from "./textDiff";

// How many characters of a part a side shows when the difference is the part
// itself (missing, extra, or of another kind), not a character inside it.
export const PART_PREVIEW_CHARS = 40;

export type ConversationSection = "system" | "tools" | "messages";

export interface ConversationDifference {
  // Where it falls, in words: "message 12 (assistant) · sent-back thinking ·
  // character 9214 of 185724", "tools · read_file schema · character 3 of 80",
  // "system prompt · character 9 of 14".
  location: string;
  section: ConversationSection;
  // 1-based message number (messages after the system prompt), when the
  // difference is in a message.
  message?: number;
  // For a difference inside a text: the 1-based first differing character
  // and each side's length in characters (previous = what the server had).
  character?: number;
  previousLength?: number;
  currentLength?: number;
  // A little text on each side: before the point, then from the point on.
  // For a missing or extra piece, the before is empty and the after shows the
  // piece.
  previousBefore: string;
  previousAfter: string;
  currentBefore: string;
  currentAfter: string;
}

export interface ParamDifference {
  name: string;
  // The value as JSON text; null when that request didn't have it.
  previous: string | null;
  current: string | null;
}

export interface ConversationComparison {
  // The first difference, or null when everything the server had matched.
  difference: ConversationDifference | null;
  // How many messages the server had: the previous request's, plus one for
  // the reply when it had any parts.
  serverMessages: number;
  // When all matched: the 1-based message number where the new turn starts
  // (serverMessages + 1); null when there was a difference.
  newTurnAt: number | null;
  // One line for the page: the difference's location, or "all matched; the
  // new turn starts at message N".
  summary: string;
  // Parameters (and the model) whose values differ, in the new request's
  // order, then those only the previous one had.
  params: ParamDifference[];
  // Things the reader should know about the comparison itself (no reply
  // recorded, a reply with nothing in it).
  notes: string[];
}

export const NO_REPLY_NOTE = "No reply was recorded for the previous request, so this compares with the previous request alone.";
export const EMPTY_REPLY_NOTE = "The previous reply had no thinking, text or tool calls, so nothing was added for it.";

// The reply as the server holds it: one assistant message, its parts in the
// order they arrived.
function replyPart(p: ReplyPart): ViewPart {
  switch (p.kind) {
    case "thinking":
      return { kind: "thinking", text: p.text, signed: p.signed === true };
    case "text":
      return { kind: "text", text: p.text };
    case "toolCall":
      return { kind: "toolCall", id: p.id ?? "", name: p.name ?? "", input: p.text };
    case "redactedThinking":
      return { kind: "redactedThinking" };
    default:
      return { kind: "other", type: "other", json: p.text };
  }
}

function partLabel(p: ViewPart): string {
  switch (p.kind) {
    case "text":
      return "text";
    case "thinking":
      return "sent-back thinking";
    case "redactedThinking":
      return "sent-back redacted thinking";
    case "toolCall":
      return `tool call ${p.name || "(no name)"}`;
    case "toolResult":
      return "tool result";
    case "image":
      return "image";
    case "other":
      return `${p.type} block`;
  }
}

function partText(p: ViewPart): string {
  switch (p.kind) {
    case "text":
    case "thinking":
    case "toolResult":
      return p.text;
    case "toolCall":
      return p.input;
    case "image":
      return p.mediaType;
    case "other":
      return p.json;
    case "redactedThinking":
      return "";
  }
}

const preview = (p: ViewPart) => {
  const text = partText(p).slice(0, PART_PREVIEW_CHARS);
  return text === "" ? partLabel(p) : `${partLabel(p)}: ${text}`;
};

type Where = { section: ConversationSection; message?: number };

// Two whole values side by side (a name, a role, a flag): nothing before, the
// values after.
function valueDiff(where: Where, location: string, previous: string, current: string): ConversationDifference {
  return { ...where, location, previousBefore: "", previousAfter: previous, currentBefore: "", currentAfter: current };
}

// The first differing character of two texts, or null when they're equal.
function textDiff(where: Where, location: string, previous: string, current: string): ConversationDifference | null {
  if (previous === current) return null;
  const d = compareRequests(previous, current);
  const at =
    d.common === current.length
      ? `cut after character ${current.length} of ${previous.length}`
      : d.common === previous.length
        ? `goes on after all ${previous.length} characters`
        : `character ${d.common + 1} of ${previous.length}`;
  return {
    ...where,
    location: `${location} · ${at}`,
    character: d.common + 1,
    previousLength: previous.length,
    currentLength: current.length,
    previousBefore: d.previousBefore,
    previousAfter: d.previousAfter,
    currentBefore: d.currentBefore,
    currentAfter: d.currentAfter,
  };
}

// Same kind of part on both sides: the first field that differs.
function samePartDiff(where: Where, at: string, a: ViewPart, b: ViewPart): ConversationDifference | null {
  // `at` names the part; a lone text in the system prompt needs no label.
  if (a.kind === "text" && b.kind === "text") return textDiff(where, at, a.text, b.text);
  if (a.kind === "thinking" && b.kind === "thinking") {
    return (
      textDiff(where, at, a.text, b.text) ??
      (a.signed !== b.signed ? valueDiff(where, `${at} · signature`, a.signed ? "signed" : "unsigned", b.signed ? "signed" : "unsigned") : null)
    );
  }
  if (a.kind === "redactedThinking" && b.kind === "redactedThinking") return null;
  if (a.kind === "toolCall" && b.kind === "toolCall") {
    if (a.name !== b.name) return valueDiff(where, `${at} · name`, a.name, b.name);
    if (a.id !== b.id) return valueDiff(where, `${at} · id`, a.id, b.id);
    return textDiff(where, `${at} arguments`, a.input, b.input);
  }
  if (a.kind === "toolResult" && b.kind === "toolResult") {
    if (a.id !== b.id) return valueDiff(where, `${at} · id`, a.id, b.id);
    if (a.isError !== b.isError) return valueDiff(where, `${at} · error flag`, String(a.isError), String(b.isError));
    if (a.images !== b.images) return valueDiff(where, `${at} · images`, String(a.images), String(b.images));
    return textDiff(where, at, a.text, b.text);
  }
  if (a.kind === "image" && b.kind === "image") return a.mediaType !== b.mediaType ? valueDiff(where, `${at} · type`, a.mediaType, b.mediaType) : null;
  if (a.kind === "other" && b.kind === "other") {
    if (a.type !== b.type) return valueDiff(where, `${at} · type`, a.type, b.type);
    return textDiff(where, at, a.json, b.json);
  }
  return null;
}

// Two lists of parts in order: kind first, then the part's own fields.
function partsDiff(where: Where, prefix: string, a: ViewPart[], b: ViewPart[], bareText: boolean): ConversationDifference | null {
  const label = (p: ViewPart, i: number, list: ViewPart[]) => {
    const name = partLabel(p);
    // A part number only when the message has more than one part of this name.
    const same = list.filter((q) => partLabel(q) === name).length;
    const base = bareText && p.kind === "text" ? "" : name;
    const numbered = same > 1 ? `part ${i + 1}${base ? `, ${base}` : ""}` : base;
    return numbered ? `${prefix} · ${numbered}` : prefix;
  };
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const pa = a[i];
    const pb = b[i];
    if (pa && !pb) return { ...where, location: `${label(pa, i, a)} · missing from the new request`, previousBefore: "", previousAfter: preview(pa), currentBefore: "", currentAfter: "" };
    if (!pa && pb) return { ...where, location: `${label(pb, i, b)} · only in the new request`, previousBefore: "", previousAfter: "", currentBefore: "", currentAfter: preview(pb) };
    if (pa.kind !== pb.kind) {
      return { ...where, location: `${prefix} · part ${i + 1}: ${partLabel(pa)} before, ${partLabel(pb)} now`, previousBefore: "", previousAfter: preview(pa), currentBefore: "", currentAfter: preview(pb) };
    }
    const found = samePartDiff(where, label(pa, i, a), pa, pb);
    if (found) return found;
  }
  return null;
}

function toolsDiff(a: ViewTool[], b: ViewTool[]): ConversationDifference | null {
  const where: Where = { section: "tools" };
  if (a.length !== b.length) {
    const removed = a.filter((t) => !b.some((u) => u.name === t.name)).map((t) => t.name);
    const added = b.filter((t) => !a.some((u) => u.name === t.name)).map((t) => t.name);
    const changes = [removed.length ? `removed: ${removed.join(", ")}` : "", added.length ? `added: ${added.join(", ")}` : ""].filter(Boolean).join("; ");
    return valueDiff(where, `tools · ${a.length} before, ${b.length} now${changes ? ` (${changes})` : ""}`, removed.join(", "), added.join(", "));
  }
  for (let i = 0; i < a.length; i++) {
    const [ta, tb] = [a[i], b[i]];
    if (ta.name !== tb.name) return valueDiff(where, `tools · tool ${i + 1} name`, ta.name, tb.name);
    const found = textDiff(where, `tools · ${ta.name} description`, ta.description, tb.description) ?? textDiff(where, `tools · ${ta.name} schema`, ta.schema, tb.schema);
    if (found) return found;
  }
  return null;
}

function messagesDiff(had: ViewMessage[], now: ViewMessage[]): ConversationDifference | null {
  for (let i = 0; i < had.length; i++) {
    const where: Where = { section: "messages", message: i + 1 };
    const [ma, mb] = [had[i], now[i]];
    if (!mb) {
      return { ...where, location: `message ${i + 1} (${ma.role}) · missing from the new request`, previousBefore: "", previousAfter: ma.parts[0] ? preview(ma.parts[0]) : "", currentBefore: "", currentAfter: "" };
    }
    if (ma.role !== mb.role) return valueDiff(where, `message ${i + 1} · role ${ma.role} before, ${mb.role} now`, ma.role, mb.role);
    const found = partsDiff(where, `message ${i + 1} (${ma.role})`, ma.parts, mb.parts, false);
    if (found) return found;
  }
  return null;
}

function paramsDiff(previous: RequestView, current: RequestView): ParamDifference[] {
  const before = new Map(previous.params.map((p) => [p.name, p.value]));
  const after = new Map(current.params.map((p) => [p.name, p.value]));
  const out: ParamDifference[] = [];
  if (previous.model !== current.model) out.push({ name: "model", previous: previous.model, current: current.model });
  for (const [name, value] of after) if (before.get(name) !== value) out.push({ name, previous: before.get(name) ?? null, current: value });
  for (const [name, value] of before) if (!after.has(name)) out.push({ name, previous: value, current: null });
  return out;
}

// Compares the new request with what the server had after the previous one:
// that request plus its reply (null when none was recorded).
export function compareConversations(previous: RequestView, reply: ReplyView | null, current: RequestView): ConversationComparison {
  const notes: string[] = [];
  const had = [...previous.messages];
  if (!reply) notes.push(NO_REPLY_NOTE);
  else if (reply.parts.length === 0) notes.push(EMPTY_REPLY_NOTE);
  else had.push({ role: "assistant", parts: reply.parts.map(replyPart) });

  const difference =
    partsDiff({ section: "system" }, "system prompt", previous.system, current.system, true) ?? toolsDiff(previous.tools, current.tools) ?? messagesDiff(had, current.messages);
  const newTurnAt = difference ? null : had.length + 1;
  const summary = difference
    ? difference.location
    : current.messages.length > had.length
      ? `all matched; the new turn starts at message ${newTurnAt}`
      : `all matched; the new request adds nothing after message ${had.length}`;
  return { difference, serverMessages: had.length, newTurnAt, summary, params: paramsDiff(previous, current), notes };
}
