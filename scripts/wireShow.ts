// Wire show: prints a capture made by wire:relay as a readable timeline. It reads
// the saved files only and never talks to a server.
//
//   npm run wire:show -- <capture folder> [N]
//
// Per exchange (or only exchange N): the path, status and model, the thinking
// fields the request sent (thinking, chat_template_kwargs, reasoning_effort, …),
// the history's shape (role and block types per message, and whether any
// thinking or reasoning was sent back), then the response in the order it
// arrived. An Anthropic stream shows each content block (index, type, delta
// kinds with counts and characters, first and last ms); an OpenAI stream shows
// runs of reasoning_content, content and tool_calls deltas. Times are ms since
// the relay got the request, taken from N.res.chunks.jsonl.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

type Json = Record<string, any>;

export interface SseEvent {
  event?: string;
  data: string;
  // Byte offset in the raw response just after this event, to find when it arrived.
  endByte: number;
}

// When the byte at `offset` arrived, in ms since the request; null if unknown.
export type Clock = (offset: number) => number | null;

// Server-sent events from the raw bytes. Splits on "\n" bytes, which is safe in UTF-8.
export function parseSse(raw: Buffer): SseEvent[] {
  const events: SseEvent[] = [];
  let pos = 0;
  let event: string | undefined;
  let data: string[] = [];
  while (pos < raw.length) {
    const nl = raw.indexOf(10, pos);
    let line = raw.subarray(pos, nl < 0 ? raw.length : nl).toString("utf8");
    pos = nl < 0 ? raw.length : nl + 1;
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (line === "") {
      if (data.length || event) events.push({ event, data: data.join("\n"), endByte: pos });
      event = undefined;
      data = [];
      continue;
    }
    if (line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  if (data.length || event) events.push({ event, data: data.join("\n"), endByte: raw.length });
  return events;
}

// A clock from the relay's chunk log: the byte arrived with the first chunk that reaches it.
export function chunkClock(chunks: { ms: number; bytes: number }[]): Clock {
  const ends: number[] = [];
  let total = 0;
  for (const c of chunks) ends.push((total += c.bytes));
  return (offset) => {
    const i = ends.findIndex((end) => end >= offset);
    return i < 0 ? null : chunks[i].ms;
  };
}

const noClock: Clock = () => null;

function json(text: string): Json | null {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

function ms(t: number | null) {
  return t === null ? "     ?  " : `${t.toFixed(0).padStart(6)}ms`;
}

function span(a: number | null, b: number | null) {
  return `${ms(a)}–${b === null ? "?" : `${b.toFixed(0)}ms`}`;
}

function preview(text: string, n = 60) {
  const one = text.replace(/\s+/g, " ").trim();
  return JSON.stringify(one.length > n ? one.slice(0, n) + "…" : one);
}

// "a, b×2, c" for consecutive repeats.
function runs(items: string[]) {
  const out: [string, number][] = [];
  for (const item of items) {
    const last = out[out.length - 1];
    if (last && last[0] === item) last[1]++;
    else out.push([item, 1]);
  }
  return out.map(([item, n]) => (n > 1 ? `${item}×${n}` : item)).join(", ");
}

// ---- the request ----

// Top-level fields that switch or tune thinking, whatever the API calls them.
export function thinkingFields(body: Json) {
  const out: Json = {};
  for (const [k, v] of Object.entries(body)) if (/think|reason|effort|template_kwargs/i.test(k)) out[k] = v;
  return out;
}

function blockTypes(content: unknown): string[] {
  if (typeof content === "string") return content ? [`text(${content.length})`] : [];
  if (!Array.isArray(content)) return content == null ? [] : ["?"];
  return content.map((b: Json) => {
    const type = String(b?.type ?? "?");
    if (type === "tool_use") return `tool_use ${b.name}`;
    if (type === "thinking") return `THINKING(${String(b.thinking ?? "").length})`;
    if (type === "redacted_thinking") return "REDACTED_THINKING";
    return type;
  });
}

// One line per message: role and its blocks in order. Thinking or reasoning sent back is in capitals.
export function historyShape(body: Json): string[] {
  const lines: string[] = [];
  const messages: Json[] = Array.isArray(body.messages) ? body.messages : [];
  const sentBack: number[] = [];
  if (body.system !== undefined) lines.push(`system: ${typeof body.system === "string" ? `text(${body.system.length})` : runs(blockTypes(body.system))}`);
  messages.forEach((m, i) => {
    const parts = blockTypes(m.content);
    for (const field of ["reasoning_content", "reasoning", "thinking"]) {
      if (typeof m[field] === "string" && m[field]) parts.unshift(`${field.toUpperCase()}(${m[field].length})`);
    }
    if (Array.isArray(m.tool_calls)) parts.push(...m.tool_calls.map((c: Json) => `tool_call ${c.function?.name ?? "?"}`));
    if (m.role === "tool") parts.unshift(`for ${m.tool_call_id ?? "?"}`);
    if (parts.some((p) => /^(THINKING|REDACTED_THINKING|REASONING)/.test(p))) sentBack.push(i);
    lines.push(`#${i} ${m.role}: ${runs(parts) || "(empty)"}`);
  });
  lines.push(`thinking sent back: ${sentBack.length ? `yes, in message ${sentBack.map((i) => `#${i}`).join(", ")}` : "no"}`);
  return lines;
}

// ---- the response ----

interface OpenBlock {
  type: string;
  name?: string;
  start: number | null;
  last: number | null;
  deltas: Map<string, { n: number; chars: number }>;
  text: string;
}

function deltaText(delta: Json) {
  return String(delta.thinking ?? delta.text ?? delta.partial_json ?? delta.signature ?? "");
}

// The Anthropic stream as one line per content block, in the order the blocks ended, plus message events.
export function anthropicTimeline(events: SseEvent[], at: Clock = noClock): string[] {
  const lines: string[] = [];
  const open = new Map<number, OpenBlock>();
  let pings = 0;
  const close = (index: number, end: number | null, note = "") => {
    const b = open.get(index)!;
    open.delete(index);
    const deltas = [...b.deltas].map(([kind, d]) => `${kind}×${d.n} ${d.chars} chars`).join(", ") || "no deltas";
    const name = b.name ? ` ${b.name}` : "";
    const text = b.text ? `  ${preview(b.text)}` : "";
    lines.push(`${span(b.start, end)}  #${index} ${b.type}${name}: ${deltas}${note}${text}`);
  };
  for (const e of events) {
    const d = json(e.data);
    const t = at(e.endByte);
    if (!d) {
      lines.push(`${ms(t)}  unreadable event ${e.event ?? ""}: ${preview(e.data)}`);
      continue;
    }
    switch (d.type) {
      case "message_start":
        lines.push(`${ms(t)}  message_start model=${d.message?.model ?? "?"} input_tokens=${d.message?.usage?.input_tokens ?? "?"}`);
        break;
      case "content_block_start": {
        const cb = d.content_block ?? {};
        open.set(d.index, { type: String(cb.type ?? "?"), name: cb.name, start: t, last: t, deltas: new Map(), text: String(cb.thinking ?? cb.text ?? "") });
        break;
      }
      case "content_block_delta": {
        const b = open.get(d.index);
        if (!b) {
          lines.push(`${ms(t)}  delta for block #${d.index} that never started: ${d.delta?.type}`);
          break;
        }
        const kind = String(d.delta?.type ?? "?");
        const text = deltaText(d.delta ?? {});
        const seen = b.deltas.get(kind) ?? { n: 0, chars: 0 };
        b.deltas.set(kind, { n: seen.n + 1, chars: seen.chars + text.length });
        if (kind !== "signature_delta") b.text += text;
        b.last = t;
        break;
      }
      case "content_block_stop":
        if (open.has(d.index)) close(d.index, t);
        else lines.push(`${ms(t)}  stop for block #${d.index} that never started`);
        break;
      case "message_delta":
        lines.push(`${ms(t)}  message_delta stop_reason=${d.delta?.stop_reason ?? "?"} output_tokens=${d.usage?.output_tokens ?? "?"}`);
        break;
      case "message_stop":
        lines.push(`${ms(t)}  message_stop`);
        break;
      case "ping":
        pings++;
        break;
      case "error":
        lines.push(`${ms(t)}  error ${d.error?.type ?? ""}: ${d.error?.message ?? JSON.stringify(d)}`);
        break;
      default:
        lines.push(`${ms(t)}  ${d.type ?? e.event ?? "?"}`);
    }
  }
  for (const [index, b] of open) close(index, b.last, " (no stop)");
  if (pings) lines.push(`(${pings} ping${pings > 1 ? "s" : ""})`);
  return lines;
}

interface Run {
  kind: string;
  n: number;
  chars: number;
  start: number | null;
  end: number | null;
  text: string;
}

// The OpenAI stream as runs of the same delta kind, in arrival order.
export function openaiTimeline(events: SseEvent[], at: Clock = noClock): string[] {
  const lines: string[] = [];
  // Written as a cast so the type checker doesn't decide it stays null (the helpers below change it).
  let run = null as Run | null;
  const flush = () => {
    if (!run) return;
    lines.push(`${span(run.start, run.end)}  ${run.kind}: ${run.n} chunk${run.n > 1 ? "s" : ""}, ${run.chars} chars  ${preview(run.text)}`);
    run = null;
  };
  const add = (kind: string, text: string, t: number | null) => {
    if (run && run.kind === kind) {
      run.n++;
      run.chars += text.length;
      run.text += text;
      run.end = t;
      return;
    }
    flush();
    run = { kind, n: 1, chars: text.length, start: t, end: t, text };
  };
  for (const e of events) {
    const t = at(e.endByte);
    if (e.data.trim() === "[DONE]") {
      flush();
      lines.push(`${ms(t)}  [DONE]`);
      continue;
    }
    const d = json(e.data);
    if (!d) {
      flush();
      lines.push(`${ms(t)}  unreadable event: ${preview(e.data)}`);
      continue;
    }
    if (d.error) {
      flush();
      lines.push(`${ms(t)}  error: ${d.error.message ?? JSON.stringify(d.error)}`);
      continue;
    }
    const choice = d.choices?.[0];
    const delta: Json = choice?.delta ?? {};
    for (const field of ["reasoning_content", "reasoning"]) {
      if (typeof delta[field] === "string" && delta[field]) add(field, delta[field], t);
    }
    if (typeof delta.content === "string" && delta.content) add("content", delta.content, t);
    if (Array.isArray(delta.tool_calls)) {
      for (const call of delta.tool_calls) {
        const kind = `tool_calls[${call.index ?? 0}]${call.function?.name ? ` ${call.function.name}` : ""}`;
        // The name comes on the first chunk only; later chunks of the same call join its run.
        const sameCall = run !== null && run.kind.startsWith(`tool_calls[${call.index ?? 0}]`) ? run.kind : null;
        add(sameCall ?? kind, String(call.function?.arguments ?? ""), t);
      }
    }
    if (choice?.finish_reason) {
      flush();
      lines.push(`${ms(t)}  finish_reason=${choice.finish_reason}`);
    }
    if (d.usage && !choice) {
      flush();
      lines.push(`${ms(t)}  usage prompt=${d.usage.prompt_tokens ?? "?"} completion=${d.usage.completion_tokens ?? "?"}`);
    }
  }
  flush();
  return lines;
}

// A reply that was not streamed: its parts in order.
export function wholeReply(d: Json): string[] {
  if (Array.isArray(d.content)) {
    return [
      ...d.content.map((b: Json, i: number) => `#${i} ${b.type}${b.name ? ` ${b.name}` : ""}${b.thinking ?? b.text ? `  ${preview(String(b.thinking ?? b.text))}` : ""}`),
      `stop_reason=${d.stop_reason ?? "?"}`,
    ];
  }
  const message = d.choices?.[0]?.message;
  if (message) {
    const lines: string[] = [];
    for (const field of ["reasoning_content", "reasoning", "content"]) {
      if (typeof message[field] === "string" && message[field]) lines.push(`${field}: ${message[field].length} chars  ${preview(message[field])}`);
    }
    for (const call of message.tool_calls ?? []) lines.push(`tool_call ${call.function?.name ?? "?"}`);
    lines.push(`finish_reason=${d.choices[0].finish_reason ?? "?"}`);
    return lines;
  }
  if (d.error) return [`error: ${d.error.message ?? JSON.stringify(d.error)}`];
  return [`(JSON with keys ${Object.keys(d).join(", ")})`];
}

// ---- one exchange ----

function readJson(path: string): Json | null {
  return existsSync(path) ? json(readFileSync(path, "utf8")) : null;
}

function decode(raw: Buffer, encoding: unknown): Buffer {
  if (encoding === "gzip") return gunzipSync(raw);
  if (encoding === "br") return brotliDecompressSync(raw);
  if (encoding === "deflate") return inflateSync(raw);
  return raw;
}

export function exchangeNumbers(folder: string) {
  return readdirSync(folder)
    .map((f) => /^(\d+)\.req\.json$/.exec(f)?.[1])
    .filter((n): n is string => !!n)
    .sort();
}

export function showExchange(folder: string, n: string): string {
  const file = (suffix: string) => resolve(folder, `${n}.${suffix}`);
  const req = readJson(file("req.json")) ?? {};
  const meta = readJson(file("res.meta.json")) ?? {};
  const out: string[] = [];
  const bodyBytes = existsSync(file("req.body")) ? readFileSync(file("req.body")) : Buffer.from(String(req.body ?? ""), req.bodyEncoding === "base64" ? "base64" : "utf8");
  const body = json(bodyBytes.toString("utf8"));
  out.push(`=== ${n}  ${req.method ?? "?"} ${req.path ?? "?"}  → ${meta.status ?? "no response"}  ${req.time ?? ""}`);
  if (meta.error) out.push(`error: ${meta.error}`);
  if (body) {
    const tools: Json[] = Array.isArray(body.tools) ? body.tools : [];
    out.push(`model: ${body.model ?? "?"}  stream: ${body.stream ?? false}  max_tokens: ${body.max_tokens ?? "-"}  tools: ${tools.length}`);
    out.push(`thinking fields: ${JSON.stringify(thinkingFields(body))}`);
    if (Array.isArray(body.messages)) {
      out.push("history:");
      out.push(...historyShape(body).map((l) => `  ${l}`));
    }
  } else if (bodyBytes.length) out.push(`request body: ${bodyBytes.length} bytes, not JSON`);

  if (!existsSync(file("res.raw"))) return out.join("\n");
  const headers: Json = meta.headers ?? {};
  const encoding = headers["content-encoding"];
  let raw: Buffer = readFileSync(file("res.raw"));
  let at: Clock = noClock;
  if (encoding && encoding !== "identity") {
    raw = decode(raw, encoding);
    out.push(`(response was ${encoding}-compressed: times per event unknown)`);
  } else if (existsSync(file("res.chunks.jsonl"))) {
    const chunks = readFileSync(file("res.chunks.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    at = chunkClock(chunks);
    if (chunks.length) out.push(`response: ${raw.length} bytes in ${chunks.length} chunks, first ${chunks[0].ms}ms, last ${chunks[chunks.length - 1].ms}ms`);
  }
  const type = String(headers["content-type"] ?? "");
  const anthropic = /\/messages\b/.test(String(req.path ?? ""));
  if (type.includes("event-stream") || /^(event|data):/m.test(raw.subarray(0, 200).toString("utf8"))) {
    const events = parseSse(raw);
    const isAnthropic = anthropic || events.some((e) => e.event === "message_start" || /"type":\s*"message_start"/.test(e.data));
    out.push(isAnthropic ? "response (Anthropic stream):" : "response (OpenAI stream):");
    out.push(...(isAnthropic ? anthropicTimeline(events, at) : openaiTimeline(events, at)).map((l) => `  ${l}`));
  } else {
    const d = json(raw.toString("utf8"));
    if (d && body && Array.isArray(body.messages)) {
      out.push("response (not streamed):");
      out.push(...wholeReply(d).map((l) => `  ${l}`));
    } else out.push(`response: ${raw.length} bytes${d ? `, JSON with keys ${Object.keys(d).slice(0, 8).join(", ")}` : ""}`);
  }
  return out.join("\n");
}

export function showCapture(folder: string, only?: string): string {
  const all = exchangeNumbers(folder);
  const wanted = only === undefined ? all : all.filter((n) => Number(n) === Number(only));
  if (!wanted.length) return only === undefined ? `No exchanges in ${folder}` : `No exchange ${only} in ${folder} (it has ${all.length})`;
  return [`${folder}: ${all.length} exchange(s)`, ...wanted.map((n) => showExchange(folder, n))].join("\n\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [folder, only] = process.argv.slice(2);
  if (!folder || !existsSync(folder)) {
    console.error("Usage: npm run wire:show -- <capture folder> [N]");
    process.exit(2);
  }
  console.log(showCapture(resolve(folder), only));
}
