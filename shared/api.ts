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
import { closeOpenToolCalls } from "./state/closeOpenToolCalls.ts";
import type { EndKind } from "./state/runEnd.ts";
export { closeOpenToolCalls } from "./state/closeOpenToolCalls.ts";
// Wording that failureLine (shared/agent/helpers.ts) recognises.
export { EMPTY_REPLY, STREAM_ERROR } from "./connections/wires/messages.ts";
export { readUsage } from "./connections/wires/completions.ts";
import { countBuckets, scaleBuckets, toolResultSizes, type Buckets, type ToolResultSize } from "./state/contextBuckets.ts";
import { type Connection, type Capabilities, type Effort, type Experiments, type ModelOptions, type Purpose, type VendorPreferences, capabilitiesFromList, connection } from "./connections/index.ts";
import { installedDetails } from "./models/modelCapabilities.ts";
import { type Cleared, type CutState, clearOldToolResults, clearedBy, requestCount, rereads, resultCount } from "./state/toolResults.ts";
export { EFFORTS, type Effort, isEffort, type ModelOptions, type Purpose, type Capabilities, type Experiments } from "./connections/index.ts";

export type ModelStatus = "loaded" | "loading" | "unloaded" | string;

export interface Model {
  id: string;
  // A name to show, when the server gives one (Anthropic's API does).
  name?: string;
  status: ModelStatus;
  inputs: string[];
  // Tokens the server gives this model's context, when it says.
  contextSize?: number;
  // Whether the server can delete it: true for downloaded models ("cache"),
  // false for ones defined in the server's preset file ("preset").
  canRemove?: boolean;
  // "cache" or "preset", as above.
  source?: string;
  // Extra files downloaded with it, e.g. ["mmproj"].
  sidecars?: string[];
  // File size in bytes
  size?: number;
  // What the list says about it, in the same shape a search result has.
  details?: import("./models/modelCapabilities").ModelDetails;
  // What the model can do as far as the list says (Claude's list says all of
  // it; llama.cpp's only the images); see shared/connections. getCapabilities has
  // the rest, once asked.
  capabilities?: Capabilities;
}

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
  details?: import("./models/modelCapabilities").ModelDetails;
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

export interface ToolCall {
  id: string;
  name: string;
  // JSON text, exactly as the model produced it.
  arguments: string;
  // Set to true, and saved, once the call was approved and is about to run.
  // After a crash it tells a call that began from one that never did. Never
  // sent to the model. Calls saved before this was recorded have none.
  started?: boolean;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  // On an assistant message: the id of the model that wrote it, for display.
  // Never sent to the model. Replies saved before this was recorded have none.
  model?: string;
  // Thinking tokens that Qwen-style models stream separately from the answer.
  reasoning?: string;
  // On a reply with signed thinking (Claude's): its content exactly as the
  // Messages API returned it, which is sent back instead of rebuilding the
  // turn. Claude only takes back thinking unchanged, block by block.
  blocks?: Anthropic.ContentBlockParam[];
  // Set on assistant messages that asked to run tools.
  toolCalls?: ToolCall[];
  // On an assistant message: what the model's note tools put under the reply
  // (an idea, something left for the user), shown in their own boxes. `kind` is
  // an id from NOTE_KINDS (replyNoteKinds.ts); `canDo` is set when the model
  // could do it itself with the user's approval (they get a button to say yes).
  // `done` is set when the user marked the action done; never sent to the model.
  // Never sent to the model as such; the call and its result are what the
  // history keeps.
  notes?: { kind: string; text: string; canDo?: boolean; done?: boolean }[];
  // Set on tool messages: which call this is the result of.
  toolCallId?: string;
  // Set on the result of a file change the user approved: the diff they saw,
  // with a few lines around each change. Never sent to the model.
  diff?: string;
  // Set on the messages of a plan step's turn: that step's id. They're sent to
  // the model like any other, but show under the step instead of in the chat.
  planStep?: string;
  // How long a step took and roughly how many tokens it used, for display.
  // On assistant messages it covers the thinking; on tool messages, the run.
  stats?: StepStats;
  // On the last message of a finished reply: how long the whole reply took,
  // from sending, and two speeds. `clientTps` is what reached the browser:
  // pieces streamed (about one token each) over the time they took to arrive,
  // across all rounds, leaving out waits for tools and first tokens.
  // `serverTps` is llama.cpp's own generation speed, for the last round. A big
  // gap means the server was slow to deliver, not the model to generate.
  took?: { ms: number; clientTps?: number; serverTps?: number };
  // Instructions sent to the model after this message's text, shown only on request:
  // the planning note on a message that gets a planning turn. It's saved with
  // the message, so every later request sends the same text and llama.cpp's
  // prompt cache keeps matching (see PLANNING_NOTE).
  note?: string;
  // On a user message: a chat update ("Chat update: …", see chatUpdate in
  // backend/tools/tools.ts), sent before `note` when it changed since the last one.
  // Saved for the same reason as `note`; shown only on request.
  update?: string;
  // On a user message sent while a plan ran: the step that saw it (counting
  // from 1), or notSeen if the plan ended before another step started. Shown
  // under the message; never sent to the model.
  seenByStep?: number;
  notSeen?: boolean;
  // On an assistant reply that was being written when the app stopped: kept on
  // screen as it stood, with a label, and never sent to the model.
  cutOff?: boolean;
  // On the messages of a side question: one asked while a plan ran, answered
  // apart from it (backend/sessions/aside.ts). They are in the chat, but no plan step
  // sees them; a chat turn after the plan does.
  aside?: boolean;
  // On the message that asks the model for a compaction summary, and on its
  // reply (see shared/state/compact.ts). The chat's history start points at the request.
  compaction?: boolean;
  // On a user message: the response it replies to (its text). Shown in the
  // chat, so the history keeps what was answered; never sent to the model,
  // which only gets the message's own text.
  replyTo?: { text: string };
  // On a user message: references to images uploaded to this session. The
  // base64 data is read per request and passed to the model; never saved
  // into the session. Only meaningful on user messages.
  images?: ImageRef[];
}

