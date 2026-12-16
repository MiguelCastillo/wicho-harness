// The reply readers the wires offer the wire recordings viewer: each turns the
// bytes of a reply its own wire speaks into the same plain view (thinking, text
// and tool calls in arrival order, each with when its pieces arrived, plus the
// stop reason, an error inside the stream and any timings the server sent), so
// the page draws one shape and never reads a vendor's field itself.
//
// Unlike tap.ts, which keeps no words of the reply, these keep the words: the
// viewer exists to show them. Still pure: no React, no I/O, no SDK. The line
// splitting follows each wire's own stream shape (`data:` lines, one JSON event
// each, as the SDKs hand them to the wires); what each event means is the
// wire's reading, the same one wires/messages.ts and wires/completions.ts make.

// One piece of a reply, in the order its first piece arrived.
export type ReplyPartKind = "thinking" | "text" | "toolCall" | "redactedThinking" | "other";

export interface ReplyPart {
  kind: ReplyPartKind;
  // The words (thinking, text), the call's arguments as pretty JSON
  // (toolCall), the block's JSON as sent (other); "" for redacted thinking.
  text: string;
  // Tool call: the call's id and name as the stream gave them.
  id?: string;
  name?: string;
  // Thinking: whether it carries a signature (Claude's replies; llama.cpp
  // signs nothing).
  signed?: boolean;
  // When this part's first and last piece arrived, ms since the request
  // started; null when the recording has no chunk times or the reply wasn't
  // streamed. `deltas` counts the pieces, so a stalled block reads as pieces
  // early and none recent.
  firstAtMs: number | null;
  lastAtMs: number | null;
  deltas: number;
}

export interface ReplyView {
  // Which wire read it, in words for the page.
  wire: string;
  // true when the body was a stream of events; false when the whole body was
  // one JSON object (a reply the server didn't stream, or an error before any
  // stream).
  streamed: boolean;
  parts: ReplyPart[];
  model: string | null;
  stopReason: string | null;
  // An error event inside a stream that started fine, or an error object the
  // server sent instead of a stream.
  streamError: { type: string; message: string } | null;
  // The first byte of the reply and the first content piece, ms since the
  // request started.
  firstByteMs: number | null;
  firstTokenMs: number | null;
  lastEventMs: number | null;
  // A `timings` block a llama.cpp reply sent, as the server wrote it.
  timings: Record<string, unknown> | null;
  // "data:" lines that didn't parse as JSON, counted: a reply that lost a line
  // shows here instead of silently missing words. "[DONE]" markers don't count.
  unparsedLines: number;
}

// The response as the recording saw it: one chunk's text and the ms it arrived
// at (null when the recording has no time for it).
export interface ReplyChunk {
  t: number | null;
  text: string;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, any> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {});

// A call's arguments as they accumulated: pretty JSON, or the raw text when it
// isn't JSON (a stream cut mid-argument shows what did arrive).
function prettyArgs(raw: string): string {
  if (raw === "") return "{}";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2) ?? raw;
  } catch {
    return raw;
  }
}

// Splits the chunks into lines, each with the ms of the chunk that completed
// it. A line still open at the end keeps no time.
function timedLines(chunks: ReplyChunk[]): { text: string; t: number | null }[] {
  const out: { text: string; t: number | null }[] = [];
  let partial = "";
  for (const { t, text } of chunks) {
    const lines = (partial + text).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines) out.push({ text: line.trimEnd(), t });
  }
  if (partial.trim() !== "") out.push({ text: partial.trimEnd(), t: null });
  return out;
}

