// Routes for the model servers ("connectors": llama servers and Anthropic's
// API) and the proxy that forwards the browser's API calls to them. The
// browser sees whether a key is set, never the key itself.

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { HttpError, type Route, readBody, readJson, sendJson } from "../api/http.ts";
import { auditedFetch } from "../io/fetch.ts";
import { type Api, type Connector, type Kind, type Store, load, save } from "../sessions/store.ts";
import { REQUEST_ID_HEADER } from "../../shared/connections/tap.ts";
import { isBasaltHealth } from "../../shared/connections/basalt.ts";
import { track } from "../platform/upstreamLog.ts";
import { currentCause } from "../platform/auditContext.ts";
import { type WireRecorder, chunkTap, recordRequest, requestModel } from "../platform/wireRecording.ts";

const ANTHROPIC_URL = "https://api.anthropic.com";

export const kindOf = (c: { kind?: Kind }): Kind => c.kind ?? "llama";
// Anthropic's API speaks only its own.
export const apiOf = (c: { kind?: Kind; api?: Api }): Api => (kindOf(c) === "anthropic" ? "anthropic" : (c.api ?? "anthropic"));
const publicView = (c: Connector) => ({
  id: c.id,
  name: c.name,
  url: c.url,
  hasKey: !!c.apiKey,
  kind: kindOf(c),
  api: apiOf(c),
  defaultModel: c.defaultModel,
});

function readApi(raw: unknown): Api {
  if (raw === undefined || raw === "anthropic" || raw === "openai") return raw ?? "anthropic";
  throw new HttpError(400, 'api must be "anthropic" or "openai"');
}

function readKind(raw: unknown): Kind {
  if (raw === undefined || raw === "llama" || raw === "anthropic" || raw === "basalt") return raw ?? "llama";
  throw new HttpError(400, 'kind must be "llama", "anthropic" or "basalt"');
}

// Anthropic's API is always at the same place; a llama server is wherever
// the user says.
const urlFor = (kind: Kind, raw: unknown) => (kind === "anthropic" ? ANTHROPIC_URL : normalizeUrl(raw));

// Accepts what people paste, e.g. "http://host:9931/v1/", and stores the root.
function normalizeUrl(raw: unknown): string {
  let u: URL;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    throw new HttpError(400, "Enter a full URL, like http://192.168.1.20:8080");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new HttpError(400, "URL must start with http:// or https://");
  return `${u.origin}${u.pathname}`.replace(/\/+$/, "").replace(/\/v1$/, "");
}

// Node's fetch reports network failures as codes on e.cause.
const NETWORK_ERRORS: Record<string, string> = {
  UND_ERR_CONNECT_TIMEOUT: "connection timed out",
  ECONNREFUSED: "connection refused (is the server running on that port?)",
  ENOTFOUND: "host not found",
  EAI_AGAIN: "host not found",
  EHOSTUNREACH: "host unreachable",
  ECONNRESET: "connection reset",
};
const describeNetworkError = (e: any) => NETWORK_ERRORS[e.cause?.code] ?? e.cause?.code ?? e.message;

// A llama server's key is its own (--api-key), which it takes as a bearer
// token whichever chat API is used. Anthropic's API takes x-api-key and
// needs a version; the SDK sends one, plain fetches like the model list don't.
function authHeaders(apiKey: string, kind: Kind): Record<string, string> {
  if (kind === "anthropic") return { "anthropic-version": "2023-06-01", ...(apiKey ? { "x-api-key": apiKey } : {}) };
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

// One JSON call to a connector's server with its stored key, for the exact
// context count (contextCount.ts). The key is added here and never returned.
// Any failure (network, a status that is not 2xx, a body that isn't JSON) is
// an answer of undefined: the count is then unavailable, never an error.
export async function callConnector(c: Connector, path: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  try {
    const res = await auditedFetch(
      `${c.url}${path}`,
      { method: "POST", headers: { ...headers, ...authHeaders(c.apiKey, kindOf(c)) }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) },
      { why: "context.count" },
    );
    if (!res.ok) return undefined;
    return await res.json();
  } catch {
    return undefined;
  }
}

