// Wire recordings: what went over the wire for one request to a model server,
// kept on disk so a developer (or the assistant, reading the files) can look
// at the exact bytes when debugging. Dev-only; nothing here reaches a model's
// prompt or tool list.
//
// One folder per request:
//
//   <data folder>/wire/<chat id or "no-chat">/<request id>/
//     meta.json      what the request was and how it ended (see RecordingMeta)
//     request.bin    the request body, byte for byte as it was sent
//     response.bin   the response body, byte for byte as it arrived
//     chunks.jsonl   one line per response chunk: { t, offset, bytes }, where t
//                    is ms since the request started and offset/bytes say which
//                    part of response.bin the chunk was
//
// Headers: only names on WIRE_HEADER_ALLOW_LIST are kept. Everything else is
// dropped, never masked, and the recording keeps only HOW MANY were dropped
// (no names). So an API key, a cookie or a header nobody thought of never
// reaches the disk: there is no deny-list to forget something on. The list is
// a fixed constant; adding a name means changing this file and its test.
//
// Every write goes through backend/io/fs.ts in batched mode (one audit line per
// file per minute, never the content). A failure to record is logged once and
// stops that recording; it never breaks the request being recorded.

import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { tapForPath } from "../../shared/connections/tap.ts";
import { WIRE_RETENTION_MS } from "../../shared/lib/wireRetention.ts";
import { appendBatched, remove, removeEmptyDir, writeAtomicBatched } from "../io/fs.ts";
import { dataDir } from "./dataDir.ts";
import { errorFields, log } from "./log.ts";

// The only header names a recording keeps (lower case). Values are kept as
// they were; every other header is dropped and counted.
export const WIRE_HEADER_ALLOW_LIST = {
  request: ["content-type", "anthropic-version", "anthropic-beta"],
  // request-id is Anthropic's, x-request-id the one OpenAI-style servers send.
  response: ["content-type", "request-id", "x-request-id"],
} as const;

export const NO_CHAT = "no-chat";
const FORMAT_VERSION = 1;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

// Read at call time, so a test's temp home is respected.
export const wireDir = () => path.join(dataDir(), "wire");

// Ids become folder names, so only safe shapes are let through.
const CHAT_SHAPE = /^[A-Za-z0-9:-]{1,80}$/;
const REQUEST_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

export const chatFolder = (chat: string | undefined) => (chat && CHAT_SHAPE.test(chat) && chat !== NO_CHAT ? chat : NO_CHAT);

export function recordingDir(chat: string | undefined, id: string): string {
  if (!REQUEST_SHAPE.test(id)) throw new Error(`Not a request id a recording can use: ${JSON.stringify(id)}`);
  return path.join(wireDir(), chatFolder(chat), id);
}

// Headers as fetch gives them (Headers) or as node gives them (an object whose
// values may be lists or missing).
export type AnyHeaders = Headers | Record<string, string | readonly string[] | number | undefined>;

export interface KeptHeaders {
  headers: Record<string, string>;
  // How many header names were dropped. Never which.
  droppedHeaders: number;
}

// Keeps only the allowed names; counts each other name once.
export function keepHeaders(raw: AnyHeaders | undefined, allow: readonly string[]): KeptHeaders {
  const headers: Record<string, string> = {};
  let droppedHeaders = 0;
  const entries: [string, unknown][] = !raw ? [] : raw instanceof Headers ? [...raw.entries()] : Object.entries(raw);
  const seen = new Set<string>();
  for (const [name, value] of entries) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    if (!allow.includes(lower)) {
      droppedHeaders += 1;
      continue;
    }
    headers[lower] = Array.isArray(value) ? value.join(", ") : String(value);
  }
  return { headers, droppedHeaders };
}

export interface RecordingMeta {
  version: number;
  id: string;
  // The chat that made the request, or null.
  chat: string | null;
  connector: string;
  method: string;
  // Without its query.
  path: string;
  model: string | null;
  // ISO time.
  startedAt: string;
  // Marked by the user to survive the automatic cleanup.
  keep: boolean;
  request: KeptHeaders & { bytes: number };
  // null until the model server answers (and for good if it never did).
  response: (KeptHeaders & { status: number; bytes: number; chunks: number }) | null;
  endedAt?: string;
  // How the request ended, in the words of upstreamLog.ts ("done", "upstream-error", ...).
  outcome?: string;
  // The token counts the wire's own tap (shared/connections/tap.ts) read from
  // the reply's usage events, as in the `upstream.end` log line; absent when
  // the tap read none (a path no wire reads, or a reply without usage).
  tokens?: WireTokens;
  // Why the reply stopped, when the stream said (the same tap).
  stopReason?: string;
}