// Hands each "data:" line's JSON to `read`. Returns how many lines didn't
// parse and whether the body was a stream at all (any "data:" line).
function dataEvents(lines: { text: string; t: number | null }[], read: (e: any, t: number | null) => void): { unparsed: number; sawStream: boolean } {
  let unparsed = 0;
  let sawStream = false;
  for (const { text, t } of lines) {
    if (!text.startsWith("data:")) continue;
    sawStream = true;
    const payload = text.slice(5).trim();
    // OpenAI-style streams end with "data: [DONE]"; it carries no event.
    if (payload === "" || payload === "[DONE]") continue;
    let e: any;
    try {
      e = JSON.parse(payload);
    } catch {
      unparsed++;
      continue;
    }
    read(e, t);
  }
  return { unparsed, sawStream };
}

const cutError = (type: unknown, message: unknown) => ({ type: str(type) || "error", message: str(message).slice(0, 200) });

const newPart = (kind: ReplyPartKind, t: number | null, over: Partial<ReplyPart> = {}): ReplyPart => ({
  kind,
  text: "",
  firstAtMs: t,
  lastAtMs: null,
  deltas: 0,
  ...over,
});

// --- Messages (/v1/messages): Anthropic's stream of events, the shape the SDK
// feeds wires/messages.ts. Content blocks open, take deltas and close; a
// tool call's arguments arrive as fragments.

export function messagesReplyView(chunks: ReplyChunk[]): ReplyView | null {
  const lines = timedLines(chunks);
  const parts: ReplyPart[] = [];
  const open = new Map<number, ReplyPart>();
  const callArgs = new Map<number, string>();
  let model: string | null = null;
  let stopReason: string | null = null;
  let streamError: ReplyView["streamError"] = null;
  let firstTokenMs: number | null = null;
  let lastEventMs: number | null = null;

  const { unparsed, sawStream } = dataEvents(lines, (e, t) => {
    if (t !== null) lastEventMs = t;
    if (e?.type === "error" && e.error) {
      streamError = cutError(e.error.type, e.error.message);
      return;
    }
    if (e?.type === "message_start") {
      if (typeof e.message?.model === "string") model = e.message.model;
      return;
    }
    if (e?.type === "content_block_start" && typeof e.index === "number") {
      const block = obj(e.content_block);
      const part = (() => {
        switch (block.type) {
          case "text":
            return newPart("text", t);
          case "thinking":
            return newPart("thinking", t, { signed: false });
          case "redacted_thinking":
            return newPart("redactedThinking", t);
          case "tool_use":
            return newPart("toolCall", t, { id: str(block.id), name: str(block.name) });
          default:
            return newPart("other", t, { text: JSON.stringify(e.content_block ?? block) });
        }
      })();
      open.set(e.index, part);
      parts.push(part);
      return;
    }
    if (e?.type === "content_block_delta" && typeof e.index === "number") {
      const part = open.get(e.index);
      const d = obj(e.delta);
      if (!part) return;
      if (d.type === "text_delta" && part.kind === "text") {
        part.text += str(d.text);
        part.deltas++;
        part.lastAtMs = t;
        firstTokenMs ??= t;
      } else if (d.type === "thinking_delta" && part.kind === "thinking") {
        part.text += str(d.thinking);
        part.deltas++;
        part.lastAtMs = t;
        firstTokenMs ??= t;
      } else if (d.type === "input_json_delta" && part.kind === "toolCall") {
        callArgs.set(e.index, (callArgs.get(e.index) ?? "") + str(d.partial_json));
        part.deltas++;
        part.lastAtMs = t;
        firstTokenMs ??= t;
      } else if (d.type === "signature_delta" && part.kind === "thinking" && typeof d.signature === "string" && d.signature !== "") {
        part.signed = true;
      }
      return;
    }
    if (e?.type === "message_delta" && typeof e.delta?.stop_reason === "string") {
      stopReason = e.delta.stop_reason;
    }
  });

  if (!sawStream) return nonStreamed(chunks, "messages");
  for (const [index, args] of callArgs) {
    const part = open.get(index);
    if (part?.kind === "toolCall") part.text = prettyArgs(args);
  }
  return {
    wire: "Messages",
    streamed: true,
    parts,
    model,
    stopReason,
    streamError,
    firstByteMs: chunks.find((c) => c.t !== null)?.t ?? null,
    firstTokenMs,
    lastEventMs,
    timings: null,
    unparsedLines: unparsed,
  };
}