// The server's answer to GET /health, read for its vendor claim only: basalt
// answers {"service": "basalt", ...} (the basalt module decides what that
// means, via isBasaltHealth); a plain llama.cpp server's health answer has no
// such field, so it reads as "llama". Anything else — Anthropic (no local
// server to ask), a health that is unreachable, answers a status that isn't
// 2xx or a body that isn't JSON — says nothing: undefined, never a guess.
// Best effort by design: the health read never fails the connection test.
async function healthSays(url: string, apiKey: string, kind: Kind): Promise<"llama" | "basalt" | undefined> {
  if (kind === "anthropic") return undefined;
  try {
    const res = await auditedFetch(`${url}/health`, { headers: authHeaders(apiKey, kind), signal: AbortSignal.timeout(5000) }, { why: "model.health" });
    if (!res.ok) return undefined;
    try {
      return isBasaltHealth(await res.json()) ? "basalt" : "llama";
    } catch {
      return undefined;
    }
  } catch {
    return undefined;
  }
}

async function probe(url: string, apiKey: string, kind: Kind) {
  try {
    const res = await auditedFetch(`${url}/v1/models`, { headers: authHeaders(apiKey, kind), signal: AbortSignal.timeout(5000) }, { why: "model.probe" });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: apiKey ? "The server rejected the API key" : "The server needs an API key" };
    }
    if (!res.ok) return { ok: false, error: `Server answered ${res.status} ${res.statusText}` };
    const body = await res.json();
    // What the server's own health answer says about which engine it is, so
    // the add/edit form can offer a kind switch when the two disagree.
    const serverKind = await healthSays(url, apiKey, kind);
    return { ok: true, models: Array.isArray(body.data) ? body.data.length : 0, ...(serverKind && { serverKind }) };
  } catch (e: any) {
    return { ok: false, error: e.name === "TimeoutError" ? "No answer within 5 seconds" : `Can't reach server: ${describeNetworkError(e)}` };
  }
}

function find(store: Store, id: string): Connector {
  const c = store.connectors.find((c) => c.id === id);
  if (!c) throw new HttpError(404, "No such connector");
  return c;
}

function nameOrHost(raw: unknown, url: string): string {
  return String(raw ?? "").trim() || new URL(url).host;
}

// Forwards /api/c/<id>/v1/... to that connector, streaming the reply so
// chat tokens arrive as they're generated.
async function proxy(req: IncomingMessage, res: ServerResponse, id: string, rest: string) {
  const store = await load();
  const c = find(store, id);
  const controller = new AbortController();
  // Closing the browser request (the Stop button) cancels generation upstream.
  res.on("close", () => controller.abort());

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const tracked = track(req, res, c.name, rest, kindOf(c));
  // A model request (one with a body) is recorded when the Dev switch is on,
  // read for each request (wireRecording.ts). Off: none of this runs.
  let rec: WireRecorder | undefined;
  const settle = () => void rec?.end(tracked.outcome());
  let upstream: Response;
  try {
    const payload = hasBody ? new Uint8Array(await readBody(req)) : undefined;
    // The log reads what the request asked for (a stream's thinking blocks mean
    // different things by it), see upstreamLog.ts.
    if (payload) tracked.sent(payload);
    const headers: Record<string, string> = {
      ...authHeaders(c.apiKey, kindOf(c)),
      ...(req.headers["content-type"] ? { "Content-Type": req.headers["content-type"] } : {}),
      ...(typeof req.headers["anthropic-version"] === "string" && { "anthropic-version": req.headers["anthropic-version"] }),
      ...(typeof req.headers["anthropic-beta"] === "string" && { "anthropic-beta": req.headers["anthropic-beta"] }),
    };
    if (payload && store.preferences.recordWire) {
      // The headers as sent: the recording keeps only its allow-list, so the
      // key in them is dropped there and only counted.
      rec = recordRequest({
        id: tracked.id,
        chat: currentCause().session,
        connector: c.name,
        method: req.method ?? "POST",
        path: rest,
        model: requestModel(rest, payload),
        requestHeaders: headers,
        requestBody: payload,
      });
    }
    upstream = await auditedFetch(`${c.url}${rest}`, { method: req.method, headers, body: payload, signal: controller.signal }, { why: "model.proxy" });
  } catch (e: any) {
    tracked.failed(e);
    settle();
    throw new HttpError(502, `Can't reach ${c.name}: ${describeNetworkError(e)}`);
  }
  tracked.answered(upstream.status);
  rec?.response(upstream.status, upstream.headers);
  res.statusCode = upstream.status;
  for (const h of ["content-type", "cache-control"]) {
    const v = upstream.headers.get(h);
    if (v) res.setHeader(h, v);
  }
  // A model reply says which log line is its own (upstreamLog.ts).
  if (hasBody) res.setHeader(REQUEST_ID_HEADER, tracked.id);
  if (!upstream.body) {
    res.end();
    tracked.end();
    return settle();
  }
  // Rejects when the browser aborts mid-stream or the model server's connection
  // breaks; the reply can't say so any more, so the log does (upstreamLog.ts).
  const body = Readable.fromWeb(upstream.body as any);
  tracked.watch(body);
  await (rec ? pipeline(body, tracked.counter, chunkTap(rec), res) : pipeline(body, tracked.counter, res)).then(
    () => tracked.end(),
    (e) => tracked.end(e),
  );
  settle();
}

