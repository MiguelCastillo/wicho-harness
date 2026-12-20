// The page's one client for the dev server, and the types its data shares:
// settings, connectors and their models, sessions, attachments, tools, phone
// pairing, usage, and sending a chat. A chat goes to the model's API, proxied
// per connector at /api/c/<id>/v1: each connector speaks Anthropic's Messages
// (/v1/messages) or OpenAI's Chat Completions (/v1/chat/completions); llama.cpp
// serves both. The dev server adds each connector's key, so none of this code
// ever sees one.
//
// What does NOT go here: anything only one vendor does (Claude's headers,
// signatures, stream fields, how to read one of its blocks, what an error from
// it means). That belongs in the vendor's connector in shared/connections/, and
// this file asks the connector and uses the answer. This file is shared by
// every vendor, so it must never check a vendor's field itself, and never work
// because another vendor leaves a field out. It may carry a vendor's data it
// doesn't read (Claude's saved thinking blocks ride on a message untouched).
// See "Vendors and wires" in AGENTS.md.

import Anthropic from "@anthropic-ai/sdk";
export { closeOpenToolCalls } from "./harness/index.ts";
// Wording that failureLine (shared/harness/helpers.ts) recognises.
export { EMPTY_REPLY, STREAM_ERROR } from "./connections/wires/messages.ts";
export { readUsage } from "./connections/wires/completions.ts";
import { closeOpenToolCalls, countBuckets, scaleBuckets, toolResultSizes, clearOldToolResults, clearedBy, cutItemsFor, keptItemTokens, oldResults, replyWindow, requestCount, rereads, resultCount, thinkingReadBacks, withStepReports, withoutOldThinking } from "./harness/index.ts";
import type { RuleEffect } from "./lib/permissions.ts";
import { type Connection, type Experiments, type ThinkingBack, capabilitiesFromList, connection } from "./connections/index.ts";
import { installedDetails } from "./models/modelCapabilities.ts";
import type { ToolCall, ChatMessage, StreamDelta, ChatRequest, ChatReply, Kind, Api, Buckets, ToolResultSize, Cleared, Model, Connector, ModelDetails, ModelOptions, Purpose, Capabilities, ToolOutcome, ToolCallContext, ToolContext, ProjectInstructionsFixed, Attachment, AttachmentTarget, Session, FolderProblem, SessionSummary, Todo, BackgroundJob, JobRegistryEntry, WorktreeStatus, Effort } from "./types/index.ts";
import type { Trajectory } from "./sessions/trajectory.ts";
export { EFFORTS, isEffort, type Experiments } from "./connections/index.ts";

export interface SearchResult {
  id: string;
  author: string;
  license: string | null;
  tags: string[];
  likes?: number;
  downloads?: number;
  // ISO date Hugging Face gives for when the model was first published.
  createdAt?: string;
  // Compact facts the server worked out from the repo's files and GGUF header.
  // A missing field means "not found", not "the model lacks it".
  details?: ModelDetails;
  // GGUF-specific fields
  model?: string;
  fileFormat?: string;
  quantizationLevel?: string;
  parameters?: string;
  // For download
  filename?: string;
  url?: string;
}

export interface SseEvent {
  event: string;
  data: string;
}

// The context the server runs a model with: meta.n_ctx once it's loaded,
// else the --ctx-size it will start with. Not context_length: that's what the
// model was trained for, and a model with no --ctx-size starts with 4096, not
// that (a 262,144 shown for Qwen3.6 ran with 4096 and refused a 16k prompt).
// Undefined when the server doesn't say, so nothing guesses from it.
function contextSize(m: any): number | undefined {
  const args: string[] = m.status?.args ?? [];
  const i = args.indexOf("--ctx-size");
  const fromArgs = i >= 0 ? Number(args[i + 1]) : NaN;
  // max_input_tokens is Anthropic's.
  return m.meta?.n_ctx ?? m.max_input_tokens ?? (fromArgs > 0 ? fromArgs : undefined);
}

// The most of a response that is kept as a message's `replyTo`: the chat only
// shows a few lines of it, and a very long response would bloat the session.
export const MAX_REPLY_QUOTE = 2000;

// A reply's blocks as this request sends them: exactly as saved, plus the text
// the user saw when that text was a note and not a text block of the reply.
// The mark in front of it is the connection's (shownTextMark); nothing is added
// for a connection that has none. "Was a note" is the saved `fromNote`, decided
// when the stream was read, so no text is ever read here to work it out.
function sentBlocks(m: ChatMessage, conn: Connection | undefined): Anthropic.ContentBlockParam[] {
  const shown = m.fromNote && m.content ? conn?.shownTextMark : undefined;
  if (!shown) return [...m.blocks!];
  return [{ type: "text", text: `${shown}\n\n${m.content}` }, ...m.blocks!];
}

// Converts the chat to the Messages API's shape. The system prompt goes in
// `system`. An assistant turn is its thinking, text and tool calls, in the
// order the model wrote them; its tool results go in the user turn after it.
// The API wants turns to alternate, so a user message after tool results
// joins their turn. What earlier thinking goes back is the connection's answer
// (`back`, see ThinkingBack), which this only formats: "signed" sends a reply
// that kept its blocks as they were; "plain" puts a reply's saved reasoning in
// front of its text as a thinking block; "none" sends no thinking. Which
// replies still have their reasoning is the cut's choice, made before this
// (withoutOldThinking in streamChat). Left out, it is "signed", which is what
// was always sent.
// `images` maps image ids to base64 data (read per request, never saved).
// `kind` is the connection the request goes to, for the one thing a reply's
// own connection adds to its turn: the mark in front of shown text that was a
// note (see sentBlocks). Left out, nothing is added. `thinkingBack` is how many
// earlier assistant turns went with their thinking (signed blocks that hold a
// thinking or redacted thinking block, or plain thinking), counted here where
// they are built.
export function toMessages(
  history: ChatMessage[],
  images?: Record<string, string>,
  kind?: Kind,
  back: ThinkingBack = { form: "signed" },
): { system?: string; messages: Anthropic.MessageParam[]; thinkingBack: number } {
  let system: string | undefined;
  let thinkingBack = 0;
  const messages: Anthropic.MessageParam[] = [];
  const add = (role: "user" | "assistant", blocks: Anthropic.ContentBlockParam[]) => {
    if (!blocks.length) return;
    const last = messages[messages.length - 1];
    if (last?.role === role) (last.content as Anthropic.ContentBlockParam[]).push(...blocks);
    else messages.push({ role, content: blocks });
  };
  for (const m of history) {
    if (m.role === "system") {
      system = system === undefined ? m.content : `${system}\n\n${m.content}`;
    } else if (m.role === "user") {
      const text = [m.content, m.update, m.note].filter(Boolean).join("\n\n");
      const blocks: Anthropic.ContentBlockParam[] = [];
      if (m.images?.length && images) {
        for (const img of m.images) {
          const data = images[img.id];
          if (data) {
            blocks.push({
              type: "image",
              source: { type: "base64" as const, media_type: img.mediaType as "image/gif" | "image/jpeg" | "image/png" | "image/webp", data },
            });
          } else {
            blocks.push({
              type: "text",
              text: `[Image "${img.id}" missing — the file was deleted or not uploaded]`,
            });
          }
        }
      }
      if (text) {
        if (blocks.length) blocks.push({ type: "text", text });
        else blocks.push({ type: "text", text });
      }
      add("user", blocks);
    } else if (m.role === "tool") {
      // A tool result may carry images (e.g. a saved screenshot); the Messages
      // API accepts image blocks inside a tool_result's content array.
      if (m.images?.length && images) {
        const blocks: Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam> = [];
        for (const img of m.images) {
          const data = images[img.id];
          if (data) {
            blocks.push({
              type: "image",
              source: { type: "base64" as const, media_type: img.mediaType as "image/gif" | "image/jpeg" | "image/png" | "image/webp", data },
            });
          } else {
            blocks.push({
              type: "text",
              text: `[Image "${img.id}" missing — the file was deleted or not read]`,
            });
          }
        }
        if (m.content) blocks.push({ type: "text", text: m.content });
        add("user", [{ type: "tool_result", tool_use_id: m.toolCallId ?? "", content: blocks }]);
      } else {
        add("user", [{ type: "tool_result", tool_use_id: m.toolCallId ?? "", content: m.content }]);
      }
    } else if (back.form === "signed" && m.blocks?.length) {
      const blocks = sentBlocks(m, kind === undefined ? undefined : connection(kind));
      if (blocks.some((b) => b.type === "thinking" || b.type === "redacted_thinking")) thinkingBack++;
      add("assistant", blocks);
    } else {
      const blocks: Anthropic.ContentBlockParam[] = [];
      // The Messages API types a thinking block with a signature; plain
      // thinking has none, so it is empty (llama.cpp reads only the words).
      if (back.form === "plain" && m.reasoning) {
        blocks.push({ type: "thinking", thinking: m.reasoning, signature: "" });
        thinkingBack++;
      }
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const c of m.toolCalls ?? []) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: parseInput(c.arguments) });
      add("assistant", blocks);
    }
  }
  return { system, messages, thinkingBack };
}