// The most of a response that is kept as a message's `replyTo`: the chat only
// shows a few lines of it, and a very long response would bloat the session.
export const MAX_REPLY_QUOTE = 2000;

export interface StepStats {
  ms: number;
  // Approximate: thinking counts streamed pieces (about one token each); a
  // tool result gets its share of the tokens the next turn had to read.
  tokens?: number;
}

// Converts the chat to the Messages API's shape. The system prompt goes in
// `system`. An assistant turn is its thinking, text and tool calls, in the
// order the model wrote them; its tool results go in the user turn after it.
// The API wants turns to alternate, so a user message after tool results
// joins their turn. A reply that kept its blocks is sent back as they were;
// others without their thinking, which only Claude's signed blocks carry.
// `images` maps image ids to base64 data (read per request, never saved).
export function toMessages(
  history: ChatMessage[],
  images?: Record<string, string>,
): { system?: string; messages: Anthropic.MessageParam[] } {
  let system: string | undefined;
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
      add("user", [{ type: "tool_result", tool_use_id: m.toolCallId ?? "", content: m.content }]);
    } else if (m.blocks?.length) {
      add("assistant", [...m.blocks]);
    } else {
      const blocks: Anthropic.ContentBlockParam[] = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const c of m.toolCalls ?? []) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: parseInput(c.arguments) });
      add("assistant", blocks);
    }
  }
  return { system, messages };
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

// What a connector is, and which API chat speaks to it (see Connector in
// backend/sessions/store.ts).
export type Kind = "llama" | "anthropic";
export type Api = "anthropic" | "openai";