// --- Chat Completions (/v1/chat/completions): OpenAI's chunk stream, as
// llama.cpp serves it. Reasoning and text ride on delta fields; tool calls as
// fragments keyed by index. A `timings` block (llama.cpp) is kept as sent.

export function completionsReplyView(chunks: ReplyChunk[]): ReplyView | null {
  const lines = timedLines(chunks);
  const parts: ReplyPart[] = [];
  const channels = new Map<string, ReplyPart>();
  const callArgs = new Map<number, string>();
  let model: string | null = null;
  let stopReason: string | null = null;
  let streamError: ReplyView["streamError"] = null;
  let firstTokenMs: number | null = null;
  let lastEventMs: number | null = null;
  let timings: Record<string, unknown> | null = null;

  const channel = (name: string, kind: ReplyPartKind, t: number | null, over: Partial<ReplyPart> = {}): ReplyPart => {
    const found = channels.get(name);
    if (found) return found;
    const part = newPart(kind, t, over);
    channels.set(name, part);
    parts.push(part);
    return part;
  };

  const { unparsed, sawStream } = dataEvents(lines, (e, t) => {
    if (t !== null) lastEventMs = t;
    if (e?.error && typeof e.error === "object") {
      streamError = cutError(e.error.type, e.error.message);
      return;
    }
    if (typeof e?.model === "string" && e.model) model ??= e.model;
    if (e?.timings && typeof e.timings === "object") timings = obj(e.timings);
    const finish = e?.choices?.[0]?.finish_reason;
    if (typeof finish === "string") stopReason = finish;
    const delta = obj(e?.choices?.[0]?.delta);
    if (typeof delta.reasoning_content === "string" && delta.reasoning_content !== "") {
      const part = channel("reasoning", "thinking", t, { signed: false });
      part.text += delta.reasoning_content;
      part.deltas++;
      part.lastAtMs = t;
      firstTokenMs ??= t;
    }
    if (typeof delta.content === "string" && delta.content !== "") {
      const part = channel("content", "text", t);
      part.text += delta.content;
      part.deltas++;
      part.lastAtMs = t;
      firstTokenMs ??= t;
    }
    for (const f of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const frag = obj(f);
      const index = typeof frag.index === "number" ? frag.index : 0;
      const part = channel(`tool:${index}`, "toolCall", t, { id: "", name: "" });
      if (typeof frag.id === "string" && frag.id !== "") part.id = frag.id;
      if (typeof obj(frag.function).name === "string") part.name += str(obj(frag.function).name);
      if (typeof obj(frag.function).arguments === "string") {
        callArgs.set(index, (callArgs.get(index) ?? "") + str(obj(frag.function).arguments));
        part.text = prettyArgs(callArgs.get(index)!);
      }
      part.deltas++;
      part.lastAtMs = t;
      firstTokenMs ??= t;
    }
  });

  if (!sawStream) return nonStreamed(chunks, "completions");
  return {
    wire: "Chat Completions",
    streamed: true,
    parts,
    model,
    stopReason,
    streamError,
    firstByteMs: chunks.find((c) => c.t !== null)?.t ?? null,
    firstTokenMs,
    lastEventMs,
    timings,
    unparsedLines: unparsed,
  };
}