// A tool call's arguments as the object tool_use wants. Text that isn't a
// JSON object (a model's broken call) goes as-is under `input`, so the call
// and its error result still pair up.
function parseInput(args: string): Record<string, unknown> {
  try {
    const v = JSON.parse(args || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : { input: args };
  } catch {
    return { input: args };
  }
}

export interface ConnectorList {
  connectors: Connector[];
}

export interface ConnectorInput {
  name: string;
  url: string;
  // Blank keeps the saved key when editing.
  apiKey?: string;
  clearKey?: boolean;
  // Set when it's added; it doesn't change.
  kind?: Kind;
  api?: Api;
  // Omitted keeps it; "" clears it.
  defaultModel?: string;
}

// `serverKind` is what the tested server's own GET /health says about which
// local engine it is: "basalt" when it identifies itself there, "llama" when
// it answers health without that field (a plain llama.cpp server). Absent
// when the health endpoint said nothing, and never for Anthropic's API. The
// add/edit form turns a disagreement with the chosen kind into an offer to
// switch (kindSwitchOffer in shared/connections); the app never switches by
// itself.
export type TestResult = { ok: true; models: number; serverKind?: Kind } | { ok: false; error: string };

// An answer that wasn't ok. `message` is the server's plain sentence; `status`
// and `data` (the rest of its JSON, e.g. a 409's `reason` and `revision`) are
// for the caller that has to tell one refusal from another.
export class ApiError extends Error {
  // Fields are written out, not constructor parameter properties, so Node can
  // run this file as it is (backend/api/main.ts).
  status: number;
  data: Record<string, any>;
  constructor(message: string, status: number, data: Record<string, any> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

// Where the app's own /api is. In the browser it is the page's own origin, and a
// request just names its path. The server runs plans with this same code, in
// Node, where a path alone means nothing: the plugin calls setApiOrigin with its
// own address (http://127.0.0.1:<port>) once it is listening. Every request then
// goes through the server's own /api, whose proxy adds the connector's API key,
// so code running on the server never holds one.
let apiOrigin: string | null = null;

export function setApiOrigin(origin: string | null) {
  apiOrigin = origin ? origin.replace(/\/+$/, "") : null;
}

export const originOf = () => apiOrigin ?? location.origin;

// Which chat a request is made for, named in a header so the server's audit
// log can say whose work it was. It is only a label for the log. The server
// sets it (setSessionLabel) to read the chat of the run that is making the
// call. The page names the chat it has open (setOpenSession) when no run is.
export const SESSION_HEADER = "x-llama-session";
let sessionLabel: () => string | undefined = () => undefined;
export function setSessionLabel(fn: () => string | undefined) {
  sessionLabel = fn;
}
let openSession: string | undefined;
export function setOpenSession(id: string | undefined) {
  openSession = id || undefined;
}
export function sessionHeaders(): Record<string, string> {
  const id = sessionLabel() ?? openSession;
  return id ? { [SESSION_HEADER]: id } : {};
}

// The sentence to show for a failed answer's JSON body. Our own server puts a
// plain string in `error`; a server we pass through (e.g. the llama server) may
// put an object with a string `message`. Anything else gives the fallback.
export function errorText(data: unknown, fallback: string): string {
  const error = (data as { error?: unknown } | null | undefined)?.error;
  if (typeof error === "string" && error) return error;
  const message = (error as { message?: unknown } | null | undefined)?.message;
  if (typeof message === "string" && message) return message;
  return fallback;
}

// A request that got no answer at all (the server is down, the network is off,
// the phone was asleep). The browser's own wording for this differs and says
// nothing useful ("Load failed" in Safari, "Failed to fetch" in Chrome), so the
// caller gets one plain sentence instead. An aborted request is not this.
export class ServerUnreachableError extends Error {
  constructor() {
    super("Can't reach the wicho server.");
    this.name = "ServerUnreachableError";
  }
}

async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiOrigin ? apiOrigin + path : path, {
      method,
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...sessionHeaders() },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (e) {
    // fetch rejects with a TypeError when it got no answer; an abort is a
    // DOMException (AbortError) and passes through unchanged.
    if (e instanceof TypeError) throw new ServerUnreachableError();
    throw e;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(errorText(data, `${method} ${path}: ${res.status} ${res.statusText}`), res.status, data);
  return data;
}

export const getConnectors = () => call<ConnectorList>("GET", "/api/connectors");
export const createConnector = (input: ConnectorInput) => call<Connector>("POST", "/api/connectors", input);
export const updateConnector = (id: string, input: ConnectorInput) => call<Connector>("PUT", `/api/connectors/${id}`, input);
// Sets (or, with "", clears) a connector's default model. The update route
// wants the name and address, so it's sent the connector's own.
export const setDefaultModel = (c: Connector, defaultModel: string) =>
  updateConnector(c.id, { name: c.name, url: c.url, defaultModel });
export const deleteConnector = (id: string) => call<{ ok: true }>("DELETE", `/api/connectors/${id}`);
export const testConnector = (input: { id?: string; url?: string; apiKey?: string; clearKey?: boolean; kind?: Kind }) =>
  call<TestResult>("POST", "/api/connectors/test", input);

// The web_search provider: which one the tool tries first, and whether Brave's
// key is set. Like the connectors, the browser sees hasKey, never the key.
export interface SearchSettings {
  provider: "duckduckgo" | "brave";
  hasKey: boolean;
}
export const getSearchSettings = () => call<SearchSettings>("GET", "/api/search-settings");
export const saveSearchSettings = (input: { provider: "duckduckgo" | "brave"; apiKey?: string; clearKey?: boolean }) =>
  call<SearchSettings>("PUT", "/api/search-settings", input);
// Checks a typed key, or the saved one when none is typed.
export const testSearchKey = (apiKey?: string) => call<TestResult>("POST", "/api/search-settings/test", { apiKey });

// The app-wide default permissions effect (Settings → Tools): what happens to
// a command or file change no rule of the project's permissions file covers.
// "ask" ships. It applies only to a project whose file is there and parsed
// cleanly; a missing, unreadable or invalid file always asks whatever this is.
export const getPermissionsDefault = () => call<{ effect: RuleEffect }>("GET", "/api/permissions/default");
export const setPermissionsDefault = (effect: RuleEffect) =>
  call<{ effect: RuleEffect }>("PUT", "/api/permissions/default", { effect });

// What the server answers when asked for the exact size of the last request's
// pieces (see backend/models/contextCount.ts). The page draws it and decides nothing.
export type CountedContext =
  | { source: "counted"; system: number; tools: number; skills: number; conversation: number }
  | { source: "unavailable" };

export function countContext(sessionId: string): Promise<CountedContext> {
  return call<CountedContext>("POST", `/api/sessions/${encodeURIComponent(sessionId)}/context-count`);
}

export async function listModels(connectorId: string): Promise<Model[]> {
  // Anthropic's API pages by 20 unless asked; llama.cpp ignores the limit.
  const body = await call<{ data: any[] }>("GET", `/api/c/${connectorId}/v1/models?limit=1000`);
  return readModels(connectorId, body.data);
}

// The model entries of a list (the OpenAI-style one, or the admin one), as
// Models with what each says it can do. `kind` is the connection's, so the
// entries are read by that vendor's reader (a basalt entry's reasoning
// report is basalt's to read); left out, every registered module is tried.
async function readModels(connectorId: string, data: any[], kind?: Kind): Promise<Model[]> {
  listsRead.add(connectorId); // the list has been read; a later ask needn't read it again
  const models = data.map((m) => {
    // The list says what each model can do (all of it for Claude, the images
    // for llama.cpp); keep it, so a request doesn't have to ask again.
    const capabilities = capabilitiesFromList(m);
    // Claude's list is the whole answer; llama.cpp's is the start of one.
    if (capabilities) (m.capabilities ? known : listed).set(`${connectorId}\n${m.id}`, capabilities);
    return {
      id: m.id,
      name: m.display_name,
      status: m.status?.value ?? "unknown",
      inputs: m.architecture?.input_modalities ?? [],
      contextSize: contextSize(m),
      canRemove: m.can_remove,
      source: m.source,
      sidecars: m.sidecars,
      size: m.size_in_bytes,
      details: installedDetails({
        inputs: m.architecture?.input_modalities,
        sidecars: m.sidecars,
        size: m.size_in_bytes,
        meta: m.meta,
      }),
      ...(capabilities ? { capabilities } : {}),
    };
  });
  // A loaded model that the list left saying nothing about can say more
  // (does its template think), asked once and kept — of the connection's own
  // server, through its connector; the others can't answer without being
  // loaded. Asked without waiting for the list: this IS the list read, and
  // the server's first ask may be waiting on it (ensureListFacts), so waiting
  // here would wait on itself and never end.
  await Promise.all(
    models.map(async (m, i) => {
      if (m.status !== "loaded" || m.capabilities?.thinking !== undefined || data[i].capabilities) return;
      const caps = await askCapabilities(connectorId, m.id, kind);
      if (caps) m.capabilities = caps;
    }),
  );
  return models;
}

// What a model can do, by connector and model: the connection's own ask (the
// Models API for Claude, /props for llama.cpp, through the connector). A fact
// about the model, not a setting, so it is asked once and kept in memory; a
// failed ask isn't kept, and gives undefined (for llama.cpp, what the list said). A llama.cpp
// model that isn't loaded can't answer, so that is remembered for a few
// seconds only: asking again then doesn't hit the server on every request.
//
// The connector's model list is another source: some facts live only in its
// entries (a basalt model's reasoning report), never in the ask. The page
// reads the list when it draws the model list and the facts are kept here;
// the server has no page, so its first ask for a connector reads the list
// once first (ensureListFacts below).
const known = new Map<string, Capabilities>();
const listed = new Map<string, Capabilities>();
const asking = new Map<string, Promise<Capabilities | undefined>>();
const missed = new Map<string, number>();
const listsRead = new Set<string>();
const listReading = new Map<string, Promise<void>>();
const listMissed = new Map<string, number>();
const MISS_MS = 15000;

// Reads a connector's model list once per process, so the facts only the
// list carries are known when the ask merges them. A connector with no model
// list to read (no admin list) is left alone. A failed read is no reason to
// refuse anything: it just leaves the facts unknown, and is retried after
// MISS_MS, like a failed ask. Asks that come while the list is being read
// wait for that same read (listReading), so none merges without its facts.
function ensureListFacts(connectorId: string, kind: Kind | undefined, conn: Connection): Promise<void> {
  if (listsRead.has(connectorId)) return Promise.resolve();
  if (!conn.admin?.list) {
    listsRead.add(connectorId);
    return Promise.resolve();
  }
  const reading = listReading.get(connectorId);
  if (reading) return reading;
  if (Date.now() - (listMissed.get(connectorId) ?? -Infinity) < MISS_MS) return Promise.resolve();
  const read = listModelsAdmin(connectorId, kind)
    .then(() => {
      listsRead.add(connectorId);
    })
    .catch(() => {
      listsRead.delete(connectorId);
      listMissed.set(connectorId, Date.now());
    })
    .finally(() => listReading.delete(connectorId));
  listReading.set(connectorId, read);
  return read;
}

// The list is read first, outside the ask below: the list read itself asks
// about its loaded models (readModels), and those asks must find no ask of
// theirs already waiting on the list, or each waits for the other forever.
export async function getCapabilities(connectorId: string, model: string, kind?: Kind): Promise<Capabilities | undefined> {
  const key = `${connectorId}\n${model}`;
  const have = known.get(key);
  if (have) return have;
  await ensureListFacts(connectorId, kind, connection(kind));
  return askCapabilities(connectorId, model, kind);
}

// The ask itself, deduped per model, without reading the list first.
function askCapabilities(connectorId: string, model: string, kind?: Kind): Promise<Capabilities | undefined> {
  const key = `${connectorId}\n${model}`;
  const have = known.get(key);
  if (have) return Promise.resolve(have);
  const conn = connection(kind);
  const path = conn.capabilitiesPath(model);
  if (!path) return Promise.resolve(listed.get(key));
  if (Date.now() - (missed.get(key) ?? -Infinity) < MISS_MS) return Promise.resolve(listed.get(key));
  let pending = asking.get(key);
  if (!pending) {
    pending = (async () => {
      const answer = await call<unknown>("GET", `/api/c/${connectorId}${path}`);
      const caps = conn.fromAnswer(answer, listed.get(key));
      known.set(key, caps);
      return caps;
    })()
      .catch(() => {
        missed.set(key, Date.now());
        return listed.get(key);
      })
      .finally(() => asking.delete(key));
    asking.set(key, pending);
  }
  return pending;
}
// The requests that send earlier thinking back: a chat reply, a plan step and
// a side question. A set, so another purpose can be added by name.
const THINKING_PURPOSES: ReadonlySet<Purpose["kind"]> = new Set(["reply", "planStep", "aside"]);
// How earlier thinking goes back in a request to this model: the connection's
// answer (thinkingBack), with the model's capabilities where it needs them, the
// same question the wires ask. The cut counts thinking from it (streamChat
// here, the harness through Host.thinkingBack); never decided from the vendor.
// Thinking always goes back where the model takes it, but only in the
// requests that carry the conversation on (THINKING_PURPOSES); checks and
// background requests (naming, reports) send none, by their purpose.
export async function thinkingSentBack(connectorId: string, model: string, kind: Kind | undefined, purpose: Purpose): Promise<ThinkingBack> {
  if (!THINKING_PURPOSES.has(purpose.kind)) return { form: "none" };
  const conn = connection(kind);
  return conn.thinkingBack(conn.needsCapabilities ? await getCapabilities(connectorId, model, kind) : undefined);
}
// For tests: forget what was learned.
export function forgetCapabilities() {
  known.clear();
  listed.clear();
  asking.clear();
  missed.clear();
  listsRead.clear();
  listReading.clear();
  listMissed.clear();
}

// Model management endpoints (per-connector, at /api/c/<id>/models). `kind`
// is the connection's, so the list is read by that vendor's reader.
export function listModelsAdmin(connectorId: string, kind?: Kind): Promise<Model[]> {
  return call<{ data: any[] }>("GET", `/api/c/${connectorId}/models`).then((r) => readModels(connectorId, r.data, kind));
}

/** Hugging Face's details for downloaded models, by id; an id with nothing to say is missing. */
export function getInstalledModelDetails(
  connectorId: string,
  ids: string[],
): Promise<Record<string, ModelDetails>> {
  if (ids.length === 0) return Promise.resolve({});
  return call<{ details: Record<string, ModelDetails> }>(
    "GET",
    `/api/c/${connectorId}/models/details?ids=${encodeURIComponent(ids.join(","))}`,
  ).then((r) => r.details ?? {});
}

export function downloadModel(connectorId: string, model: string, sidecars?: string[]): Promise<void> {
  return call<void>("POST", `/api/c/${connectorId}/models`, { model, sidecars });
}

// Each quantization of a Hugging Face repo with its download size; an empty
// list for a repo the server can't look up. Sidecar files are not honoured as
// a request option by the llama server (guide), so downloads don't send them.
export function getRepoQuants(connectorId: string, repo: string): Promise<{ quants: import("./models/quantChoices").QuantListEntry[] }> {
  return call("GET", `/api/c/${connectorId}/models/quants?repo=${encodeURIComponent(repo)}`);
}

// SSE endpoint - returns a ReadableStream for streaming progress events
//
// What the llama server really sends (recorded live while downloading
// ggml-org/tinygemma3-GGUF:Q8_0, 47 MB plus a 1 MB mmproj file):
//   {"model":"<repo:quant>","event":"model_status","data":{"status":"downloading"}}
//   {"model":"<repo:quant>","event":"download_progress","data":{"progress":{
//       "<file url>":{"done":<bytes>,"total":<bytes>}, ...one key per file}}}
//   {"model":"<repo:quant>","event":"download_finished"}
//   {"model":"*","event":"models_reload"}   (twice, for every model)
// So progress is BYTES per file, not a "45%" string; `total` is 0 until the
// file's size is known, and a model with sidecar files (mmproj...) has one
// entry per file, appearing as each starts. Percent = sum(done)/sum(total)
// over the files that have a total (shared/lib/downloadProgress.ts). Events name the
// model by its full "repo:quant" id.
// Every event is handed to `onEvent` as the server sent it; the returned
// function closes the connection.
export function getDownloadProgressStream(
  connectorId: string,
  onEvent: (ev: import("./lib/downloadProgress").ProgressEvent) => void,
): () => void {
  const evtSource = new EventSource(`/api/c/${connectorId}/models/sse`);
  evtSource.onmessage = (e) => {
    try {
      const data = JSON.parse(e.data);
      if (data && typeof data.event === "string") onEvent(data);
    } catch {
      // Ignore parse errors
    }
  };
  return () => evtSource.close();
}

// One pinned send's scroll recording (frontend/scroll/scrollRecorder.ts), for the server
// log's scroll.trace line. Numbers and labels only; a failure is ignored.
export function sendScrollTrace(body: { session: string; summary: unknown; frames: unknown[]; changes: unknown[]; marks: unknown[] }): void {
  call<void>("POST", "/api/scroll-trace", body).catch(() => {});
}

// One page watch recording (shared/state/pageWatch.ts), for the server log's page.watch
// line. Numbers and labels only; a failure is ignored.
export function sendPageWatch(body: { summary: unknown; entries: unknown[] }): void {
  call<void>("POST", "/api/page-watch", body).catch(() => {});
}

// The page's connection report (frontend/state/connectionLog.ts), for the server log's
// page.connection line. Numbers and labels only; the caller decides what a failure means.
export function sendPageConnection(body: { entries: unknown[] }): Promise<void> {
  return call<void>("POST", "/api/page-connection", body);
}

export function loadModel(connectorId: string, model: string): Promise<void> {
  return call<void>("POST", `/api/c/${connectorId}/models/load`, { model });
}

export function unloadModel(connectorId: string, model: string): Promise<void> {
  return call<void>("POST", `/api/c/${connectorId}/models/unload`, { model });
}

export function deleteModel(connectorId: string, model: string): Promise<void> {
  return call<void>("DELETE", `/api/c/${connectorId}/models?model=${encodeURIComponent(model)}`);
}

// Cancels a running download. The llama server also deletes the partly
// downloaded files, then sends a download_failed event with stopped: true.
export function cancelDownload(connectorId: string, model: string): Promise<void> {
  return deleteModel(connectorId, model);
}

// Search Hugging Face for GGUF models (per-connector endpoint)
export type SearchSort = "downloads" | "likes" | "createdAt" | "trendingScore";

export interface SearchPage {
  models: SearchResult[];
  // Opaque marker for the next page, null on the last one.
  next: string | null;
}

// An empty query browses every GGUF model; pass the previous page's `next` as cursor for more.
export function searchModels(
  connectorId: string,
  query = "",
  sort: SearchSort = "downloads",
  cursor?: string | null,
): Promise<SearchPage> {
  const p = new URLSearchParams({ sort });
  if (query.trim()) p.set("q", query);
  if (cursor) p.set("cursor", cursor);
  return call<SearchPage>("GET", `/api/c/${connectorId}/models/search?${p}`);
}

// Per-model options, keyed by model id. Models nobody changed use defaults.
// thinkingLevel is llama.cpp's ("default" or a template's level; left out is
// None, no thinking); effort is Claude's, left out for the model's default.
// Each connection kind decides which a model has (shared/connections). An old
// saved `think` may still come back from the server; nothing reads it.
export type ModelSettings = ModelOptions;
export const getModelSettings = () =>
  call<{ defaults: ModelSettings; models: Record<string, ModelSettings> }>("GET", "/api/model-settings");
// effort: null clears it, back to the model's default; thinkingLevel: null
// clears it, back to None.
// connectorId says which connection the model is on, so the server checks the
// change against what that kind (and that model) takes.
export const updateModelSettings = (
  model: string,
  changes: { effort?: Effort | null; thinkingLevel?: string | null },
  connectorId?: string,
) => call<ModelSettings>("PATCH", "/api/model-settings", { model, ...(connectorId ? { connectorId } : {}), ...changes });

// Chat display preferences, saved with the rest of the settings.
export interface Preferences {
  showContextMeter: boolean;
  renderMarkdown: boolean;
  showModelName: boolean;
  // How the agent verifies its own chat replies (Settings → Agent, "Verification loop"):
  // the id of one of the server's verification kinds. "off" means no verification.
  answerVerification: string;
  // How each plan step is checked once its reply ends (Settings → Agent): the
  // id of one of the server's step check kinds. "off" means no model check.
  stepCheck: string;
  // Smart trimming (Settings → Agent), for chats and plan steps alike: on,
  // old tool results and thinking are cut back to notes as a request grows;
  // off, requests cut nothing. On by default.
  smartTrimming: boolean;
  // Record what wicho sends to model servers and receives (Settings → Dev).
  // Off by default.
  recordWire: boolean;
}
// One verification kind the server offers. The server owns the list;
// the page only draws it.
export interface VerificationKind {
  id: string;
  label: string;
  description: string;
}
// One step check kind the server offers. The server owns the list; the page
// only draws it.
export interface StepCheckKind {
  id: string;
  label: string;
  description: string;
}
// What the preferences routes answer: the saved preferences, plus the server's
// lists of verification kinds and step check kinds to draw (never saved,
// never sent back).
export interface PreferencesAnswer extends Preferences {
  verificationKinds: VerificationKind[];
  stepCheckKinds: StepCheckKind[];
}
export const getPreferences = () => call<PreferencesAnswer>("GET", "/api/preferences");
export const updatePreferences = (changes: Partial<Preferences>) => call<PreferencesAnswer>("PATCH", "/api/preferences", changes);

// Switches for features still being tried (Settings → Models, "Experimental"),
// each off until turned on (the type is in shared/connections/types.ts). A key
// this version doesn't know is ignored.
export const getExperiments = () => call<Experiments>("GET", "/api/experiments");
export const updateExperiments = (changes: Partial<Experiments>) => call<Experiments>("PATCH", "/api/experiments", changes);

// The update check's answer (GET /api/update-check, backend/api/updateRoutes.ts):
// which build is on disk — its main script name (`bundle`) and the version
// label that build stamped (`version`) — and the running server's own version
// (`serverVersion`). Each is null when the server has no answer; a field a
// page does not know is simply not read (state/bundleStale.ts ignores unknown
// fields). The labels are names only: staleness stays decided by the bundle's
// file-name comparison, never by these.
export interface UpdateCheckAnswer {
  bundle: string | null;
  version: string | null;
  serverVersion: string | null;
}
export const getUpdateCheck = () => call<UpdateCheckAnswer>("GET", "/api/update-check");

// Personas: how the agent is told to work. `problems` are plain messages about
// persona files that couldn't be used, or a default that no longer exists.
export interface PersonaInfo {
  name: string;
  description: string;
}
export interface PersonaList {
  personas: PersonaInfo[];
  problems: { file: string; message: string }[];
  defaultPersona: string;
  // The app's personas folder, where the files are.
  folder?: string;
}
// Skills: folders of instructions the model can open (read-only here). This is
// the answer for the Settings → Skills screen, which asks without a chat open,
// so it covers the user's own skills only; a chat working in a project still
// gets that project's skills from the chat's own environment (backend/prompt/
// skills.ts). Name and description only: the instructions are for the model.
export interface SkillList {
  skills: { name: string; description: string }[];
  problems: { file: string; message: string }[];
  // The user's skills folder, where the skills above were read from. Not the
  // project's folder: this answer is not tied to any project.
  folder: string;
}
export const getSkills = () => call<SkillList>("GET", "/api/skills");
export const getPersonas = () => call<PersonaList>("GET", "/api/personas");
export const setDefaultPersona = (name: string) => call<{ defaultPersona: string }>("PUT", "/api/personas/default", { name });

// Resolves a path the user typed (~ expanded, symlinks followed), or throws
// a message saying why it can't be attached.
export const checkAttachment = (path: string) =>
  call<AttachmentTarget>("POST", "/api/attachments/check", { path });

// Opens the system file or folder dialog on the machine running the server
// (macOS only); resolves with what was picked, or nothing if cancelled.
export const pickAttachments = (kind: AttachmentTarget["kind"]) =>
  call<{ attachments: AttachmentTarget[] }>("POST", "/api/attachments/pick", { kind }).then((r) => r.attachments);

export interface ToolInfo {
  name: string;
  label: string;
  summary: string;
  enabled: boolean;
}

export interface ToolGroup {
  id: string;
  label: string;
  description: string;
  tools: ToolInfo[];
}

// For Settings → Tools: every group and each tool's on/off state.
// `enabled` is the master switch: off, none of them is offered.
export const getTools = () => call<{ enabled: boolean; groups: ToolGroup[] }>("GET", "/api/tools");
export const setToolsEnabled = (enabled: boolean) => call("PUT", "/api/tools", { enabled });
export const setToolEnabled = (name: string, enabled: boolean) => call("PUT", `/api/tools/${name}`, { enabled });

// What to offer the model in a chat with these attachments. Tool definitions
// come from the server so they match what it can run.
// A folder's check command (a typecheck, tests), saved for that folder in
// every session; an empty one clears it. Chat runs it after each plan step.
export const setCheckCommand = (folder: string, command: string) =>
  call<{ folder: string; command: string }>("PUT", "/api/tools/check-command", { folder, command });
// The last few working directories chosen (newest first; ones no longer on
// disk are left out), and remembering one just chosen.
export const getRecentFolders = () => call<{ folders: string[] }>("GET", "/api/tools/recent-folders");
export const rememberFolder = (folder: string) => call<{ folders: string[] }>("POST", "/api/tools/recent-folders", { folder });
// Only the working directory has one: `folder` must be `workingDir`.
export const runCheckCommand = (workingDir: string | null, attachments: string[], folder: string) =>
  call<{ command: string; passed: boolean; output: string }>("POST", "/api/tools/check-command", {
    workingDir,
    attachments,
    folder,
  });

// `workingDir`: the folder relative paths start in; `attachments`: the extra
// files and folders (not including it). `promptDir`: the working directory the
// session's system prompt names. `chatId`: the session the prompt is for; with
// it, the prompt says where that session shows in a browser (see sessionNote
// in backend/tools/tools.ts). `persona`: the persona's name saved with the session, if
// any; left out, the server uses the default. `personaText`: the text fixed at
// the first reply; left out, the persona's file is read.
export const getToolContext = (
  workingDir: string | null,
  attachments: string[],
  promptDir: string | null,
  chatId?: string,
  persona?: string,
  personaText?: string,
  projectInstructions?: ProjectInstructionsFixed | null,
  // True when the model's connector says it withholds tools (withholdsTools):
  // the server then offers none and leaves the tool text out of the prompt.
  withoutTools?: boolean,
  // True for a run: the answer then also carries `step`, the tools and prompt
  // a plan step's request uses (no create_plan, no text about it).
  forSteps?: boolean,
) =>
  call<ToolContext>("POST", "/api/tools/context", {
    workingDir,
    attachments,
    promptDir,
    ...(chatId ? { chatId } : {}),
    ...(persona ? { persona } : {}),
    ...(personaText !== undefined ? { personaText } : {}),
    // null is a fixed "no file"; left out, the server reads the file.
    ...(projectInstructions !== undefined ? { projectInstructions } : {}),
    ...(withoutTools ? { withoutTools: true } : {}),
    ...(forSteps ? { forSteps: true } : {}),
  });

// Whether this model gets no tools: the connection's answer on the model's
// capabilities. Unknown (no answer yet, a failed ask) is false.
export async function modelWithholdsTools(connectorId: string, model: string, kind?: Kind): Promise<boolean> {
  const conn = connection(kind);
  return conn.needsCapabilities && conn.withholdsTools(await getCapabilities(connectorId, model, kind));
}

// Paired sessions: devices other than this computer (see backend/sessions/pairedSessions.ts).
// Managing is for the computer running it; a device only ever calls pairDevice.
export interface PairedDevice {
  id: string;
  name: string;
  pairedAt: number;
  lastSeen: number;
}
export interface PhoneInfo {
  // Whether this page's own connection is the computer running wicho (loopback, no proxy header).
  local: boolean;
  // Whether other devices may connect (Settings → Phone), as saved.
  otherDevices: boolean;
  // Whether they can reach the server now: allowed, and it listens beyond this computer.
  reachable: boolean;
  port: number;
  addresses: { name: string; address: string }[];
  devices: PairedDevice[];
}
export const getPhone = () => call<PhoneInfo>("GET", "/api/phone");
export const setOtherDevices = (on: boolean) => call<{ otherDevices: boolean }>("PUT", "/api/phone/other-devices", { on });
export const createPairing = () => call<{ token: string; code: string; expiresAt: number }>("POST", "/api/phone/pairing");
export const removeDevice = (id: string) => call<{ id: string }>("DELETE", `/api/phone/devices/${id}`);
// Token totals (backend/api/usageRoutes.ts). dailyTokenLimit 0 means no limit.
export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  turns: number;
}
export interface UsageReport {
  byProvider: Record<string, UsageTotals>;
  byDay: { day: string; totals: UsageTotals }[];
  session?: UsageTotals;
  today: UsageTotals;
  dailyTokenLimit: number;
  // By how big the conversation was at a turn's last request, and how
  // compactions went (backend/platform/usageSizes.ts).
  bySize: { label: string; totals: UsageTotals }[];
  compactions: {
    count: number;
    summaryTokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
    // Share of the summary requests read from the server's cache, or null with no numbers.
    cacheReuse: number | null;
    // Compactions whose own share was under half.
    lowReuse: number;
    byBand: { label: string; count: number; repliesAfter: number; forgottenRereads: number; soonAgain: number }[];
  };
  // What verifications cost (backend/platform/usageSizes.ts): turns with a
  // recorded verification result, how many asked for a correction, and the
  // verifications' own tokens (already inside the totals above).
  verifications: {
    count: number;
    fixes: number;
    tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  };
}
export const getUsage = (sessionId?: string) =>
  call<UsageReport>("GET", `/api/usage${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}`);

// Wire recordings (backend/api/wireRoutes.ts, stored by
// backend/platform/wireRecording.ts): what went over the wire for one model
// request, for the dev-only viewer. Headers are only the allow-listed ones;
// the rest are counted, never named. Nothing here is a model tool.
export interface WireRecordingSummary {
  // The folder it is under: the chat's id, or "no-chat".
  chat: string;
  // The chat's title, or null for no-chat or a chat that is gone.
  chatTitle: string | null;
  id: string;
  // ISO times; endedAt is null while it is still being written.
  startedAt: string;
  endedAt: string | null;
  connector: string;
  method: string;
  path: string;
  model: string | null;
  keep: boolean;
  // null when the model server never answered.
  status: number | null;
  // How it ended, in upstreamLog.ts's words ("done", "upstream-error", ...).
  outcome: string | null;
  requestBytes: number;
  responseBytes: number;
  chunks: number;
  droppedHeaders: { request: number; response: number };
  // Read by the wire's own tap from the reply's usage; null when it read none.
  tokens: { input: number; cacheRead: number; cacheWrite: number; output: number } | null;
  stopReason: string | null;
}
export interface WireRecordingDetail extends WireRecordingSummary {
  request: { headers: Record<string, string>; droppedHeaders: number; bytes: number; base64: string };
  // null when the model server never answered.
  response: { status: number; headers: Record<string, string>; droppedHeaders: number; bytes: number; base64: string } | null;
  // Each response chunk as it arrived: ms since the start, and which bytes of the body.
  chunkTimes: { t: number; offset: number; bytes: number }[];
}
const wirePath = (chat: string, id?: string) => `/api/wire/${encodeURIComponent(chat)}${id ? `/${encodeURIComponent(id)}` : ""}`;
export const listWireRecordings = () => call<{ recordings: WireRecordingSummary[] }>("GET", "/api/wire");
export const getWireRecording = (chat: string, id: string) => call<WireRecordingDetail>("GET", wirePath(chat, id));
export const setWireKeep = (chat: string, id: string, keep: boolean) => call<{ keep: boolean }>("PUT", `${wirePath(chat, id)}/keep`, { keep });
export const setWireChatKeep = (chat: string, keep: boolean) => call<{ keep: boolean; marked: number }>("PUT", `${wirePath(chat)}/keep`, { keep });
export const deleteWireRecording = (chat: string, id: string) => call<{ deleted: number }>("DELETE", wirePath(chat, id));
export const deleteWireChat = (chat: string) => call<{ deleted: number }>("DELETE", wirePath(chat));

// Trajectories (backend/api/trajectoryRoutes.ts, read by
// shared/sessions/trajectory.ts): a saved chat as an ordered list of events,
// for the dev-only trajectory view. Read-only; nothing here is a model tool.
export interface TrajectorySummary {
  id: string;
  title: string;
  // When the chat was last saved, as its session file says (ms since the epoch).
  updatedAt: number;
  // The chat has a plan: the current one or a past one, with steps.
  hasPlan: boolean;
}
export interface TrajectoryDetail extends TrajectorySummary {
  trajectory: Trajectory;
}
export const listTrajectories = () => call<{ chats: TrajectorySummary[] }>("GET", "/api/trajectories");
export const getTrajectory = (id: string) => call<TrajectoryDetail>("GET", `/api/trajectories/${encodeURIComponent(id)}`);
export const pairDevice = (token: string) => call<{ ok: true; name: string }>("POST", "/api/pair", { token });
// The short code a person types in on the other device names the same pairing as the token.
export const pairByCode = (code: string) => call<{ ok: true; name: string }>("POST", "/api/pair", { code });

// The pending pairing: a device that isn't signed in yet makes its own code
// and shows it as a QR; a device already signed in scans it. The id in the QR
// is not a secret (the scanner's cookie is what approves), so making one is
// open to anyone and the status is readable without a cookie. The secret
// comes back only to the device that made the code, and is what it claims
// its cookie with once the status says "used".
export const createPendingPairing = () => call<{ id: string; secret: string; expiresAt: number }>("POST", "/api/phone/pairing");
export const pairingStatus = (id: string) =>
  call<{ status: "pending" | "used" | "expired"; usedAt?: number }>("GET", `/api/phone/pairing/status?id=${encodeURIComponent(id)}`);
// The claim: sets this device's cookie, once, after a scan approved the code.
export const claimPairing = (id: string, secret: string) =>
  call<{ ok: true; name: string }>("POST", "/api/phone/pairing/claim", { id, secret });
// The scan: a device already signed in (its cookie) opens the QR. It signs
// that device in and uses up the pending code.
export const pairByScan = (id: string) => call<{ ok: true }>("POST", "/api/phone/pairing/scan", { id });

// The signal cuts the call short (Force stop): the server then stops what the
// tool started, such as a running command (see /api/tools/call).
export const runTool = (c: ToolCall, context: ToolCallContext, signal?: AbortSignal) =>
  call<ToolOutcome>("POST", "/api/tools/call", { name: c.name, arguments: c.arguments, ...context }, signal);

// The most messages one session's queue holds.
export const MAX_QUEUE = 10;

// The revision of each session as this page last read or wrote it (the server
// counts its writes, see backend/sessions/runHub.ts). A save sends it back, and the
// server refuses the save if the session has changed since, say in another
// window, instead of overwriting that. It only moves with this page's own
// calls: events from the server never touch it, or a stale page would pass
// for a current one. A session this page hasn't read or saved has none, and
// its first save is accepted as it always was.
const knownRevision = new Map<string, number>();

// For tests.
export const forgetRevisions = () => knownRevision.clear();

// A saved chat as the server answers it, with `revision` (and `run`, while a
// plan is running in it, which the page doesn't save back).
export const getSession = (id: string) =>
  call<Session>("GET", `/api/sessions/${id}`).then((s) => {
    if (typeof s.revision === "number") knownRevision.set(id, s.revision);
    return s;
  });

// Saved sessions, newest first, and the calls to open, save and delete one.
export const listSessions = () => call<SessionSummary[]>("GET", "/api/sessions");

// What a draft is created with: the user's choice on it. The server needs a
// connection in Settings and a model, and refuses otherwise.
export interface CreateEnvironment {
  connectorId?: string | null;
  model?: string | null;
  workingDir?: string | null;
  attachments?: Attachment[];
  persona?: string;
}

// The one create step (POST /api/sessions): a draft becomes a chat on the
// server, with its environment. Refused (ApiError, a 400 with a plain message)
// without a connection or model; then nothing was created. A chat that
// already exists is answered as it is, with `created: false`.
export const createSession = (id: string, environment: CreateEnvironment) =>
  call<SessionSummary & { revision: number; environment: Record<string, unknown>; created: boolean }>("POST", "/api/sessions", { ...environment, id }).then((r) => {
    knownRevision.set(id, r.revision);
    return r;
  });

// Whether a save was answered "this chat isn't on the server" (a draft, or one
// deleted while it was open): nothing was written, and the chat is a draft again.
export const notOnServer = (e: unknown) => e instanceof ApiError && e.status === 404 && e.data.reason === "no such chat";

// One field a refusal found wrong (a create, a run or a message refused for
// no connection or model; see FieldProblem in backend/sessions/sessionEnvironment.ts).
// The named fields and problems are the ones sent today; later checks may send
// others, so a reader keeps an entry it doesn't know and ignores it where it
// has nothing to mark.
export type FieldName = "connectorId" | "model";
export type ProblemName = "missing" | "unknown";
export interface FieldProblem {
  field: FieldName | (string & {});
  problem: ProblemName | (string & {});
  // A short plain sentence about this field alone, fit to show beside its picker.
  message: string;
}

// The field problems a refusal carried: the server's `fields` list, entry by
// entry, keeping only well-formed ones. Anything else (not an ApiError, no
// list, a malformed list) answers [], so a refusal without them still shows
// its plain message and marks nothing.
export function fieldProblemsOf(e: unknown): FieldProblem[] {
  if (!(e instanceof ApiError)) return [];
  const fields = e.data.fields;
  if (!Array.isArray(fields)) return [];
  return fields
    .filter(
      (f): f is FieldProblem =>
        !!f && typeof f === "object" && typeof f.field === "string" && typeof f.problem === "string" && typeof f.message === "string",
    )
    .map((f) => ({ field: f.field, problem: f.problem, message: f.message }));
}

// Saves a chat the server holds; it never creates one (see createSession), so
// a chat the server doesn't have answers 404 (notOnServer). Answers with the
// session's list row. A 409 (ApiError) means the save was refused:
// `data.reason` is "stale revision" (changed somewhere else) or "run active"
// (a plan is running in it, so the run saves it). The model and connection
// are never sent: they are the server's and change only through changeEnvironment.
export const saveSession = (s: Session) => {
  const revision = knownRevision.get(s.id);
  const { model: _model, connectorId: _connectorId, ...withoutChoice } = s;
  return call<SessionSummary & { revision: number }>("PUT", `/api/sessions/${s.id}`, {
    ...withoutChoice,
    ...(revision === undefined ? {} : { revision }),
  }).then((row) => {
    knownRevision.set(s.id, row.revision);
    return row;
  });
};
// The user's explicit choice of one environment item of a chat the server
// holds (see backend/sessions/sessionEnvironment.ts). Refused (ApiError, a 409 with a plain
// message) while a run holds the chat or another server owns it; then nothing
// changed. The new revision is noted, so the next save is not taken as stale.
export const changeEnvironment = (id: string, item: string, value: unknown) =>
  call<SessionSummary & { revision: number; environment: Record<string, unknown>; folderProblems?: FolderProblem[] }>("POST", `/api/sessions/${id}/environment`, { item, value }).then((r) => {
    noteRevision(id, r.revision);
    return r;
  });
export const getWorktreeStatuses = (id: string) => call<WorktreeStatus[]>("GET", `/api/sessions/${id}/worktrees`);
// Work started but not yet in the main branch of the project's repo (see
// backend/work/workInProgress.ts). Read-only; the list is the same for every chat in
// the folder. [] for a folder that isn't a git repo.
export interface WorkEntry {
  kind: "worktree" | "branch" | "loose";
  name: string;
  branch: string | null;
  folder: string;
  uncommitted: number;
  unmerged: number | null;
  files: string[];
  filesTotal: number;
  lastCommitSubject: string | null;
  lastCommitTime: number | null;
  merged: boolean;
  purpose: string | null;
  source: string | null;
}
export const getWorkInProgress = (dir: string) => call<WorkEntry[]>("GET", `/api/work-in-progress?dir=${encodeURIComponent(dir)}`);
// Every chat's background jobs, for the jobs panel (see backend/api/jobRoutes.ts),
// newest first: each as jobs.json lists it, with `orphaned` (running, and no
// live server watches it) and its chat's `title` (null when the chat is deleted).
export type JobListItem = JobRegistryEntry & { orphaned: boolean; title: string | null };
export const listAllJobs = () => call<{ jobs: JobListItem[] }>("GET", "/api/jobs").then((r) => r.jobs);
// Stops one job as stop_job does, answering once its end is written. A 409
// says it can't be stopped from this server.
export const stopListedJob = (sessionId: string, jobId: string) =>
  call<{ job: BackgroundJob | null }>("POST", `/api/jobs/${encodeURIComponent(sessionId)}/${encodeURIComponent(jobId)}/stop`, {});
// Merging one work stream into main (see backend/api/workInProgressRoutes.ts). An
// attempt replays the branch, runs the checks, then waits for approval.
export interface MergeCheckResult {
  name: string;
  ok: boolean;
  output: string;
  seconds: number;
}
export type MergeState = "replaying" | "checking" | "ready" | "failed" | "conflict" | "merged" | "discarded" | "error";
export interface MergeAttemptState {
  id: string;
  branch: string;
  state: MergeState;
  check?: string;
  checks: MergeCheckResult[];
  files?: string[];
  message?: string;
  replayed?: number;
}
export const startMerge = (dir: string, branch: string) => call<MergeAttemptState>("POST", "/api/work-in-progress/merge", { dir, branch });
export const getMerge = (id: string) => call<MergeAttemptState>("GET", `/api/work-in-progress/merge/${id}`);
export const approveMerge = (id: string) => call<MergeAttemptState>("POST", `/api/work-in-progress/merge/${id}/approve`, {});
export const discardMerge = (id: string) => call<MergeAttemptState>("POST", `/api/work-in-progress/merge/${id}/discard`, {});
// A command to a session's run (see backend/sessions/commands.ts): run, pause, resume,
// stop, approve, answer. Answers { ok, revision }; a command that can't be done
// is an ApiError, a 409 with a plain message and `data.reason`. `run` also says
// which session the plan runs in (`sessionId`): the session itself, or the new
// thread it moved to. `revision` is that session's.
export const sendCommand = (id: string, name: string, body: Record<string, unknown> = {}) =>
  call<{ ok: true; revision: number; sessionId?: string; step?: number; stepId?: string; messageId?: string; queued?: boolean }>("POST", `/api/sessions/${id}/commands/${name}`, body);

// Verifies one reply (the page's verify button): the server runs the same
// verification the run does on its own answer, and writes the result into the
// session, so the corrected reply arrives through the session's events.
// `index` is the index of the reply in the chat's messages; the server reads
// it as `messageIndex`.
export const verifyReply = (id: string, index: number) =>
  call<{ ok: true; verdict: "ok" | "fix" | "unclear" }>("POST", `/api/sessions/${id}/verify`, { messageIndex: index });

// The server wrote this session once (not a save from this page): `revision` is
// the new count. If it is the next one after what this page knew, nothing else
// wrote in between, so the page is still current and its next save may carry
// the new number; otherwise it is left as it was, and that save is refused.
export function noteRevision(id: string, revision: number) {
  if (knownRevision.get(id) === revision - 1) knownRevision.set(id, revision);
}

// Deletes the session and every session nested under it; `deleted` lists them
// all, the session last.
export const deleteSession = (id: string) =>
  call<{ id: string; deleted?: string[] }>("DELETE", `/api/sessions/${id}`).then((r) => {
    for (const gone of [id, ...(r.deleted ?? [])]) knownRevision.delete(gone);
    return r;
  });

// Done or Remove on one chat's todo. The server does it under its lock and
// answers with that chat's open todos; the page shows that answer, nothing else.
// A remove also answers with `removed`: the todo as saved and its old place.
export interface RemovedTodo {
  todo: Todo;
  index: number;
}
export type TodoAnswer = { id: string; todos: { id: string; summary: string }[]; removed?: RemovedTodo };
const todoUrl = (sessionId: string, todoId: string) =>
  `/api/sessions/${encodeURIComponent(sessionId)}/todos/${encodeURIComponent(todoId)}`;
export const editTodo = (sessionId: string, todoId: string, action: "done" | "remove") =>
  call<TodoAnswer>("POST", todoUrl(sessionId, todoId), { action });

// Undo of a remove: the server puts the todo back unless its id is back already.
export const restoreTodo = (sessionId: string, removed: RemovedTodo) =>
  call<TodoAnswer>("POST", todoUrl(sessionId, removed.todo.id), { action: "restore", ...removed });

// Delete a single uploaded image from a session's image store.
export const deleteImage = (sessionId: string, imageId: string) =>
  call<void>("DELETE", `/api/sessions/${sessionId}/images/${imageId}`);

export interface RenameSessionParams {
  title?: string;
  modelName?: string | null;
  userName?: string | null;
  group?: string | null;
}
export const renameSession = (id: string, params: RenameSessionParams) =>
  call<SessionSummary & { revision: number }>("PATCH", `/api/sessions/${id}`, params).then((row) => {
    // A rename is one server write. If it is the next one after what this page
    // knew, nothing else wrote in between, and the page is still current.
    if (knownRevision.get(id) === row.revision - 1) knownRevision.set(id, row.revision);
    return row;
  });

// Streams one reply, calling onDelta for each piece of text or thinking, in
// the connector's API. A tool call without a result would make the server
// reject the request, so those are closed first.
export async function streamChat(req: ChatRequest, onDelta: (d: StreamDelta) => void, signal: AbortSignal): Promise<ChatReply> {
  // A reply cut off by a stop of the app stays in the chat but is not sent:
  // the model writes the whole reply again. So does a round that ended with
  // no text and no tool call (endedEmpty): it was asked again without it.
  let repaired = { ...req, messages: closeOpenToolCalls(req.messages.filter((m) => !m.cutOff && !m.endedEmpty)) };
  // A finished plan's steps are sent as one report each, not their history
  // (planReports.ts), before anything is counted, so the counts are of what is
  // sent.
  // Thinking sent back as plain text shares the results' budget (CutItems in
  // toolResults.ts): asked of the connection, as the harness asks it for the
  // turn's count, so both count the same items, here and in the cut below.
  // The same answer sizes the messages below: a reply's reasoning left after
  // the cut weighs exactly when this form sends it.
  const back = await thinkingSentBack(req.connectorId, req.model, req.kind, req.purpose);
  const items = cutItemsFor(back);
  if (req.stepReports?.length) {
    const { messages } = withStepReports(repaired.messages, req.stepReports, items);
    repaired = { ...repaired, messages };
  }
  // Old tool results aren't sent again (toolResults.ts): left out here, or by
  // the server where it does that itself. The saved chat keeps them.
  const here = connection(req.kind).clearsToolResultsHere;
  // The reply's window follows the model's context size on every connection:
  // the app decides how many results go, and on Claude that count is what
  // Anthropic is told to keep. On a reply's first request the fixed part of
  // the request (system, tools, text and calls) is estimated from what is sent
  // (replyWindow), calibrated by the caller's last real count (fixedScale).
  // Once the reply has measured what its last request really cost, the
  // harness sends marks worked out from that instead (resultsWindow).
  const fixed = { messages: repaired.messages, items, tools: req.tools, toolsTokens: req.toolsTokens, scale: req.fixedScale };
  // A request that keeps everything (smart trimming off, a compaction) cuts nothing.
  const count = req.keepAll ? 0 : requestCount(repaired.messages, req.resultsWindow ?? replyWindow(req.contextSize, fixed), items);
  const cleared = clearedBy(repaired.messages, count, { outlines: here, items });
  if (here) repaired = { ...repaired, messages: clearOldToolResults(repaired.messages, count, items) };
  // Anthropic is told how many tool results to keep: the count is in items, so
  // the results among the oldest ones are taken off, not the count itself.
  const droppedResults = oldResults(repaired.messages, count, items).filter((i) => repaired.messages[i].role === "tool").length;
  const keep = count > 0 ? resultCount(repaired.messages) - droppedResults : undefined;
  // A reply's thinking goes back exactly when the cut keeps its item: the
  // reasoning of the replies among the oldest items is taken off here, and the
  // wires send whatever reasoning is left. Only plain thinking is ever an item,
  // and the app sends that itself, so this is done on every connection. The
  // dropped ones are no longer items, so the count over what is sent shrinks.
  const thinking = withoutOldThinking(repaired.messages, count, items);
  repaired = { ...repaired, messages: thinking.messages };
  const sentCount = count - thinking.dropped;
  // The dropped thinking's ids: the reply's read_thinking calls naming one are
  // read-backs, counted with the usage like rereads (see withClearing).
  const thinkingIds = thinking.ids;
  // A model that says it can't read images is never sent one, whatever the
  // chat holds (it was picked after the image went in, or is a plan's model).
  if (req.messages.some((m) => m.images?.length) && (await getCapabilities(req.connectorId, req.model, req.kind))?.images === false) {
    repaired = { ...repaired, messages: withoutImages(repaired.messages), images: undefined };
  }
  // A model whose template says it can't take tools is sent none, and the
  // tools figure is zero rather than the one from the round before (it was
  // not sent). Unknown capabilities keep the tools. This is the last guard;
  // the prompt's own tool text is left out earlier, when the tool context is
  // asked for with withoutTools (the server builds that prompt).
  if ((req.tools?.length || req.toolsTokens !== undefined) && (await modelWithholdsTools(req.connectorId, req.model, req.kind))) {
    repaired = { ...repaired, tools: undefined, toolsTokens: undefined };
  }
  // Text the server would refuse the whole request for (llama.cpp's image
  // marker) is sent as plain text: here, before the buckets are counted and
  // the wire reshapes it, so the counts are of what is sent. The saved chat
  // keeps its text.
  const conn = connection(req.kind);
  repaired = { ...repaired, messages: conn.requestText(repaired.messages, conn.needsCapabilities ? await getCapabilities(req.connectorId, req.model, req.kind) : undefined) };
  // What is really sent, counted in buckets (contextBuckets.ts) before the
  // wire reshapes it. A request without tool definitions (a turn's last one)
  // keeps the tools figure the caller passes from the one before.
  const buckets = countRequest(repaired.messages, repaired.tools, repaired.toolsTokens, conn, back);
  const sized = sizedMessages(repaired.messages, conn, back);
  const results = toolResultSizes(sized);
  const reply = await conn.wire(repaired.api).stream(repaired, onDelta, signal, { keepToolResults: keep });
  // Calls that read back thinking this request left out (the dropped ids'
  // read_thinking calls), counted next to rereads. Recorded whenever the reply
  // made calls, 0 included; the harness sums them into the turn's line and the
  // reply log keeps it per reply.
  const counted = reply.toolCalls.length ? { ...reply, thinkingReads: thinkingReadBacks(reply.toolCalls, thinkingIds) } : reply;
  // The items sent whole are the ones after the `count` oldest (on llama.cpp
  // the others are already notes; on Claude Anthropic clears them); the
  // dropped thinking is gone, hence `sentCount`. Kept thinking counts here
  // too, so it is not taken for the fixed part: so does an old one that stayed
  // for lack of a spot for its note, though it sits among the oldest items.
  const keptResultTokens = keptItemTokens(sized, sentCount, items) + thinking.stayedTokens;
  return withClearing(counted, cleared, here, buckets, results, conn, { toolsInRequest: !!repaired.tools?.length, toolsFromBefore: repaired.toolsTokens !== undefined }, keptResultTokens);
}

// The request's messages without the system ones, each with the size its
// connection sends it at (a user message with its update and note). `back` is
// how earlier thinking goes back (thinkingSentBack): the connection weighs the
// reasoning the cut left on a reply when that form sends it; a dropped one is
// already off the message, and its note is in a result or an update.
function sizedMessages(messages: ChatMessage[], conn: Connection, back?: ThinkingBack) {
  return messages
    .filter((m) => m.role !== "system")
    .map((m) => (m.role === "user" ? { ...m, content: [m.content, m.update, m.note].filter(Boolean).join("\n\n") } : m))
    .map((m) => ({ ...m, sentChars: conn.sentChars(m, back) }));
}

// The buckets of a request's final messages. System messages are the system
// bucket; a user message is sent with its update and note, so they count too.
// Each message's size is what the connection says it sends (sentChars), sent
// reasoning included (conversation bucket); left without `back`, none counts.
export function countRequest(messages: ChatMessage[], tools: unknown[] | undefined, previousTools: number | undefined, conn: Connection, back?: ThinkingBack): Buckets {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const buckets = countBuckets(system, tools, sizedMessages(messages, conn, back));
  return tools?.length || previousTools === undefined ? buckets : { ...buckets, tools: previousTools };
}

// The reply's usage with what leaving old results out did (see Usage), and the
// buckets with the connection's own clearing taken off. On Claude Anthropic's
// own counts win when it reported them.
function withClearing(reply: ChatReply, cleared: Cleared, here: boolean, buckets: Buckets, sizes: ToolResultSize[], conn: Connection, tools: { toolsInRequest: boolean; toolsFromBefore: boolean }, keptResultTokens: number): ChatReply {
  if (!reply.usage) return reply;
  const results = here ? cleared.results : (reply.usage.clearedResults ?? 0);
  const tokens = here ? cleared.tokens : (reply.usage.clearedTokens ?? 0);
  const again = rereads(cleared, reply.toolCalls);
  const { clearedResults: _r, clearedTokens: _t, ...usage } = reply.usage;
  // Every vendor reports contextTokens as prompt plus output, so the real
  // prompt is the difference; the estimates are scaled to add up to it.
  const real = usage.contextTokens !== undefined ? usage.contextTokens - (usage.outputTokens ?? 0) : undefined;
  const scaled = scaleBuckets(conn.accountClearing(buckets, sizes, reply.usage.clearedResults ?? 0), real, !tools.toolsInRequest && tools.toolsFromBefore);
  return {
    ...reply,
    usage: {
      ...usage,
      buckets: scaled.buckets,
      ...(scaled.scale !== undefined ? { scale: scaled.scale } : {}),
      toolsInRequest: tools.toolsInRequest,
      keptResultTokens,
      // The read-backs counted on the reply itself (streamChat), next to the
      // rereads below: what the request carried is saved with it.
      ...(reply.thinkingReads !== undefined ? { thinkingReads: reply.thinkingReads } : {}),
      ...(results ? { clearedResults: results, clearedTokens: tokens } : {}),
      ...(again ? { rereads: again } : {}),
    },
  };
}

// The chat with each message's images taken out and a line saying so put in
// their place, for a model that can't read them. The saved chat keeps them.
export function withoutImages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) => {
    const n = m.images?.length ?? 0;
    if (!n) return m;
    const note = `[${n === 1 ? "An image was" : `${n} images were`} attached here but not sent: this model can't read images.]`;
    const { images: _dropped, ...rest } = m;
    return { ...rest, content: [m.content, note].filter(Boolean).join("\n\n") };
  });
}

// The fields and the headers they need (a beta a field belongs to).
// `keepToolResults`: how many of the newest tool results go whole (toolResults.ts).
export async function requestParts(
  connectorId: string,
  kind: Kind | undefined,
  model: string,
  options: ModelOptions | undefined,
  purpose: Purpose,
  keepToolResults?: number,
) {
  const conn = connection(kind);
  const caps = conn.needsCapabilities ? await getCapabilities(connectorId, model, kind) : undefined;
  return { fields: conn.fields(options, purpose, caps, keepToolResults, model), headers: conn.headers(caps, options) };
}
