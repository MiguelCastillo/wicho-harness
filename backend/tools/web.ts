// Web tools. web_search asks DuckDuckGo, which has no official search API, so
// it reads the plain-HTML results page DuckDuckGo serves to browsers without
// JavaScript (html.duckduckgo.com). If that page's markup changes, parseResults
// is the one place to fix.

import { auditedFetch } from "../io/fetch.ts";
import { ToolError, type ToolSpec, fn, textFact } from "./toolkit.ts";

const SEARCH_URL = "https://html.duckduckgo.com/html/";
const DEFAULT_RESULTS = 8;
const MAX_RESULTS = 20;
const TIMEOUT_MS = 10_000;

// Brave's web-search API, tried first when the provider is "brave" and a key
// is saved (see backend/api/search.ts, which stores the key). A failure here
// falls back to DuckDuckGo; the key goes only in the outgoing header, and
// auditedFetch keeps headers out of the audit log.
const BRAVE_SEARCH_URL = "https://api.search.brave.com/res/v1/web/search";

// The least time between the starts of two DuckDuckGo requests. Searches from
// every chat and model on this server share it. Raise it if DuckDuckGo still
// pushes back.
export const MIN_GAP_MS = 3000;

// Spaces searches out. Callers queue in a promise chain, so a burst of
// concurrent searches leaves one at a time, at least MIN_GAP_MS apart. The
// clock and the sleep can be swapped so tests don't really wait.
export const searchLimiter = {
  now: (): number => Date.now(),
  sleep: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)),
  lastStart: null as number | null,
  queue: Promise.resolve() as Promise<void>,

  // Resolves when it is this caller's turn to send a request.
  waitTurn(): Promise<void> {
    const turn = this.queue.then(async () => {
      if (this.lastStart !== null) {
        const wait = this.lastStart + MIN_GAP_MS - this.now();
        if (wait > 0) await this.sleep(wait);
      }
      this.lastStart = this.now();
    });
    this.queue = turn.catch(() => {});
    return turn;
  },

  // For tests: forget earlier requests and restore the real clock and sleep.
  reset(): void {
    this.now = () => Date.now();
    this.sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    this.lastStart = null;
    this.queue = Promise.resolve();
  },
};

// How long all searches pause after DuckDuckGo refuses one. Shared by every
// chat and model on this server. Raise it if DuckDuckGo keeps refusing.
export const COOL_DOWN_MS = 5 * 60_000;

// Remembers when DuckDuckGo last refused us. Kept apart from the limiter so
// tests can fake the clock and reset it.
export const coolDown = {
  now: (): number => Date.now(),
  blockedUntil: null as number | null,

  // Milliseconds left in the pause, or 0 when searching is allowed.
  remainingMs(): number {
    if (this.blockedUntil === null) return 0;
    const left = this.blockedUntil - this.now();
    if (left <= 0) {
      this.blockedUntil = null;
      return 0;
    }
    return left;
  },

  // Starts a pause. Does nothing while one is already running, so it is never extended.
  start(): void {
    if (this.remainingMs() === 0) this.blockedUntil = this.now() + COOL_DOWN_MS;
  },

  // For tests: forget any pause and restore the real clock.
  reset(): void {
    this.now = () => Date.now();
    this.blockedUntil = null;
  },
};

function describeWait(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.ceil(ms / 1000))} seconds`;
  const minutes = Math.ceil(ms / 60_000);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

function coolDownError(ms: number): ToolError {
  return new ToolError(
    `DuckDuckGo limited this computer; web search is paused for about ${describeWait(ms)}. Carry on without web search, or use fetch_url on an address you already know.`,
  );
}

interface Result {
  title: string;
  url: string;
  snippet: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function htmlToText(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, " ")
    .trim();
}

// Result links are sometimes direct and sometimes DuckDuckGo redirects
// ("//duckduckgo.com/l/?uddg=<encoded url>"); this returns the real target.
function resolveLink(href: string): string | null {
  try {
    const u = new URL(htmlToText(href), "https://duckduckgo.com");
    if (u.hostname.endsWith("duckduckgo.com")) return u.searchParams.get("uddg");
    return u.href;
  } catch {
    return null;
  }
}

function parseResults(html: string): Result[] {
  const results: Result[] = [];
  // Each result is a <div class="result ..."> block; ads carry "result--ad".
  for (const block of html.split(/<div class="result results_links/).slice(1)) {
    if (/result--ad/.test(block.slice(0, 200))) continue;
    const link = block.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!link) continue;
    const url = resolveLink(link[1]);
    if (!url) continue;
    const snippet = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
    results.push({ title: htmlToText(link[2]), url, snippet: snippet ? htmlToText(snippet[1]) : "" });
  }
  return results;
}

// One Brave web-search. Resolves to its results, or throws a ToolError naming
// what went wrong, so the caller can fall back to DuckDuckGo with the reason.
// The key is only in the outgoing header; the query goes in the URL's query
// string, which auditedFetch keeps out of the audit line.
async function braveSearch(query: string, count: number, apiKey: string): Promise<Result[]> {
  const url = `${BRAVE_SEARCH_URL}?q=${encodeURIComponent(query)}&count=${count}`;
  let res: Response;
  try {
    res = await auditedFetch(url, { headers: { "X-Subscription-Token": apiKey }, signal: AbortSignal.timeout(TIMEOUT_MS) }, { why: "web.search.brave" });
  } catch (e: any) {
    throw new ToolError(e.name === "TimeoutError" ? "no answer in time" : `couldn't reach Brave (${e.cause?.code ?? e.message})`);
  }
  // Brave's auth errors: 422 for a missing or invalid key, 403 for an inactive
  // or deactivated one, and 401 for a missing/wrong token (per third-party docs).
  // All three mean the key is the problem, so name it as such rather than as a
  // generic non-2xx.
  if (res.status === 401 || res.status === 403 || res.status === 422) throw new ToolError("Brave rejected the API key");
  if (!res.ok) throw new ToolError(`Brave answered ${res.status} ${res.statusText}`);
  const body = (await res.json().catch(() => null)) as any;
  const web = Array.isArray(body?.web?.results) ? body.web.results : [];
  return web
    .filter((r: any) => typeof r?.url === "string" && r.url)
    .map((r: any) => ({
      title: typeof r.title === "string" ? r.title : "",
      url: r.url,
      snippet: typeof r.description === "string" ? r.description : "",
    }));
}