// Handles /api/c/* and /api/connectors/*; returns false for anything else.
export async function connectorRoutes({ req, res, parts, method, search }: Route): Promise<boolean> {
  if (parts[0] === "c" && parts[1] && parts[2] === "v1") {
    await proxy(req, res, parts[1], `/${parts.slice(2).join("/")}${search}`);
    return true;
  }

  // A llama server's /props: what a model takes and whether its template
  // thinks (shared/connections/llama.ts). Read-only, so only GET goes through;
  // the key is added as for any proxied call. In router mode ?model= picks the
  // model, and the page adds autoload=false so asking never loads one.
  if (parts[0] === "c" && parts[1] && parts[2] === "props" && parts.length === 3 && method === "GET") {
    await proxy(req, res, parts[1], `/props${search}`);
    return true;
  }

  if (parts[0] !== "connectors") return false;

  if (parts.length === 1 && method === "GET") {
    const store = await load();
    sendJson(res, 200, { connectors: store.connectors.map(publicView) });
    return true;
  }

  if (parts.length === 1 && method === "POST") {
    const body = await readJson(req);
    const kind = readKind(body.kind);
    const url = urlFor(kind, body.url);
    const apiKey = String(body.apiKey ?? "").trim();
    if (kind === "anthropic" && !apiKey) throw new HttpError(400, "Anthropic's API needs an API key");
    const c: Connector = {
      id: randomUUID(),
      name: String(body.name ?? "").trim() || (kind === "anthropic" ? "Anthropic" : new URL(url).host),
      url,
      apiKey,
      kind,
      ...(kind === "llama" && { api: readApi(body.api) }),
    };
    const store = await load();
    store.connectors.push(c);
    await save(store);
    sendJson(res, 201, publicView(c));
    return true;
  }

  // Tests saved settings ({id}), unsaved ones ({url, apiKey}), or an edit in
  // progress ({id, url}) where a blank key means "keep the saved one" and
  // clearKey means "try without one".
  if (parts[1] === "test" && method === "POST") {
    const body = await readJson(req);
    const saved = body.id ? find(await load(), body.id) : undefined;
    const kind = saved ? kindOf(saved) : readKind(body.kind);
    const url = kind === "anthropic" ? ANTHROPIC_URL : body.url !== undefined ? normalizeUrl(body.url) : saved?.url;
    if (!url) throw new HttpError(400, "Missing url");
    const apiKey = body.clearKey ? "" : String(body.apiKey ?? "").trim() || saved?.apiKey || "";
    sendJson(res, 200, await probe(url, apiKey, kind));
    return true;
  }

  if (parts.length === 2 && method === "PUT") {
    const body = await readJson(req);
    const store = await load();
    const c = find(store, parts[1]);
    // The kind changes only when the request carries a new one: the add/edit
    // form sends it after the user confirmed the switch the server's health
    // answer offered. Nothing changes a kind by itself.
    const kind = body.kind === undefined ? kindOf(c) : readKind(body.kind);
    c.kind = kind;
    c.url = urlFor(kind, body.url);
    c.name = kind === "anthropic" ? String(body.name ?? "").trim() || "Anthropic" : nameOrHost(body.name, c.url);
    if (kind === "llama" && body.api !== undefined) c.api = readApi(body.api);
    // Omitted or blank keeps the saved key; clearKey removes it.
    if (body.clearKey) {
      if (kind === "anthropic") throw new HttpError(400, "Anthropic's API needs an API key");
      c.apiKey = "";
    } else if (String(body.apiKey ?? "").trim()) c.apiKey = String(body.apiKey).trim();
    // Omitted keeps the default model; blank clears it.
    if (body.defaultModel !== undefined) {
      if (typeof body.defaultModel !== "string") throw new HttpError(400, "defaultModel must be a string");
      if (body.defaultModel.trim()) c.defaultModel = body.defaultModel.trim();
      else delete c.defaultModel;
    }
    await save(store);
    sendJson(res, 200, publicView(c));
    return true;
  }

  if (parts.length === 2 && method === "DELETE") {
    const store = await load();
    find(store, parts[1]);
    store.connectors = store.connectors.filter((c) => c.id !== parts[1]);
    await save(store);
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
