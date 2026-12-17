// Replay: sends one captured chat request N times through a running wicho
// server's model proxy, and records how each reply ended. It is the debugging
// companion to the wire recordings: take what really went over the wire and
// ask the same question again and again.
//
//   npm run replay -- <recording folder | request body file> [runs] [out folder]
//                     [--connector name] [--path /v1/...] [--server http://127.0.0.1:5172]
//
// The source is either a wire recording folder (under the data folder's
// wire/<chat>/<request>/, with its meta.json and request.bin) or a saved
// request body file (a wire:relay N.req.body, or any JSON body). For a
// recording the connector and path come from meta.json; for a body file they
// come from --connector/--path (or from the server's connectors when there is
// only one, and from the body's shape otherwise — see pathForBody).
//
// Keys never leave the server: the request goes to the server's proxy at
// /api/c/<connector id>/..., which adds the stored key itself. The script
// never reads a key file, never reads the settings' api keys and never talks
// to the model server directly; the only thing it sends is the recorded body.
//
// Per run the out folder gets:
//   N.res.raw        the reply body as received
// and summary.jsonl gains one line per run as it finishes:
//   run, status, outcome ("acted" | "empty" | "length" | "error"), stopReason,
//   model, seconds, tokens (input, cacheRead = reused tokens when the server
//   reports them, cacheWrite, output), tool call names, text/thinking chars,
//   any stream error, and the request id the proxy labelled the reply with.
// A summary.json with the totals is written at the end.
//
// The reply's own reading stays in the shared wire modules: tokens and stop
// reasons come from shared/connections/tap.ts, and "did the reply act" from
// shared/connections/replyView.ts. Nothing here parses a vendor's fields.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REQUEST_ID_HEADER, tapForPath } from "../shared/connections/tap.ts";
import { replyViewForPath, type ReplyChunk, type ReplyView } from "../shared/connections/replyView.ts";

const CHECKOUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// --- Reading the source ---------------------------------------------------

export interface ReplaySource {
  // The request body, byte for byte.
  body: Uint8Array;
  // The connector's NAME, as the recording stored it (connectors can be
  // renamed; the server matches it against its list at run time).
  connector: string;
  method: string;
  path: string;
  // Only the names a recording keeps (no key is ever in them); forwarded as
  // the request's headers.
  requestHeaders: Record<string, string>;
  from: "recording" | "file";
  // Where a recording came from, for the summary.
  chat?: string | null;
  requestId?: string;
}

// A recording's own header names, kept from meta.json and sent on. Same
// allow-list the recording applies on the way in (wireRecording.ts), so a
// hand-edited meta.json can't smuggle a key through.
const FORWARD_HEADERS = ["content-type", "anthropic-version", "anthropic-beta"];

export function readRecording(dir: string): ReplaySource {
  const metaPath = path.join(dir, "meta.json");
  const bodyPath = path.join(dir, "request.bin");
  if (!existsSync(metaPath)) throw new Error(`${dir} has no meta.json: not a wire recording folder`);
  let meta: any;
  try {
    meta = JSON.parse(readFileSync(metaPath, "utf8"));
  } catch {
    throw new Error(`${metaPath} is not readable JSON`);
  }
  if (!meta || typeof meta !== "object" || typeof meta.connector !== "string" || typeof meta.path !== "string") {
    throw new Error(`${metaPath} is missing the connector or path a replay needs`);
  }
  if (!existsSync(bodyPath)) throw new Error(`${dir} has no request.bin: the recording never got its body on disk`);
  const body = readFileSync(bodyPath);
  if (body.byteLength === 0) throw new Error(`${bodyPath} is empty`);
  const kept = meta.request?.headers && typeof meta.request.headers === "object" ? meta.request.headers : {};
  const requestHeaders: Record<string, string> = {};
  for (const name of FORWARD_HEADERS) {
    if (typeof kept[name] === "string") requestHeaders[name] = kept[name];
  }
  return {
    body,
    connector: meta.connector,
    method: typeof meta.method === "string" ? meta.method : "POST",
    path: meta.path,
    requestHeaders,
    from: "recording",
    chat: typeof meta.chat === "string" ? meta.chat : null,
    requestId: typeof meta.id === "string" ? meta.id : undefined,
  };
}

