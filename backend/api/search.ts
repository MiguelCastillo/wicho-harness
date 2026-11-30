// Routes for the web_search provider: which one the tool tries first, and
// Brave's subscription key. Like the connectors, the browser sees whether a
// key is set, never the key itself: it is sealed in <data folder>/.keys by
// save() and never written to settings.json or returned by a route.

import { HttpError, type Route, readJson, sendJson } from "./http.ts";
import { auditedFetch } from "../io/fetch.ts";
import { type SearchProvider, type Store, load, save } from "../sessions/store.ts";

const BRAVE_SEARCH_URL = "https://api.search.brave.com/res/v1/web/search";

// Node's fetch reports network failures as codes on e.cause; the same
// descriptions as the connectors' probe (models/connectors.ts).
const NETWORK_ERRORS: Record<string, string> = {
  UND_ERR_CONNECT_TIMEOUT: "connection timed out",
  ECONNREFUSED: "connection refused",
  ENOTFOUND: "host not found",
  EAI_AGAIN: "host not found",
  EHOSTUNREACH: "host unreachable",
  ECONNRESET: "connection reset",
};
const describeNetworkError = (e: any) => NETWORK_ERRORS[e.cause?.code] ?? e.cause?.code ?? e.message;

function readProvider(raw: unknown): SearchProvider {
  if (raw === undefined || raw === "duckduckgo" || raw === "brave") return raw ?? "duckduckgo";
  throw new HttpError(400, 'provider must be "duckduckgo" or "brave"');
}

// What the page sees: the provider and whether a key is set. Never the key.
const publicView = (store: Store) => ({ provider: store.searchProvider, hasKey: !!store.braveApiKey });

// One real search with the given key, to check it. 401/403 is a key Brave
// refused; anything else is described like the connectors' probe does. The
// key goes only in the outgoing request's header, and auditedFetch keeps
// headers out of the audit log.
export async function testBraveKey(apiKey: string): Promise<{ ok: boolean; error?: string }> {
  if (!apiKey) return { ok: false, error: "Enter an API key first" };
  const url = `${BRAVE_SEARCH_URL}?q=test&count=1`;
  try {
    const res = await auditedFetch(url, { headers: { "X-Subscription-Token": apiKey }, signal: AbortSignal.timeout(5000) }, { why: "search.test" });
    if (res.status === 401 || res.status === 403) return { ok: false, error: "Brave rejected the API key" };
    if (!res.ok) return { ok: false, error: `Brave answered ${res.status} ${res.statusText}` };
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e.name === "TimeoutError" ? "No answer within 5 seconds" : `Can't reach Brave: ${describeNetworkError(e)}` };
  }
}

// Handles /api/search-settings; returns false for anything else.
export async function searchRoutes({ req, res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "search-settings") return false;

  if (parts.length === 1 && method === "GET") {
    sendJson(res, 200, publicView(await load()));
    return true;
  }

  if (parts.length === 1 && method === "PUT") {
    const body = await readJson(req);
    const store: Store = await load();
    store.searchProvider = readProvider(body.provider);
    // Omitted or blank keeps the saved key; clearKey removes it, like the
    // connectors' PUT.
    if (body.clearKey) store.braveApiKey = "";
    else if (String(body.apiKey ?? "").trim()) store.braveApiKey = String(body.apiKey).trim();
    await save(store);
    sendJson(res, 200, publicView(store));
    return true;
  }

  // Checks a typed key, or the saved one when none is typed. The key is never
  // returned; only the outcome.
  if (parts[1] === "test" && method === "POST") {
    const body = await readJson(req);
    const saved = (await load()).braveApiKey;
    const apiKey = String(body.apiKey ?? "").trim() || saved;
    sendJson(res, 200, await testBraveKey(apiKey));
    return true;
  }

  return false;
}