export interface WireTokens {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

async function keptOnDisk(metaFile: string): Promise<boolean> {
  try {
    return JSON.parse(await readFile(metaFile, "utf8"))?.keep === true;
  } catch {
    return false;
  }
}

export interface RecordingStart {
  // The proxy's request id (upstreamLog.ts), also the folder's name.
  id: string;
  chat?: string;
  connector: string;
  method: string;
  path: string;
  model?: string;
  requestHeaders?: AnyHeaders;
  requestBody?: Uint8Array;
}

export interface WireRecorder {
  readonly dir: string;
  // The model server answered with this status and these headers.
  response(status: number, headers: AnyHeaders | undefined): void;
  // A piece of the response body, as it arrived.
  chunk(bytes: Uint8Array): void;
  // The request is over. Resolves when everything is on disk.
  end(outcome?: string): Promise<void>;
}

// Recordings still being written by this process, by folder.
interface LiveRecording {
  // Writes the mark through the recorder's queue; false if the recorder broke.
  setKeep(keep: boolean): Promise<boolean>;
  // Stops all further writes and waits for the one in flight.
  discard(): Promise<void>;
}
const live = new Map<string, LiveRecording>();

export function startRecording(start: RecordingStart, now: () => number = Date.now): WireRecorder {
  const dir = recordingDir(start.chat, start.id);
  const startedAt = now();
  const body = start.requestBody ?? new Uint8Array(0);
  const meta: RecordingMeta = {
    version: FORMAT_VERSION,
    id: start.id,
    chat: start.chat && CHAT_SHAPE.test(start.chat) ? start.chat : null,
    connector: start.connector,
    method: start.method,
    path: start.path.split("?")[0],
    model: start.model ?? null,
    startedAt: new Date(startedAt).toISOString(),
    keep: false,
    request: { ...keepHeaders(start.requestHeaders, WIRE_HEADER_ALLOW_LIST.request), bytes: body.byteLength },
    response: null,
  };

  // Writes run one after another, so appends land in arrival order.
  let queue: Promise<void> = Promise.resolve();
  let broken = false;
  let ended = false;
  const opts = { mode: FILE_MODE, dirMode: DIR_MODE };
  const file = (name: string) => path.join(dir, name);
  const then = (step: () => Promise<void>) => {
    queue = queue.then(async () => {
      if (broken) return;
      try {
        await step();
      } catch (e) {
        broken = true;
        log("wire.record-failed", { id: start.id, ...errorFields(e) });
      }
    });
  };
  const writeMeta = () => writeAtomicBatched(file("meta.json"), `${JSON.stringify(meta, null, 2)}\n`, opts, { why: "wire.meta" });
  // The recorder never decides keep itself: the mark on disk is the truth, so
  // a mark set or cleared while the request runs (setKeep below, or another
  // server process sharing the folder) is not written over.
  const saveMeta = () =>
    then(async () => {
      meta.keep = await keptOnDisk(file("meta.json"));
      await writeMeta();
    });

  saveMeta();
  then(() => writeAtomicBatched(file("request.bin"), body, opts, { why: "wire.request" }));

  // While it runs, setKeep and deleteRecording go through this recorder's own
  // queue, so they never interleave with its writes.
  live.set(dir, {
    async setKeep(keep) {
      then(async () => {
        meta.keep = keep;
        await writeMeta();
      });
      await queue;
      return !broken;
    },
    async discard() {
      broken = true;
      ended = true;
      await queue;
    },
  });

  // The wire's own reader for this path, fed the same chunks, for the token
  // counts. Vendor parsing stays in tap.ts; nothing here reads a vendor field.
  let tap = meta.method === "POST" ? tapForPath(meta.path) : undefined;

  let offset = 0;
  return {
    dir,
    response(status, headers) {
      if (ended) return;
      meta.response = { status, ...keepHeaders(headers, WIRE_HEADER_ALLOW_LIST.response), bytes: 0, chunks: 0 };
      saveMeta();
      // Made now, so a reply with no body still has an (empty) file.
      then(() => appendBatched(file("response.bin"), new Uint8Array(0), opts, { why: "wire.response" }));
    },
    chunk(bytes) {
      if (ended || !meta.response) return;
      // Copied: the caller's buffer may be reused before the write runs.
      const copy = new Uint8Array(bytes);
      const line = `${JSON.stringify({ t: now() - startedAt, offset, bytes: copy.byteLength })}\n`;
      offset += copy.byteLength;
      meta.response.bytes = offset;
      meta.response.chunks += 1;
      try {
        tap?.feed(Buffer.from(copy));
      } catch {
        tap = undefined;
      }
      then(() => appendBatched(file("response.bin"), copy, opts, { why: "wire.response" }));
      then(() => appendBatched(file("chunks.jsonl"), line, opts, { why: "wire.chunks" }));
    },
    end(outcome) {
      if (!ended) {
        ended = true;
        const endedAt = new Date(now()).toISOString();
        let facts: ReturnType<NonNullable<typeof tap>["result"]>;
        try {
          facts = tap?.result();
        } catch {
          facts = undefined;
        }
        // The end marker is applied when its turn comes in the queue, not now:
        // a snapshot queued earlier (by response()) runs ahead of the chunk
        // appends, and must not say "ended" while they are still to be written.
        // So meta.json's endedAt is the last thing written.
        then(async () => {
          meta.endedAt = endedAt;
          if (outcome) meta.outcome = outcome;
          if (facts && (facts.input !== undefined || facts.output !== undefined)) {
            meta.tokens = { input: facts.input ?? 0, cacheRead: facts.cacheRead ?? 0, cacheWrite: facts.cacheWrite ?? 0, output: facts.output ?? 0 };
          }
          if (facts?.stopReason) meta.stopReason = facts.stopReason;
          meta.keep = await keptOnDisk(file("meta.json"));
          await writeMeta();
        });
        queue = queue.then(() => {
          live.delete(dir);
        });
      }
      return queue;
    },
  };
}

// --- For the model proxy (backend/models/connectors.ts) ---
//
// The proxy records a request only when the "Record model traffic" switch
// (preferences.recordWire) is on, read for each request. The chat is the one
// the server put on the request's cause (plugin.ts: the x-llama-session id is
// taken only when well shaped and a chat with that id has a saved file); the
// page can't file a recording anywhere else. Nothing here may break the
// request: a recorder that can't start or write is dropped, the reply goes on.

// A recorder for this request, or undefined when it can't be started (logged once).
export function recordRequest(start: RecordingStart): WireRecorder | undefined {
  try {
    return startRecording(start);
  } catch (e) {
    log("wire.record-failed", { id: start.id, ...errorFields(e) });
    return undefined;
  }
}

// A pass-through for the proxy's pipeline: every chunk goes on unchanged and
// a copy goes to the recorder. A recorder that throws is dropped, never the chunk.
export function chunkTap(rec: WireRecorder): Transform {
  let alive = true;
  return new Transform({
    transform(chunk, _enc, cb) {
      if (alive) {
        try {
          rec.chunk(chunk);
        } catch (e) {
          alive = false;
          log("wire.record-failed", { id: path.basename(rec.dir), ...errorFields(e) });
        }
      }
      cb(null, chunk);
    },
  });
}

// The model a request asked for, for a request on a wire's path (both the
// Messages and the Chat Completions wire name it in the body's top-level
// "model"); undefined for any other path or a body that isn't JSON.
export function requestModel(fullPath: string, body: Uint8Array): string | undefined {
  if (!tapForPath(fullPath.split("?")[0])) return undefined;
  try {
    const model = JSON.parse(Buffer.from(body).toString("utf8"))?.model;
    return typeof model === "string" && model ? model : undefined;
  } catch {
    return undefined;
  }
}

// --- Keep, delete and the automatic cleanup ---
//
// A recording is deleted once it started more than WIRE_RETENTION_MS ago,
// unless it is marked keep (meta.json "keep": true). The cleanup runs when the
// server starts and then every CLEANUP_EVERY_MS. A kept recording stays until
// it is unmarked; the next pass after that deletes it if it is old. These are
// server functions for the viewer's routes; nothing here is a model tool.
//
// The retention window itself lives in shared/lib/wireRetention.ts, so the
// viewer can show when an unkept recording will be removed from the same rule.

export const CLEANUP_EVERY_MS = 60 * 60 * 1000;

// The chat folder a keep or delete call names: a well-shaped chat id or
// "no-chat". Anything else is refused rather than mapped to no-chat, so a bad
// id can never delete or mark no-chat's recordings by accident.
function namedChatDir(chat: string): string {
  if (chat !== NO_CHAT && !CHAT_SHAPE.test(chat)) throw new Error(`Not a chat a recording can be under: ${JSON.stringify(chat)}`);
  return path.join(wireDir(), chat);
}

function namedRecordingDir(chat: string, id: string): string {
  if (!REQUEST_SHAPE.test(id)) throw new Error(`Not a request id a recording can use: ${JSON.stringify(id)}`);
  return path.join(namedChatDir(chat), id);
}

async function folders(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

async function readMeta(dir: string): Promise<RecordingMeta | undefined> {
  try {
    const meta = JSON.parse(await readFile(path.join(dir, "meta.json"), "utf8"));
    return meta && typeof meta === "object" ? meta : undefined;
  } catch {
    return undefined;
  }
}

// --- Reading, for the viewer's routes (backend/api/wireRoutes.ts) ---

// Whether a name can be a chat folder a route names ("no-chat" included), and
// whether an id can be a recording's folder. The routes refuse anything else
// before it gets near a path.
export const isChatName = (chat: string) => chat === NO_CHAT || CHAT_SHAPE.test(chat);
export const isRequestId = (id: string) => REQUEST_SHAPE.test(id);

// Headers as served: the allow-list is applied again on the way out, so a
// meta.json edited by hand or written by another build can't serve a header
// off the list. What it drops now is added to the count.
export function servedHeaders(kept: unknown, allow: readonly string[]): KeptHeaders {
  const k = (kept && typeof kept === "object" ? kept : {}) as Partial<KeptHeaders>;
  const raw = k.headers && typeof k.headers === "object" ? (k.headers as Record<string, string>) : undefined;
  const again = keepHeaders(raw, allow);
  const before = typeof k.droppedHeaders === "number" && Number.isFinite(k.droppedHeaders) ? k.droppedHeaders : 0;
  return { headers: again.headers, droppedHeaders: before + again.droppedHeaders };
}

export interface ListedRecording {
  // The folder it is under: a chat id or "no-chat".
  chat: string;
  meta: RecordingMeta;
}

// Every recording with a readable meta.json, newest first. One that has none
// (cut off before its first write) is left out; the cleanup still finds it.
export async function listRecordings(): Promise<ListedRecording[]> {
  const out: ListedRecording[] = [];
  for (const chat of await folders(wireDir())) {
    if (!isChatName(chat)) continue;
    const chatDir = path.join(wireDir(), chat);
    for (const id of await folders(chatDir)) {
      if (!isRequestId(id)) continue;
      const meta = await readMeta(path.join(chatDir, id));
      if (meta) out.push({ chat, meta });
    }
  }
  const at = (r: ListedRecording) => Date.parse(String(r.meta.startedAt)) || 0;
  return out.sort((a, b) => at(b) - at(a) || String(b.meta.id).localeCompare(String(a.meta.id)));
}

// One line of chunks.jsonl: ms since the start, and which bytes of response.bin.
export interface ChunkTime {
  t: number;
  offset: number;
  bytes: number;
}

export interface ReadRecording {
  meta: RecordingMeta;
  request: Buffer;
  // null when the model server never answered.
  response: Buffer | null;
  chunks: ChunkTime[];
}

const readOr = <T>(p: Promise<T>, fallback: T) => p.catch(() => fallback);

// One recording's files, or undefined when there is no such recording (no
// readable meta.json). Throws on a chat or id of the wrong shape.
export async function readRecording(chat: string, id: string): Promise<ReadRecording | undefined> {
  const dir = namedRecordingDir(chat, id);
  const meta = await readMeta(dir);
  if (!meta) return undefined;
  const request = await readOr(readFile(path.join(dir, "request.bin")), Buffer.alloc(0));
  const response = await readOr<Buffer | null>(readFile(path.join(dir, "response.bin")), meta.response ? Buffer.alloc(0) : null);
  const lines = await readOr(readFile(path.join(dir, "chunks.jsonl"), "utf8"), "");
  const chunks: ChunkTime[] = [];
  for (const line of lines.split("\n")) {
    if (!line.trim()) continue;
    try {
      const c = JSON.parse(line);
      if ([c?.t, c?.offset, c?.bytes].every((n) => typeof n === "number" && Number.isFinite(n))) chunks.push({ t: c.t, offset: c.offset, bytes: c.bytes });
    } catch {
      // A line cut off mid-write: skipped.
    }
  }
  return { meta, request, response, chunks };
}

// Marks one recording to survive the cleanup (keep true) or lets it go (false).
// False when there is no such recording.
export async function setKeep(chat: string, id: string, keep: boolean): Promise<boolean> {
  const dir = namedRecordingDir(chat, id);
  const running = live.get(dir);
  if (running && (await running.setKeep(keep))) return true;
  const meta = await readMeta(dir);
  if (!meta) return false;
  meta.keep = keep;
  await writeAtomicBatched(path.join(dir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, { mode: FILE_MODE, dirMode: DIR_MODE }, { why: "wire.keep" });
  return true;
}

// The same for every recording of one chat (or "no-chat"). Returns how many were marked.
export async function setChatKeep(chat: string, keep: boolean): Promise<number> {
  const dir = namedChatDir(chat);
  let marked = 0;
  for (const id of await folders(dir)) {
    if (REQUEST_SHAPE.test(id) && (await setKeep(chat, id, keep))) marked += 1;
  }
  return marked;
}

async function removeRecordingDir(dir: string, why: string): Promise<void> {
  const running = live.get(dir);
  if (running) {
    await running.discard();
    live.delete(dir);
  }
  await remove(dir, { recursive: true, force: true }, { why });
}

// A chat's folder goes once its last recording has.
async function removeIfEmpty(chatDir: string): Promise<void> {
  if ((await readdir(chatDir).catch(() => ["?"])).length) return;
  await removeEmptyDir(chatDir, { why: "wire.prune-chat" }).catch(() => undefined);
}

// Deletes one recording, kept or not (the user asked). False when there was none.
export async function deleteRecording(chat: string, id: string): Promise<boolean> {
  const dir = namedRecordingDir(chat, id);
  const existed = live.has(dir) || (await stat(dir).then(() => true, () => false));
  if (!existed) return false;
  await removeRecordingDir(dir, "wire.delete");
  await removeIfEmpty(namedChatDir(chat));
  return true;
}

// Deletes every recording of one chat (or "no-chat"), kept ones too. Returns how many.
export async function deleteChatRecordings(chat: string): Promise<number> {
  const chatDir = namedChatDir(chat);
  let removed = 0;
  for (const id of await folders(chatDir)) {
    if (!REQUEST_SHAPE.test(id)) continue;
    await removeRecordingDir(path.join(chatDir, id), "wire.delete");
    removed += 1;
  }
  await removeIfEmpty(chatDir);
  return removed;
}

// When a recording started: meta's startedAt, or the folder's own time when
// meta.json is missing or unreadable (a recording cut off before it was written).
async function startedAt(dir: string, meta: RecordingMeta | undefined): Promise<number | undefined> {
  const t = meta ? Date.parse(meta.startedAt) : NaN;
  if (Number.isFinite(t)) return t;
  return stat(dir).then((s) => s.mtimeMs, () => undefined);
}

export interface PruneResult {
  removed: number;
  kept: number;
}

let pruning: Promise<PruneResult> | undefined;

// Deletes every recording that started more than WIRE_RETENTION_MS before
// `now` and isn't marked keep; recordings still being written are left alone.
// Never throws: a recording it can't read or delete is left for the next pass.
export function pruneRecordings(now: number = Date.now()): Promise<PruneResult> {
  // One pass at a time; a second call shares the running one.
  pruning ??= prunePass(now).finally(() => {
    pruning = undefined;
  });
  return pruning;
}

async function prunePass(now: number): Promise<PruneResult> {
  const result: PruneResult = { removed: 0, kept: 0 };
  try {
    for (const chat of await folders(wireDir())) {
      const chatDir = path.join(wireDir(), chat);
      let removedHere = 0;
      for (const id of await folders(chatDir)) {
        const dir = path.join(chatDir, id);
        if (live.has(dir)) continue;
        const meta = await readMeta(dir);
        const t = await startedAt(dir, meta);
        if (t === undefined || now - t <= WIRE_RETENTION_MS) continue;
        if (meta?.keep === true) {
          result.kept += 1;
          continue;
        }
        try {
          await remove(dir, { recursive: true, force: true }, { why: "wire.prune" });
          result.removed += 1;
          removedHere += 1;
        } catch {
          // Left for the next pass.
        }
      }
      if (removedHere) await removeIfEmpty(chatDir);
    }
  } catch (e) {
    log("wire.prune-failed", errorFields(e));
  }
  if (result.removed) log("wire.pruned", { removed: result.removed, kept: result.kept, keepDays: WIRE_RETENTION_MS / 86_400_000 });
  return result;
}

let cleanupTimer: ReturnType<typeof setInterval> | undefined;

// Prunes now and then every CLEANUP_EVERY_MS. Calling it again (a dev server
// restarting in the same process) replaces the timer rather than adding one.
// Returns the first pass, for tests; the server doesn't wait for it.
export function startRecordingCleanup(now: () => number = Date.now): Promise<PruneResult> {
  if (cleanupTimer) clearInterval(cleanupTimer);
  cleanupTimer = setInterval(() => void pruneRecordings(now()), CLEANUP_EVERY_MS);
  cleanupTimer.unref?.();
  return pruneRecordings(now());
}

export function stopRecordingCleanup(): void {
  if (cleanupTimer) clearInterval(cleanupTimer);
  cleanupTimer = undefined;
}