export interface Connector {
  id: string;
  name: string;
  url: string;
  hasKey: boolean;
  kind: Kind;
  api: Api;
  // The model chat starts with on this server, when one was chosen.
  defaultModel?: string;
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

export type TestResult = { ok: true; models: number } | { ok: false; error: string };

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

async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(apiOrigin ? apiOrigin + path : path, {
    method,
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...sessionHeaders() },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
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
// Models with what each says it can do.
async function readModels(connectorId: string, data: any[]): Promise<Model[]> {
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
  // A llama.cpp model that is loaded can say more (does its template think),
  // asked once and kept; the others can't answer without being loaded.
  await Promise.all(
    models.map(async (m, i) => {
      if (m.status !== "loaded" || m.capabilities?.thinking !== undefined || data[i].capabilities) return;
      const caps = await getCapabilities(connectorId, m.id);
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
const known = new Map<string, Capabilities>();
const listed = new Map<string, Capabilities>();
const asking = new Map<string, Promise<Capabilities | undefined>>();
const missed = new Map<string, number>();
const MISS_MS = 15000;
export function getCapabilities(connectorId: string, model: string, kind?: Kind): Promise<Capabilities | undefined> {
  const key = `${connectorId}\n${model}`;
  const have = known.get(key);
  if (have) return Promise.resolve(have);
  const conn = connection(kind);
  const path = conn.capabilitiesPath(model);
  if (!path) return Promise.resolve(listed.get(key));
  if (Date.now() - (missed.get(key) ?? -Infinity) < MISS_MS) return Promise.resolve(listed.get(key));
  let pending = asking.get(key);
  if (!pending) {
    pending = call<unknown>("GET", `/api/c/${connectorId}${path}`)
      .then((answer) => {
        const caps = conn.fromAnswer(answer, listed.get(key));
        known.set(key, caps);
        return caps;
      })
      .catch(() => {
        missed.set(key, Date.now());
        return listed.get(key);
      })
      .finally(() => asking.delete(key));
    asking.set(key, pending);
  }
  return pending;
}
// For tests: forget what was learned.
export function forgetCapabilities() {
  known.clear();
  listed.clear();
  asking.clear();
  missed.clear();
}

// Model management endpoints (per-connector, at /api/c/<id>/models)
export function listModelsAdmin(connectorId: string): Promise<Model[]> {
  return call<{ data: any[] }>("GET", `/api/c/${connectorId}/models`).then((r) => readModels(connectorId, r.data));
}

/** Hugging Face's details for downloaded models, by id; an id with nothing to say is missing. */
export function getInstalledModelDetails(
  connectorId: string,
  ids: string[],
): Promise<Record<string, import("./models/modelCapabilities").ModelDetails>> {
  if (ids.length === 0) return Promise.resolve({});
  return call<{ details: Record<string, import("./models/modelCapabilities").ModelDetails> }>(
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
// think is llama.cpp's; effort is Claude's, left out for the model's default.
// Each connection kind decides which a model has (shared/connections).
export interface ModelSettings extends ModelOptions {
  think: boolean;
}
export const getModelSettings = () =>
  call<{ defaults: ModelSettings; models: Record<string, ModelSettings> }>("GET", "/api/model-settings");
// effort: null clears it, back to the model's default.
// connectorId says which connection the model is on, so the server checks the
// change against what that kind (and that model) takes.
export const updateModelSettings = (
  model: string,
  changes: Partial<Omit<ModelSettings, "effort">> & { effort?: Effort | null },
  connectorId?: string,
) => call<ModelSettings>("PATCH", "/api/model-settings", { model, ...(connectorId ? { connectorId } : {}), ...changes });

// Chat display preferences, saved with the rest of the settings.
export interface Preferences {
  showContextMeter: boolean;
  renderMarkdown: boolean;
  freshPlanSteps: boolean;
  showModelName: boolean;
  sendThinkingBack: boolean;
  thinkAllSteps: boolean;
  // Absent means the user chose nothing; the llama connector then uses its
  // default (medium where the model lists it) when it builds a request. The
  // default is not saved here. Send "" to go back to that.
  reasoningEffort?: string;
}
export const getPreferences = () => call<Preferences>("GET", "/api/preferences");
export const updatePreferences = (changes: Partial<Preferences>) => call<Preferences>("PATCH", "/api/preferences", changes);

// Switches for features still being tried (Settings → Models, "Experimental"),
// each off until turned on (the type is in shared/connections/types.ts). A key
// this version doesn't know is ignored.
export const getExperiments = () => call<Experiments>("GET", "/api/experiments");
export const updateExperiments = (changes: Partial<Experiments>) => call<Experiments>("PATCH", "/api/experiments", changes);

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
// Skills: folders of instructions the model can open (read-only here).
export interface SkillList {
  skills: { name: string; description: string }[];
  problems: { file: string; message: string }[];
  // Where skills are looked for.
  folder: string;
  folders?: string[];
}
export const getSkills = () => call<SkillList>("GET", "/api/skills");
export const getPersonas = () => call<PersonaList>("GET", "/api/personas");
export const setDefaultPersona = (name: string) => call<{ defaultPersona: string }>("PUT", "/api/personas/default", { name });

// An image that was uploaded to a session: a reference to a file on disk.
// The base64 data is never saved into the session; it is read per request and
// passed to the model API, then discarded.
export interface ImageRef {
  id: string;
  mediaType: string;
}

// A file or folder that can be attached to a chat, as the server resolved it.
export interface AttachmentTarget {
  path: string;
  kind: "file" | "folder";
}

// A folder or file the user chose to answer a prompt. `asWorkingDir`: the user
// ticked "Make it the working directory", so a folder is set as the chat's
// working directory instead of being attached.
export type Picked = AttachmentTarget & { asWorkingDir?: boolean };

// A path the model asked for outside the chat's attachments. kind is null
// when nothing exists there, so the user can point to the right one instead.
export interface AccessRequest {
  path: string;
  kind: AttachmentTarget["kind"] | null;
}

// A file or folder attached to one chat. Only the disk tools in that chat can
// read it; the server re-checks every path on each call.
export interface Attachment extends AttachmentTarget {
  // "manual": attached with the paperclip. "request": the model asked for it
  // and the user allowed it.
  source: "manual" | "request";
}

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
// The dangerous-commands setting as the server keeps it (backend/tools/dangerousSetting.ts).
// Send only the fields that changed; the server answers with the whole setting or a plain error.
export type DangerousSetting = { enabled: boolean; off: string[]; custom: { id: string; label: string; pattern: string }[] };
export const getDangerousCommands = () => call<DangerousSetting>("GET", "/api/dangerous-commands");
export const updateDangerousCommands = (patch: Partial<DangerousSetting>) =>
  call<DangerousSetting>("PUT", "/api/dangerous-commands", patch);
export const getTools = () => call<{ enabled: boolean; groups: ToolGroup[] }>("GET", "/api/tools");
export const setToolsEnabled = (enabled: boolean) => call("PUT", "/api/tools", { enabled });
export const setToolEnabled = (name: string, enabled: boolean) => call("PUT", `/api/tools/${name}`, { enabled });

// The definitions and system prompt are the same in every chat; see
// toolsSystemPrompt in backend/tools/tools.ts.
// The project's instructions file as the system prompt has it.
export interface ProjectInstructionsFixed {
  file: string;
  text: string;
}

export interface ToolContext {
  // Definitions of every tool, for the model, including ones that are off.
  definitions: unknown[];
  // Guidance for the tools, to send as the system message.
  systemPrompt: string | null;
  // The tools that are on.
  offered: string[];
  // The name of the persona the prompt was built for: the one asked for, or the
  // default when none was. Missing from a server that predates personas.
  persona?: string;
  // The persona text the prompt was built with. The chat fixes it at its first reply.
  personaText?: string;
  // The project's instructions the prompt was built with (null: none). The
  // chat fixes it at its first reply. Missing from an older server.
  projectInstructions?: ProjectInstructionsFixed | null;
  // What's attached and what's off, for a ChatMessage's `update`.
  update: string;
  // The working directory's check command, by folder; empty if it has none.
  checkCommands: Record<string, string>;
}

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
}
export const getUsage = (sessionId?: string) =>
  call<UsageReport>("GET", `/api/usage${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}`);
export const pairDevice = (token: string) => call<{ ok: true; name: string }>("POST", "/api/pair", { token });
// The short code a person types in on the other device names the same pairing as the token.
export const pairByCode = (code: string) => call<{ ok: true; name: string }>("POST", "/api/pair", { code });

// The pending pairing: a device that isn't signed in yet makes its own code
// and shows it as a QR; a device already signed in scans it. The code is not
// a secret (the scanner's cookie is what authorizes), so making one is open
// to anyone and the status is readable without a cookie.
export const createPendingPairing = () => call<{ id: string; expiresAt: number }>("POST", "/api/phone/pairing");
export const pairingStatus = (id: string) =>
  call<{ status: "pending" | "used" | "expired"; usedAt?: number }>("GET", `/api/phone/pairing/status?id=${encodeURIComponent(id)}`);
// The scan: a device already signed in (its cookie) opens the QR. It signs
// that device in and uses up the pending code.
export const pairByScan = (id: string) => call<{ ok: true; name: string }>("POST", "/api/phone/pairing/scan", { id });

// Something a tool wants to do that the user approves first: a change to a
// file, a shell command, or a git worktree being removed (making one needs no
// approval).
// An entry of the dangerous-commands list that a command matched (see dangerousCommands.ts).
export type DangerousMatch = { id: string; label: string; description: string };

export type Approval =
  | {
      type: "change";
      path: string;
      action: "create" | "overwrite" | "edit";
      // Unified diff hunks.
      diff: string;
      // Why the model needs this, in its own words (may be missing).
      reason?: string;
    }
  // readOnly: the model's own claim that the command only looks (absent when it said nothing).
  // dangerous: set only by the server, never by a tool or the model. The entries of the
  // dangerous-commands list this command matches; present means "always asks", and the
  // session-wide approval is not offered. The page only draws it.
  | { type: "command"; command: string; cwd: string; reason?: string; readOnly?: boolean; dangerous?: DangerousMatch[] }
  | { type: "worktree"; action: "remove"; repo: string; branch: string; path: string; reason?: string }
  // inspect_page on a host other than this computer.
  | { type: "page"; url: string; host: string; reason?: string };

// Text for the model, a path outside the attachments that the user must allow
// before the call can run, or something the user must approve.
// needsLocation: the model asked (locate_path) for a file or folder the user
// named without a path; the user picks it.
export type ToolOutcome =
  | { result: string }
  | { needsAccess: AccessRequest }
  | { needsLocation: { description: string; kind: AttachmentTarget["kind"]; canSetWorkingDir?: boolean } }
  | { needsApproval: Approval };

export interface ToolCallContext {
  // The chat the call is for; the server tracks which files it has read.
  chatId: string;
  // The folder relative paths and commands start in; null is none.
  workingDir: string | null;
  // The extra files and folders; the working directory is not one of them.
  attachments: string[];
  // What the user allowed; the server goes ahead only if the call would
  // still do exactly that.
  approved?: Approval;
  // The session's open todos, for list_todos and complete_todo (the server
  // can't see the session; see backend/work/todos.ts).
  todos?: { id: string; summary: string }[];
  // The connector and model the reply runs on, for a tool that has to ask a model
  // (summarize_thread; see backend/work/threads.ts).
  connectorId?: string;
  model?: string;
}
// The signal cuts the call short (Force stop): the server then stops what the
// tool started, such as a running command (see /api/tools/call).
export const runTool = (c: ToolCall, context: ToolCallContext, signal?: AbortSignal) =>
  call<ToolOutcome>("POST", "/api/tools/call", { name: c.name, arguments: c.arguments, ...context }, signal);

// A saved chat: everything needed to reopen it where it was left.
// What the user chose to approve for the rest of a session without being asked
// again (see shared/state/autoApprove.ts). Missing or empty: everything asks.
export interface AutoApprove {
  // Every file change.
  changes?: boolean;
  // Every command.
  commands?: boolean;
}

export type AutoKind = keyof AutoApprove;

// A working or attached folder the server found gone or unreadable (see backend/sessions/folderProblems.ts).
export interface FolderProblem {
  item: "workingDir" | "attachments";
  path: string;
  why: "missing" | "not a folder" | "can't be read";
}

export interface Session {
  id: string;
  title: string;
  model: string;
  // The connection this chat talks to (a Connector's id). Chats saved before
  // connections were chosen per chat don't have it; chat then uses the
  // last-used connection. A saved id may name a connection since deleted.
  connectorId?: string;
  messages: ChatMessage[];
  // Text typed but not sent yet, kept on the server so any device can pick it
  // up. Only a session with no messages holds one. Missing: none (""); older
  // chats don't have it.
  draft?: string;
  contextStart: number;
  // The extra files and folders the model may read. The working directory is
  // not one of them: it is `workingDir`.
  attachments: Attachment[];
  // The folder relative paths and commands start in: part of the chat's
  // environment, not an attachment. null is none. A chat saved before this
  // field has it undefined; the server converts it when it reads the chat
  // (see convertWorkingDir in backend/sessions/sessionFile.ts).
  workingDir?: string | null;
  usage: Usage | null;
  // Failure of the last reply; see Chat.tsx. Older saved chats don't have it.
  failed: string | null;
  // Why the last run was cut short (see shared/state/runEnd.ts), saved apart from
  // `failed` so a reload or another device shows the same line. Older chats don't have it.
  endedBy?: EndKind | null;
  // The task's steps from update_plan; see Plan.tsx. Older saved chats don't have it.
  plan: PlanStep[] | null;
  // A change to the plan the model suggested outside planning and runs,
  // waiting for the user to accept it. Older saved chats don't have it.
  planProposal?: PlanStep[] | null;
  // Context the model wrote alongside the plan (e.g. requirements, notes),
  // kept when the plan is approved and moved into pastPlans when archived.
  planContext?: string | null;
  // One short sentence the model wrote about what the plan does, shown at the
  // top of the plan card; archived with the plan. Older saved chats don't have it.
  planSummary?: string | null;
  // Where `plan` shows: the id of the update_plan call that wrote it, or
  // "at:N", after the chat's first N messages: a clone, a plan from a chat
  // saved before this field, or one whose turn was compacted away ("at:0").
  planAnchor?: string | null;
  // Names the plan, so a thread note in another session can point at it (see
  // PlanThread). Set when the plan moves into a thread; a plan written in a
  // chat has none. Archived with the plan (PastPlan), and gone from here then.
  planId?: string | null;
  // Finished plans, each left where it was written when a new one came.
  pastPlans?: PastPlan[];
  // The working directory the system prompt names, fixed at the session's
  // first message so the system prompt never changes (see Chat.tsx). Missing
  // until then, and in older chats.
  promptDir?: string | null;
  // The persona's name (see backend/prompt/personas.ts), never a copy of its text.
  // Chosen on the empty chat, or set from the default at the first reply, and
  // fixed once the first message is sent (see shared/state/persona.ts). Missing until
  // then, and in older chats, which use the default.
  persona?: string;
  // Where the cut of old tool results stood after the last turn, and when the
  // chat's last request went out (shared/state/toolResults.ts). Missing until a chat
  // is long; a Clear context starts it afresh.
  toolResultCut?: CutState;
  // The persona's text as the system prompt has it: fixed at the first reply
  // and again after Clear context, like promptDir, so editing the file never
  // changes a running chat's prompt. Missing until then.
  personaText?: string;
  // The project's instructions as the prompt has them, fixed like personaText:
  // null once fixed with no file; missing until the first reply.
  projectInstructions?: ProjectInstructionsFixed | null;
  // The name the model gave the session on its first reply (if any).
  // The user can override it with a rename. Displayed title is userName,
  // else modelName, else title (first message). Never overwritten by save.
  modelName?: string | null;
  userName?: string | null;
  // The group the sessions panel lists this session under (top-level sessions;
  // a nested one follows its parent). Set by the user; the server owns it, so a
  // save never changes it. Null or missing: not in a group.
  group?: string | null;
  // Things to come back to, from add_todo; see shared/agent/todos.ts. Older saved chats don't have it.
  todos?: Todo[];
  // The session this one is nested under (its direct parent). The panel shows
  // one level only: see buildSessionTree in sessionTree.ts. Older saved chats don't have it.
  parentId?: string | null;
  // Plans this session moved into their own nested sessions, each shown as a
  // note where the plan was. Older saved chats don't have it.
  threads?: PlanThread[];
  // Approvals given for the rest of this session (see AutoApprove).
  autoApprove?: AutoApprove;
  // The title until the model names the session (e.g. a plan's summary for a
  // thread's first message). Older saved chats don't have it.
  titleHint?: string | null;
  // The plan came from the parent session and has not run yet: Run runs it
  // here instead of moving it again. Cleared when the run starts.
  planMovedIn?: boolean;
  // How many times the server has written this session. Only the server sets
  // it: it is read with the session, and saveSession sends back the one this
  // page loaded (see knownRevision). Older saved chats don't have it.
  revision?: number;
  // The server's record of a plan running in this session now. Read only: a
  // save never sends it. Missing when nothing runs.
  run?: { status: string; startedAt: number };
  // Who holds the floor, while a run is live (read only, like `run`).
  holder?: { port: number; mine: boolean };
  // What the server lets the page offer for this chat (read only). Missing from
  // an older server: then nothing is offered.
  actions?: string[];
  // Folders of the chat that are gone or can't be read, as the server found
  // them (read only). Missing from an older server: then nothing is said.
  folderProblems?: FolderProblem[];
  // Messages sent while a reply was running, waiting to be sent in order (at
  // most MAX_QUEUE). The server owns them, like the names: a save never changes
  // them, and a nested session starts with none. Older saved chats don't have it.
  queue?: QueuedMessage[];
  // The queue is waiting for the user: the reply before it was stopped or failed,
  // or the server restarted. Nothing in it is sent until Send next or Clear queue.
  queuePaused?: boolean;
}

// The most messages one session's queue holds.
export const MAX_QUEUE = 10;

// A message waiting in a session's queue, with what it needs to be sent later
// the way it was typed: the connection, model and switches the page had then.
export interface QueuedMessage {
  id: string;
  text: string;
  options: {
    connectorId?: string;
    model: string;
    toolsOn: boolean;
    // The model's settings when it was typed (see shared/connections).
    modelOptions: ModelOptions;
    planning?: boolean;
  };
  images?: ImageRef[];
  // The message this one answers, if it was sent as a reply to one.
  replyTo?: string;
  // When it was queued (ms since 1970).
  queuedAt: number;
}

// A plan that runs in its own nested session; see planThread.ts.
export interface PlanThread {
  // The nested session the plan runs in.
  sessionId: string;
  // The plan's summary at the time it moved (or its first step).
  summary: string;
  // Where the note shows: the plan's anchor in the parent (see planAnchor).
  anchor: string | null;
  // The plan the note is about, inside that session (its planId). Today a
  // thread holds one plan; this lets a thread hold several later, with each
  // note pointing at its own. Missing on notes made before it.
  planId?: string;
  // How the thread's last run ended, written by the server when the run ends
  // (see backend/work/threadReport.ts). Missing until a run has ended, and on notes
  // made before it; then the note works it out from the thread's saved plan.
  status?: ThreadOutcome;
  // What the model that ran the plan said about it, one or two sentences, and
  // when. Missing until it has written one (or while the next run is going).
  report?: { text: string; at: number };
}

// How a thread's run ended: every step done, every step done but files in the
// thread's worktree not committed, a step failed, or none of these. Notes saved
// before "uncommitted" existed keep "failed" for that case.
export type ThreadOutcome = "done" | "uncommitted" | "failed" | "unfinished";

export interface Todo {
  id: string;
  // One line the model wrote (under 80 characters).
  summary: string;
  // The detail, in the user's words; may be empty.
  description: string;
  // The model's notes from when it was added: what a new thread needs from
  // the conversation. May be empty.
  context: string;
  status: "open" | "done";
  createdAt: number;
}

export interface PastPlan {
  steps: PlanStep[];
  anchor: string | null;
  // Context the model wrote alongside this plan, kept when archived.
  context?: string | null;
  // The plan's one-sentence summary, kept when archived.
  summary?: string | null;
  // The plan's id (Session.planId), kept when archived, so a note can still find it.
  planId?: string;
}

// One step of a plan. The model writes the text and a summary; chat sets the
// status as it runs and checks each step.
export interface PlanStep {
  // Stays the same when the step is edited or rerun; its messages carry it.
  id: string;
  // The instruction for the model.
  text: string;
  // A short to-do line for the user (at most 80 characters). Plans from
  // before summaries don't have it; see stepLine in agent/plan.ts.
  summary?: string;
  // "disputed": the check said it isn't done, the model showed it is (see
  // Plan.tsx, weighDispute), and the user decides.
  // "waiting": the step is blocked and the model asked the user a question
  // (the note); the user's answer goes in `answer` and the step reruns.
  status: "pending" | "running" | "done" | "failed" | "disputed" | "waiting";
  // Why a check failed or the step stopped, shown under the step. While
  // waiting, it is the question.
  note?: string;
  // The user's answer to a waiting step's question, and the question it
  // answers. stepPrompt passes both on when the step reruns.
  answer?: string;
  asked?: string;
  // An earlier step was rerun after this one was done, so it may be out of date.
  stale?: boolean;
  // How long the step took, from its "Do step" message until its check finished,
  // the retry included. Rerunning a step replaces its time.
  ms?: number;
}

// One row in the sessions panel.
export interface SessionSummary {
  id: string;
  title: string;
  updatedAt: number;
  modelName?: string | null;
  userName?: string | null;
  group?: string | null;
  // The start of the unsent text of a session with no messages yet; non-empty
  // means the list shows it as a draft. Null or missing: a normal chat.
  draft?: string | null;
  // The session's open todos, without descriptions; see openTodoList in backend/sessions/sessions.ts.
  todos?: { id: string; summary: string }[];
  // The session this one is nested under (its direct parent, any session). The
  // panel shows one level only; see buildSessionTree in sessionTree.ts. Null,
  // missing, or a parent that no longer exists: top level.
  parentId?: string | null;
}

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
// Where the session's work lives: one row per worktree in its folder, from git.
export interface WorktreeStatus {
  name: string;
  branch: string | null;
  uncommitted: number;
  unmerged: number | null;
  base: string | null;
  lastCommit?: string | null;
  merged?: boolean;
}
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

export interface Usage {
  // Everything now in the model's context: prompt, tools, history and reply.
  contextTokens: number;
  // Generation speed, when the server reports it.
  tokensPerSecond?: number;
  // Tokens the server read fresh this turn (not from its cache): roughly what
  // was added since the previous turn, e.g. tool results.
  promptTokens?: number;
  // What this one reply consumed, for usage tracking. Input is the fresh
  // prompt tokens (cache hits are counted apart). Each is left out when the
  // provider didn't report it.
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  // Old tool results left out of this request (shared/state/toolResults.ts): how many,
  // and the tokens that saved (Anthropic's own count on Claude, an estimate on
  // llama.cpp). Left out when nothing was.
  clearedResults?: number;
  clearedTokens?: number;
  // The reply's tool calls that asked again for a result that was left out.
  rereads?: number;
  // What this request was made of, in estimated tokens per bucket
  // (contextBuckets.ts). Set by streamChat; the reply loop stores it.
  buckets?: Buckets;
  // How much the estimates were scaled so the rows add up to the real prompt
  // (contextTokens minus outputTokens); left out when there was no basis.
  scale?: number;
  // Whether the request carried tool definitions. When it didn't, the tools
  // row is an earlier figure, kept as it was.
  toolsInRequest?: boolean;
}

export interface StreamDelta {
  content?: string;
  reasoning?: string;
}

export interface ChatRequest {
  connectorId: string;
  model: string;
  messages: ChatMessage[];
  // The model's settings the message carries, and why this request is made:
  // the connection kind's module turns them into request fields (see
  // shared/connections). A background call has no settings.
  options?: ModelOptions;
  purpose: Purpose;
  tools?: unknown[];
  // The connector's kind and API; "llama" and "anthropic" when left out.
  kind?: Kind;
  api?: Api;
  // Image id → base64 data. Read per request from the server; never saved
  // into the session. Only meaningful on user messages.
  images?: Record<string, string>;
  // How many of the oldest tool results this turn leaves out, decided once
  // per turn from what the chat saved (turnCount in shared/state/toolResults.ts). Left
  // out, the request decides from its history alone.
  clearCount?: number;
  // Send earlier assistant turns' thinking back (Settings → Chat). Off when
  // left out. Only a reply sets it, never a background call; the connector
  // still has to say its template keeps thinking.
  sendThinkingBack?: boolean;
  // Keep thinking on in every request of a reply (Settings → Llama). Off when
  // left out; only a reply sets it, and only the llama connector reads it.
  thinkAllSteps?: boolean;
  // The level the user saved (Settings → Llama). Left out means the user chose
  // nothing, and the llama connector then applies its own default (medium
  // where the model lists it); the page never fills the default in. Only a
  // reply sets it, and only the llama connector reads it (and only a level its
  // template lists).
  reasoningEffort?: string;
  // The tools figure (tokens) of the last request that carried tool
  // definitions, kept when this one carries none.
  toolsTokens?: number;
}

export interface ChatReply {
  // Whole, with arguments as the JSON text the model wrote.
  toolCalls: ToolCall[];
  usage?: Usage;
  // The reply's content as returned, when it has signed thinking, for the
  // message to keep (see ChatMessage). Only Claude signs its thinking.
  blocks?: Anthropic.ContentBlockParam[];
}

// Streams one reply, calling onDelta for each piece of text or thinking, in
// the connector's API. A tool call without a result would make the server
// reject the request, so those are closed first.
export async function streamChat(req: ChatRequest, onDelta: (d: StreamDelta) => void, signal: AbortSignal): Promise<ChatReply> {
  // A reply cut off by a stop of the app stays in the chat but is not sent:
  // the model writes the whole reply again.
  let repaired = { ...req, messages: closeOpenToolCalls(req.messages.filter((m) => !m.cutOff)) };
  // Old tool results aren't sent again (toolResults.ts): left out here, or by
  // the server where it does that itself. The saved chat keeps them.
  const here = connection(req.kind).clearsToolResultsHere;
  const count = requestCount(repaired.messages, req.clearCount);
  const cleared = clearedBy(repaired.messages, count, { skipSmall: here });
  if (here) repaired = { ...repaired, messages: clearOldToolResults(repaired.messages, count) };
  const keep = count > 0 ? resultCount(repaired.messages) - count : undefined;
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
  // What is really sent, counted in buckets (contextBuckets.ts) before the
  // wire reshapes it. A request without tool definitions (a turn's last one)
  // keeps the tools figure the caller passes from the one before.
  const conn = connection(req.kind);
  const buckets = countRequest(repaired.messages, repaired.tools, repaired.toolsTokens, conn);
  const results = toolResultSizes(sizedMessages(repaired.messages, conn));
  const reply = await conn.wire(repaired.api).stream(repaired, onDelta, signal, { keepToolResults: keep });
  return withClearing(reply, cleared, here, buckets, results, conn, { toolsInRequest: !!repaired.tools?.length, toolsFromBefore: repaired.toolsTokens !== undefined });
}

// The request's messages without the system ones, each with the size its
// connection sends it at (a user message with its update and note).
function sizedMessages(messages: ChatMessage[], conn: Connection) {
  return messages
    .filter((m) => m.role !== "system")
    .map((m) => (m.role === "user" ? { ...m, content: [m.content, m.update, m.note].filter(Boolean).join("\n\n") } : m))
    .map((m) => ({ ...m, sentChars: conn.sentChars(m) }));
}

// The buckets of a request's final messages. System messages are the system
// bucket; a user message is sent with its update and note, so they count too.
// Each message's size is what the connection says it sends (sentChars).
export function countRequest(messages: ChatMessage[], tools: unknown[] | undefined, previousTools: number | undefined, conn: Connection): Buckets {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const buckets = countBuckets(system, tools, sizedMessages(messages, conn));
  return tools?.length || previousTools === undefined ? buckets : { ...buckets, tools: previousTools };
}

// The reply's usage with what leaving old results out did (see Usage), and the
// buckets with the connection's own clearing taken off. On Claude Anthropic's
// own counts win when it reported them.
function withClearing(reply: ChatReply, cleared: Cleared, here: boolean, buckets: Buckets, sizes: ToolResultSize[], conn: Connection, tools: { toolsInRequest: boolean; toolsFromBefore: boolean }): ChatReply {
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
  prefs?: VendorPreferences,
) {
  const conn = connection(kind);
  const caps = conn.needsCapabilities ? await getCapabilities(connectorId, model, kind) : undefined;
  return { fields: conn.fields(options, purpose, caps, keepToolResults, prefs), headers: conn.headers(caps, options) };
}