export function readBodyFile(file: string): Uint8Array {
  if (!existsSync(file)) throw new Error(`No such file: ${file}`);
  const body = readFileSync(file);
  if (body.byteLength === 0) throw new Error(`${file} is empty`);
  return body;
}

// Which wire path a body file asked for. A recording names its own path; a
// saved body file has to be worked out: --path when given, else the body's
// shape (a top-level "system" is the Messages API; a "system" role message is
// Chat Completions), else the connector's own API (Anthropic speaks Messages,
// a llama connector speaks what its `api` says).
export function pathForBody(body: Uint8Array, connector: { kind?: string; api?: string }, explicit?: string): string {
  if (explicit) {
    if (!explicit.startsWith("/") || /\s/.test(explicit)) throw new Error(`--path must start with /, got ${JSON.stringify(explicit)}`);
    return explicit;
  }
  let parsed: any;
  try {
    parsed = JSON.parse(Buffer.from(body).toString("utf8"));
  } catch {
    throw new Error("The body file is not JSON, so its wire path can't be worked out; pass --path /v1/messages or /v1/chat/completions");
  }
  if (parsed && typeof parsed === "object") {
    if (parsed.system !== undefined) return "/v1/messages";
    if (Array.isArray(parsed.messages) && parsed.messages.some((m: any) => m && typeof m === "object" && m.role === "system")) {
      return "/v1/chat/completions";
    }
  }
  if (connector.kind === "anthropic") return "/v1/messages";
  if (connector.api === "openai") return "/v1/chat/completions";
  return "/v1/messages";
}

// --- Summarizing one reply -------------------------------------------------

export type ReplayOutcome = "acted" | "empty" | "length" | "error";

export interface ReplayTokens {
  // Fresh input tokens (cache reads taken out, as the taps report them).
  input: number | null;
  // Reused (cache-read) tokens, when the server reports them.
  cacheRead: number | null;
  cacheWrite: number | null;
  output: number | null;
}

export interface ReplaySummary {
  outcome: ReplayOutcome;
  status: number;
  // Why the reply stopped, when the stream said ("stop", "tool_calls",
  // "length", "max_tokens", ...).
  stopReason: string | null;
  model: string | null;
  tokens: ReplayTokens;
  // What went wrong, when the run is an error: the proxy's status, an error
  // event in the stream, or the first bytes of a body no wire can read.
  error: string | null;
  // The tool calls the reply made, by name.
  toolCalls: string[];
  textChars: number;
  thinkingChars: number;
  // true when the body was a stream of events, false when it was one JSON
  // object, null when no wire could read it at all.
  streamed: boolean | null;
  // "data:" lines that didn't parse, counted (replyView's own count).
  unparsedLines: number;
}

const charsOf = (view: ReplyView, kinds: string[]) => view.parts.filter((p) => kinds.includes(p.kind)).reduce((n, p) => n + p.text.length, 0);