const webSearch: ToolSpec = {
  name: "web_search",
  group: "web",
  effect: "none",
  label: "Web search",
  summary: "Search the web with DuckDuckGo or Brave Search. Returns titles, links and short snippets, not whole pages.",
  definition: fn(
    "web_search",
    "Search the web with DuckDuckGo. Returns the top results as title, URL and a short snippet. Use it for current events, recent releases or facts you aren't sure of, and cite the URLs you rely on.",
    {
      type: "object",
      properties: {
        query: { type: "string", description: "What to search for." },
        max_results: { type: "integer", description: `How many results to return, 1-${MAX_RESULTS} (default ${DEFAULT_RESULTS}).` },
      },
      required: ["query"],
    },
  ),
  audit: (args) => ({ query: textFact(args.query, 200) }),
  async run(ctx, args) {
    const query = String(args.query ?? "").trim();
    if (!query) throw new ToolError("query is required");
    const count = Math.min(MAX_RESULTS, Math.max(1, Math.floor(Number(args.max_results) || DEFAULT_RESULTS)));

    // When the provider is Brave and a key is saved, it is the answer: a 200 is
    // trusted, including a 200 with no results (a clean "no results", not a
    // reason to drop to DuckDuckGo). Only a real failure (a 4xx/5xx, a network
    // error, a timeout) falls back to DuckDuckGo, saying why Brave was skipped.
    // The tool's name, description and arguments are unchanged.
    if (ctx.store?.searchProvider === "brave" && ctx.store.braveApiKey) {
      try {
        const results = (await braveSearch(query, count, ctx.store.braveApiKey)).slice(0, count);
        if (results.length === 0) return `No results for "${query}".`;
        return results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`).join("\n\n");
      } catch (e: any) {
        const reason = e instanceof ToolError ? e.message : "it failed";
        let ddg: string;
        try {
          ddg = await duckDuckGo(query, count);
        } catch (d: any) {
          // Both are down: say so, instead of letting DuckDuckGo's rate-limit
          // message stand in for the answer. DuckDuckGo's message already ends
          // with what to do next, so it isn't repeated here.
          return `Brave search is unavailable (${reason}) and DuckDuckGo is also unavailable (${d instanceof ToolError ? d.message : "it failed"}).`;
        }
        return `Brave search is unavailable (${reason}); used DuckDuckGo.\n\n${ddg}`;
      }
    }
    return duckDuckGo(query, count);
  },
};

// The DuckDuckGo path, unchanged: shared by every chat and model on this
// server, with its own throttle and cool-down.
async function duckDuckGo(query: string, count: number): Promise<string> {
  // Refuse before queueing, and again after the wait: a search ahead of this
  // one may have been refused while this one waited.
  if (coolDown.remainingMs() > 0) throw coolDownError(coolDown.remainingMs());
  await searchLimiter.waitTurn();
  if (coolDown.remainingMs() > 0) throw coolDownError(coolDown.remainingMs());
  let res: Response;
  try {
    res = await auditedFetch(
      SEARCH_URL,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          // The HTML endpoint turns away requests that don't look like a browser.
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
        },
        body: new URLSearchParams({ q: query }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
      { why: "web.search" },
    );
  } catch (e: any) {
    throw new ToolError(
      e.name === "TimeoutError" ? "DuckDuckGo didn't answer in time" : `couldn't reach DuckDuckGo (${e.cause?.code ?? e.message})`,
    );
  }
  // DuckDuckGo answers 202 with a challenge page when it thinks it's being scraped.
  if (res.status === 202 || res.status === 429) {
    coolDown.start();
    throw new ToolError(
      `DuckDuckGo is limiting requests right now; web search is paused for about ${describeWait(COOL_DOWN_MS)}. Carry on without web search, or use fetch_url on an address you already know.`,
    );
  }
  if (!res.ok) throw new ToolError(`DuckDuckGo answered ${res.status} ${res.statusText}`);

  const results = parseResults(await res.text()).slice(0, count);
  if (results.length === 0) return `No results for "${query}".`;
  return results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`).join("\n\n");
}

export const WEB_TOOLS = [webSearch];
