// Routes for llama server model management: listing, downloading, loading,
// unloading and deleting models. Each route is per-connector, adding that
// connector's API key like /api/c/<id>/v1/... does. The server's management
// paths are not hardcoded here: each is asked of the connector's vendor
// module (shared/connections), which owns what its server answers and what
// it has not (a basalt server lists at /v1/models and loads at /v1/load;
// Anthropic's API has no model manager to call).

import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { HttpError, type Route, readBody, sendJson } from "../api/http.ts";
import { auditedFetch } from "../io/fetch.ts";
import { connection, type AdminPaths } from "../../shared/connections/index.ts";
import { reduceResult, SEARCH_EXPAND } from "./modelDetails.ts";
import { lookupModelDetails, MAX_LOOKUP_IDS } from "./modelLookup.ts";
import { lookupQuants } from "./modelQuants.ts";
import { load, type Store } from "../sessions/store.ts";
import { track } from "../platform/upstreamLog.ts";

const authHeaders = (apiKey: string): Record<string, string> => (apiKey ? { Authorization: `Bearer ${apiKey}` } : {});

// The refusal for a connector whose server has no model manager to call.
const NO_MANAGER = "This connection's server does not manage its models";

/**
 * Proxies a request to a connector's model server, adding its API key. The
 * path is picked from the vendor module's admin paths (`pick`); when the
 * connector's server has no such endpoint, `pick` answers undefined and the
 * route refuses with `missing` — the server decides what can be done, and
 * nothing here checks a vendor's kind or fields. Handles streaming responses
 * including SSE streams.
 */
async function proxy(
  req: IncomingMessage,
  res: ServerResponse,
  id: string,
  pick: (admin: AdminPaths) => string | undefined,
  missing: string,
  search?: string,
) {
  const c = find(await load(), id);
  const admin = connection(c.kind).admin;
  const path = admin ? pick(admin) : undefined;
  if (!path) throw new HttpError(400, admin ? missing : NO_MANAGER);
  let url = `${c.url}${path}`;
  if (search) url += search;

  // Abort on response close
  const controller = new AbortController();
  res.on("close", () => controller.abort());

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const tracked = track(req, res, c.name, `${path}`);
  let answered = false;
  try {
    const upstream = await auditedFetch(
      url,
      {
        method: req.method,
        headers: {
          ...authHeaders(c.apiKey),
          ...(req.headers["content-type"] ? { "Content-Type": req.headers["content-type"] } : {}),
        },
        body: hasBody ? new Uint8Array(await readBody(req)) : undefined,
        signal: controller.signal,
      },
      { why: "model.admin" },
    );
    answered = true;
    tracked.answered(upstream.status);
    res.statusCode = upstream.status;
    for (const h of ["content-type", "cache-control"]) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    if (!upstream.body) {
      res.end();
      return tracked.end();
    }
    // Stream the response body (handles SSE)
    const body = Readable.fromWeb(upstream.body as any);
    tracked.watch(body);
    await pipeline(body, tracked.counter, res).then(
      () => tracked.end(),
      (e) => tracked.end(e),
    );
  } catch (e: any) {
    if (!answered) tracked.failed(e);
    throw new HttpError(502, `Can't reach ${c.name}: ${e.message ?? describeNetworkError(e)}`);
  }
}

// The orders Hugging Face's model list accepts.
const SEARCH_SORTS = ["downloads", "likes", "createdAt", "trendingScore"];

/** The cursor in a Link header's rel="next" address, or null on the last page. */
export function nextCursor(link: string | null): string | null {
  for (const part of (link ?? "").split(/,\s*(?=<)/)) {
    const m = part.match(/<([^>]*)>\s*;\s*rel="?next"?/);
    if (!m) continue;
    try {
      return new URL(m[1]).searchParams.get("cursor");
    } catch {
      return null;
    }
  }
  return null;
}

function describeNetworkError(e: any): string {
  const NETWORK_ERRORS: Record<string, string> = {
    UND_ERR_CONNECT_TIMEOUT: "connection timed out",
    ECONNREFUSED: "connection refused (is the server running on that port?)",
    ENOTFOUND: "host not found",
    EAI_AGAIN: "host not found",
    EHOSTUNREACH: "host unreachable",
    ECONNRESET: "connection reset",
  };
  return NETWORK_ERRORS[e.cause?.code] ?? e.cause?.code ?? e.message;
}