// How one reply ended, from the status and the reply's own bytes. The wire
// reading (tokens, stop reason, the parts of the reply) comes from the shared
// modules; this only puts them into the four outcomes: acted (the reply sent
// text or a tool call), length (it stopped for running out of room), empty (it
// stopped without sending anything) and error (a status or stream failure, or
// a body no wire reads).
export function summarizeReply(status: number, requestPath: string, chunks: ReplyChunk[]): ReplaySummary {
  const tap = tapForPath(requestPath);
  const text = chunks.map((c) => c.text).join("");
  if (tap) tap.feed(text);
  const facts = tap?.result();
  const view = replyViewForPath(requestPath)?.(chunks) ?? null;

  const streamError = view?.streamError ?? facts?.streamError ?? null;
  let outcome: ReplayOutcome;
  let error: string | null = null;
  if (status < 200 || status >= 300) {
    outcome = "error";
    error = streamError ? `${streamError.type}: ${streamError.message}` : text.slice(0, 300) || `the server answered ${status}`;
  } else if (streamError) {
    outcome = "error";
    error = `${streamError.type}: ${streamError.message}`;
  } else if (!view) {
    outcome = "error";
    error = "the reply body is not a stream or JSON this wire reads";
  } else if (view.parts.some((p) => p.kind === "toolCall" || (p.kind === "text" && p.text.trim() !== ""))) {
    outcome = "acted";
  } else if (view.stopReason === "length" || view.stopReason === "max_tokens") {
    outcome = "length";
  } else {
    outcome = "empty";
  }

  return {
    outcome,
    status,
    stopReason: view?.stopReason ?? facts?.stopReason ?? null,
    model: view?.model ?? facts?.model ?? null,
    tokens: {
      input: facts?.input ?? null,
      cacheRead: facts?.cacheRead ?? null,
      cacheWrite: facts?.cacheWrite ?? null,
      output: facts?.output ?? null,
    },
    error,
    toolCalls: view ? view.parts.filter((p) => p.kind === "toolCall").map((p) => p.name ?? "").filter(Boolean) : [],
    textChars: view ? charsOf(view, ["text"]) : 0,
    thinkingChars: view ? charsOf(view, ["thinking"]) : 0,
    streamed: view?.streamed ?? null,
    unparsedLines: view?.unparsedLines ?? 0,
  };
}

// --- Sending through the server's proxy ------------------------------------

interface PublicConnector {
  id: string;
  name: string;
  kind?: string;
  api?: string;
}

// The server's own connector list (backend/models/connectors.ts): ids and
// names only, never keys. This is how the script finds the proxy's folder for
// a connector without reading any settings file itself.
export async function listConnectors(server: string): Promise<PublicConnector[]> {
  const res = await fetch(`${server}/api/connectors`);
  if (!res.ok) throw new Error(`The wicho server at ${server} answered ${res.status} for /api/connectors`);
  const body: any = await res.json();
  const list = Array.isArray(body?.connectors) ? body.connectors : [];
  return list.filter((c: any) => c && typeof c.id === "string" && typeof c.name === "string");
}

export function pickConnector(connectors: PublicConnector[], name: string | undefined): PublicConnector {
  if (name) {
    const found = connectors.find((c) => c.name === name);
    if (!found) throw new Error(`No connector named ${JSON.stringify(name)} on the server; it has: ${connectors.map((c) => c.name).join(", ") || "(none)"}`);
    return found;
  }
  if (connectors.length === 1) return connectors[0];
  throw new Error(
    connectors.length === 0
      ? "The server has no connectors; add one in Settings first"
      : `Which connector? Pass --connector <name>; the server has: ${connectors.map((c) => c.name).join(", ")}`,
  );
}

// One run: the request through the proxy, the reply collected as chunks with
// their arrival times, and the summary. The raw body is returned for saving.
export async function replayOnce(
  target: string,
  source: Pick<ReplaySource, "body" | "method" | "requestHeaders">,
): Promise<{ status: number; requestId: string | null; chunks: ReplyChunk[]; seconds: number; raw: string }> {
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  const res = await fetch(target, {
    method: source.method,
    headers: { ...source.requestHeaders },
    body: Buffer.from(source.body),
  });
  const chunks: ReplyChunk[] = [];
  const decoder = new TextDecoder("utf-8");
  if (res.body) {
    for await (const part of res.body as any) {
      chunks.push({ t: ms(), text: decoder.decode(part, { stream: true }) });
    }
  }
  const tail = decoder.decode();
  if (tail !== "") chunks.push({ t: null, text: tail });
  return {
    status: res.status,
    requestId: res.headers.get(REQUEST_ID_HEADER),
    chunks,
    seconds: Math.round(((performance.now() - started) / 1000) * 10) / 10,
    raw: chunks.map((c) => c.text).join(""),
  };
}