// A body that wasn't a stream at all: one JSON object, a Messages reply or a
// Chat Completions one (an unstreamed reply, or an error before any stream).
// Null when it isn't JSON either, so the page shows the raw body.
function nonStreamed(chunks: ReplyChunk[], wire: "messages" | "completions"): ReplyView | null {
  const text = chunks.map((c) => c.text).join("");
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  const base = {
    streamed: false,
    model: typeof body?.model === "string" ? body.model : null,
    stopReason: null as string | null,
    streamError: null as ReplyView["streamError"],
    firstByteMs: null,
    firstTokenMs: null,
    lastEventMs: null,
    timings: null as Record<string, unknown> | null,
    unparsedLines: 0,
  };
  const part = (kind: ReplyPartKind, over: Partial<ReplyPart> = {}): ReplyPart => ({ ...newPart(kind, null, over), firstAtMs: null, lastAtMs: null, deltas: 0 });
  if (body && typeof body === "object" && body.error && typeof body.error === "object") {
    base.streamError = cutError(body.error.type, body.error.message);
    return { ...base, wire: wire === "messages" ? "Messages" : "Chat Completions", parts: [] };
  }
  const parts: ReplyPart[] = [];
  if (wire === "messages" && Array.isArray(body?.content)) {
    for (const b of body.content) {
      const block = obj(b);
      if (block.type === "text") parts.push(part("text", { text: str(block.text) }));
      else if (block.type === "thinking") parts.push(part("thinking", { text: str(block.thinking), signed: str(block.signature) !== "" }));
      else if (block.type === "redacted_thinking") parts.push(part("redactedThinking"));
      else if (block.type === "tool_use") parts.push(part("toolCall", { id: str(block.id), name: str(block.name), text: prettyArgs(typeof block.input === "string" ? block.input : JSON.stringify(block.input ?? {})) }));
      else parts.push(part("other", { text: JSON.stringify(block) }));
    }
    base.stopReason = typeof body.stop_reason === "string" ? body.stop_reason : null;
  } else if (wire === "completions" && Array.isArray(body?.choices)) {
    const msg = obj(body.choices[0]?.message);
    if (typeof msg.reasoning_content === "string" && msg.reasoning_content !== "") parts.push(part("thinking", { text: msg.reasoning_content, signed: false }));
    if (typeof msg.content === "string" && msg.content !== "") parts.push(part("text", { text: msg.content }));
    for (const call of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
      const fn = obj(obj(call).function);
      parts.push(part("toolCall", { id: str(call.id), name: str(fn.name), text: prettyArgs(str(fn.arguments)) }));
    }
    base.stopReason = typeof body.choices[0]?.finish_reason === "string" ? body.choices[0].finish_reason : null;
  }
  return { ...base, wire: wire === "messages" ? "Messages" : "Chat Completions", parts };
}

// The reader for a request path (the paths tapForPath knows), or undefined for
// a path whose reply no wire reads. A reader returns null when the body isn't
// a stream or JSON its wire knows, and the page then shows the raw body.
export function replyViewForPath(path: string): ((chunks: ReplyChunk[]) => ReplyView | null) | undefined {
  if (path === "/v1/messages") return messagesReplyView;
  if (path === "/v1/chat/completions") return completionsReplyView;
  return undefined;
}

// A recorded response's exact bytes, split into the chunks the server sent,
// each with the ms it arrived at, decoded as UTF-8 (a character split across
// two chunks stays whole). Bytes past the last chunk's range (a recording
// whose chunk list is short) arrive with no time.
export function replyChunks(base64: string, chunkTimes: readonly { t: number; offset: number; bytes: number }[]): ReplyChunk[] {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const decoder = new TextDecoder("utf-8");
  const out: ReplyChunk[] = [];
  let pos = 0;
  for (const c of chunkTimes) {
    const end = c.offset + c.bytes;
    if (c.offset < pos || end > bytes.length || end < c.offset) continue;
    out.push({ t: c.t, text: decoder.decode(bytes.subarray(pos, end), { stream: true }) });
    pos = end;
  }
  if (pos < bytes.length) out.push({ t: null, text: decoder.decode(bytes.subarray(pos), { stream: true }) });
  const flush = decoder.decode();
  if (flush !== "") {
    if (out.length) out[out.length - 1].text += flush;
    else out.push({ t: null, text: flush });
  }
  return out;
}