function find(store: Store, id: string): any {
  const c = store.connectors.find((c: any) => c.id === id);
  if (!c) throw new HttpError(404, "No such connector");
  return c;
}

/**
 * Handles /api/c/<id>/models, /api/c/<id>/models/sse, /api/c/<id>/models/load,
 * /api/c/<id>/models/unload, /api/c/<id>/models/search, /api/c/<id>/models/quants, and DELETE /api/c/<id>/models?model=<id>.
 */
export async function modelAdminRoutes({ req, res, parts, method, search }: Route): Promise<boolean> {
  if (parts[0] !== "c" || !parts[1] || parts[2] !== "models") return false;

  const id = parts[1];

  // GET /models - list models on the server
  if (method === "GET" && parts.length === 3) {
    await proxy(req, res, id, (a) => a.list, NO_MANAGER);
    return true;
  }

  // POST /models - start downloading a model in the background
  if (method === "POST" && parts.length === 3) {
    await proxy(req, res, id, (a) => a.download, "This server does not download models");
    return true;
  }

  // GET /models/sse - server-sent events for download progress
  if (method === "GET" && parts.length === 4 && parts[3] === "sse") {
    await proxy(req, res, id, (a) => a.progress, "This server has no model event stream");
    return true;
  }

  // POST /models/load - load a model
  if (method === "POST" && parts.length === 4 && parts[3] === "load") {
    await proxy(req, res, id, (a) => a.load, NO_MANAGER);
    return true;
  }

  // POST /models/unload - unload a model
  if (method === "POST" && parts.length === 4 && parts[3] === "unload") {
    await proxy(req, res, id, (a) => a.unload, NO_MANAGER);
    return true;
  }

  // DELETE /models?model=<id> - remove a model from cache
  if (method === "DELETE" && parts.length === 3) {
    // Pass the incoming query string through as-is (e.g., ?model=my-model)
    await proxy(req, res, id, (a) => a.remove, "This server does not remove models", search);
    return true;
  }

  // GET /models/details?ids=a,b - Hugging Face details for downloaded models
  if (method === "GET" && parts.length === 4 && parts[3] === "details") {
    const ids = (new URLSearchParams(search).get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (ids.length > MAX_LOOKUP_IDS) {
      throw new HttpError(400, `Too many models: ${ids.length}. Ask for at most ${MAX_LOOKUP_IDS} at a time.`);
    }
    sendJson(res, 200, { details: await lookupModelDetails(ids) });
    return true;
  }

  // GET /models/quants?repo=owner/name - each quantization of a repo with its size
  if (method === "GET" && parts.length === 4 && parts[3] === "quants") {
    const repo = (new URLSearchParams(search).get("repo") ?? "").trim();
    sendJson(res, 200, { quants: await lookupQuants(repo) });
    return true;
  }

  // GET /models/search - search Hugging Face for GGUF models
  if (method === "GET" && parts.length === 4 && parts[3] === "search") {
    const params = new URLSearchParams(search);
    const query = (params.get("q") ?? "").trim();
    const sort = params.get("sort") || "downloads";
    if (!SEARCH_SORTS.includes(sort)) {
      throw new HttpError(400, `Unknown sort '${sort}'. Use one of: ${SEARCH_SORTS.join(", ")}`);
    }
    const cursor = params.get("cursor");
    // A page of 20: without a limit, Hugging Face returns up to 1,000. With no
    // search word it lists every GGUF model, so the page can be browsed.
    const hfParams = new URLSearchParams();
    if (query) hfParams.set("search", query);
    hfParams.set("filter", "gguf");
    hfParams.set("sort", sort);
    hfParams.set("limit", "20");
    if (cursor) hfParams.set("cursor", cursor);
    // File lists and GGUF header info, reduced below to a small `details`.
    for (const field of SEARCH_EXPAND) hfParams.append("expand[]", field);
    const hfUrl = `https://huggingface.co/api/models?${hfParams}`;
    try {
      const hfRes = await auditedFetch(hfUrl, undefined, { why: "model.search" });
      if (!hfRes.ok) {
        throw new HttpError(502, `Hugging Face API error: ${hfRes.status} ${hfRes.statusText}`);
      }
      const models = await hfRes.json();
      sendJson(res, 200, { models: (Array.isArray(models) ? models : []).map(reduceResult), next: nextCursor(hfRes.headers.get("link")) });
    } catch (e: any) {
      throw new HttpError(502, `Can't reach Hugging Face: ${e.message ?? describeNetworkError(e)}`);
    }
    return true;
  }

  return false;
}