// --- Command line -----------------------------------------------------------

function arg(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : undefined;
}

const positional = (args: string[]) => args.filter((a, i) => !a.startsWith("--") && !(args[i - 1]?.startsWith("--") ?? false));

function defaultOutDir(name: string): string {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return path.join(CHECKOUT, "tmp", "wire", "replay", `${name.replace(/[^\w.-]+/g, "_")}-${stamp}`);
}

async function main() {
  const args = process.argv.slice(2);
  const positions = positional(args);
  const source = positions[0];
  if (!source) {
    console.error(
      "Usage: npm run replay -- <recording folder | request body file> [runs] [out folder]\n" +
        "           [--connector name] [--path /v1/...] [--server http://127.0.0.1:5172]",
    );
    process.exit(2);
  }
  const runs = Math.max(1, Number(positions[1] ?? 5) || 5);
  const outArg = positions[2];
  const server = arg(args, "--server") ?? `http://127.0.0.1:${arg(args, "--port") ?? 5172}`;

  // The source: a recording folder brings its own connector and path; a body
  // file needs them worked out (flags, the body's shape, the connector's API).
  const connectors = await listConnectors(server);
  let resolved: ReplaySource;
  let name: string;
  if (existsSync(source) && !path.extname(source)) {
    resolved = readRecording(source);
    name = resolved.requestId ?? "recording";
  } else {
    const body = readBodyFile(source);
    const connector = pickConnector(connectors, arg(args, "--connector"));
    resolved = {
      body,
      connector: connector.name,
      method: "POST",
      path: pathForBody(body, connector, arg(args, "--path")),
      requestHeaders: { "content-type": "application/json" },
      from: "file",
    };
    name = path.basename(source, path.extname(source));
  }
  if (!tapForPath(resolved.path) && !replyViewForPath(resolved.path)) {
    console.error(`No wire reads ${resolved.path}; only /v1/messages and /v1/chat/completions can be replayed.`);
    process.exit(2);
  }
  const connector = pickConnector(connectors, resolved.connector);
  const target = `${server}/api/c/${connector.id}${resolved.path}`;

  const outDir = outArg ? path.resolve(outArg) : defaultOutDir(name);
  mkdirSync(outDir, { recursive: true });
  const summaryPath = path.join(outDir, "summary.jsonl");
  console.log(`Replaying via ${target}`);
  console.log(`${runs} run(s) into ${outDir}`);

  const rows: any[] = [];
  const counts: Record<ReplayOutcome, number> = { acted: 0, empty: 0, length: 0, error: 0 };
  for (let i = 1; i <= runs; i++) {
    const row: Record<string, unknown> = { run: i, at: new Date().toISOString() };
    try {
      const result = await replayOnce(target, resolved);
      const summary = summarizeReply(result.status, resolved.path, result.chunks);
      writeFileSync(path.join(outDir, `${i}.res.raw`), result.raw);
      Object.assign(row, { requestId: result.requestId, seconds: result.seconds }, summary);
      counts[summary.outcome] += 1;
    } catch (e: any) {
      Object.assign(row, { status: null, outcome: "error", error: e?.message ?? String(e), seconds: null });
      counts.error += 1;
    }
    rows.push(row);
    writeFileSync(summaryPath, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    console.log(JSON.stringify(row));
  }

  writeFileSync(
    path.join(outDir, "summary.json"),
    JSON.stringify(
      {
        server,
        target,
        source: resolved.from,
        recording: resolved.from === "recording" ? { chat: resolved.chat, id: resolved.requestId } : undefined,
        connector: resolved.connector,
        path: resolved.path,
        model: rows.find((r) => r.model)?.model ?? null,
        runs,
        counts,
        rows,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`done: ${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(", ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}