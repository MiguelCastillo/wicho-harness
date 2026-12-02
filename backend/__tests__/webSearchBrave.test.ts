// web_search with Brave in front of DuckDuckGo: when the provider is "brave"
// and a key is saved, the Brave API is tried first; on any failure it falls
// back to DuckDuckGo with one line saying so. The tool's name, description and
// arguments are unchanged, and DuckDuckGo's throttle and cool-down apply only
// to the DuckDuckGo path.

import { beforeEach, describe, expect, it, vi } from "vitest";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests must never touch the real data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

// No network: the one place web.ts fetches from is replaced.
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../io/fetch.ts", () => ({ auditedFetch: fetchMock }));

const { WEB_TOOLS, searchLimiter, coolDown } = await import("../tools/web.ts");
const search = WEB_TOOLS[0];

const RESULTS_HTML = `
<div class="result results_links results_links_deep web-result">
  <a class="result__a" href="https://example.org/ddg">DuckDuckGo result</a>
</div>`;

const BRAVE_BODY = {
  web: {
    results: [
      { title: "Brave one", url: "https://brave.example/one", description: "From Brave" },
      { title: "Brave two", url: "https://brave.example/two" },
    ],
  },
};

// A store the tool reads its provider and key from.
const store = (provider: "duckduckgo" | "brave", braveApiKey = "brave-key-123") =>
  ({ searchProvider: provider, braveApiKey }) as any;

const run = (ctx: any, query = "cats") => search.run(ctx, { query }) as Promise<string>;

// The fake auditedFetch: routes on the URL, so a Brave call and a DuckDuckGo
// call are told apart in one mock.
const BRAVE = "api.search.brave.com";
const route = (url: string | URL, init: any) =>
  String(url).includes(BRAVE)
    ? { brave: true, url: String(url), init }
    : { brave: false, url: String(url), init };

beforeEach(() => {
  searchLimiter.reset();
  coolDown.reset();
  fetchMock.mockReset();
});

describe("web_search with Brave", () => {
  it("returns Brave's results, mapped to the numbered format, when it succeeds", async () => {
    fetchMock.mockImplementation(async (url: any, init: any) => {
      const { init: i } = route(url, init);
      expect(i.headers["X-Subscription-Token"]).toBe("brave-key-123");
      expect(String(url)).toContain("q=cats");
      expect(String(url)).toContain("count=8");
      return new Response(JSON.stringify(BRAVE_BODY), { status: 200 });
    });

    const out = await run({ store: store("brave") });
    expect(out).toBe(
      "1. Brave one\n   https://brave.example/one\n   From Brave\n\n2. Brave two\n   https://brave.example/two",
    );
    // Only the Brave call went out; DuckDuckGo was never reached.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(BRAVE);
  });

  it("falls back to DuckDuckGo with the notice when Brave rejects the key", async () => {
    fetchMock.mockImplementation(async (url: any) => {
      const { brave } = route(url, null);
      if (brave) return new Response("", { status: 401 });
      return new Response(RESULTS_HTML, { status: 200 });
    });

    const out = await run({ store: store("brave") });
    expect(out.startsWith("Brave search is unavailable (Brave rejected the API key); used DuckDuckGo.")).toBe(true);
    expect(out).toContain("DuckDuckGo result");
    // One Brave call, then one DuckDuckGo call.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain(BRAVE);
    expect(String(fetchMock.mock.calls[1][0])).not.toContain(BRAVE);
  });

  it("treats a Brave 422 (missing or invalid key) as a key rejection", async () => {
    fetchMock.mockImplementation(async (url: any) => {
      const { brave } = route(url, null);
      if (brave) return new Response("", { status: 422 });
      return new Response(RESULTS_HTML, { status: 200 });
    });

    const out = await run({ store: store("brave") });
    expect(out.startsWith("Brave search is unavailable (Brave rejected the API key); used DuckDuckGo.")).toBe(true);
    expect(out).toContain("DuckDuckGo result");
  });

  it("falls back to DuckDuckGo with the notice when Brave answers non-2xx", async () => {
    fetchMock.mockImplementation(async (url: any) => {
      const { brave } = route(url, null);
      if (brave) return new Response("", { status: 500, statusText: "Internal Server Error" });
      return new Response(RESULTS_HTML, { status: 200 });
    });

    const out = await run({ store: store("brave") });
    expect(out.startsWith("Brave search is unavailable (Brave answered 500 Internal Server Error); used DuckDuckGo.")).toBe(true);
    expect(out).toContain("DuckDuckGo result");
  });

  it("trusts a Brave 200 with no results and says so, without calling DuckDuckGo", async () => {
    fetchMock.mockImplementation(async (url: any) => {
      const { brave } = route(url, null);
      if (brave) return new Response(JSON.stringify({ web: { results: [] } }), { status: 200 });
      return new Response(RESULTS_HTML, { status: 200 });
    });

    const out = await run({ store: store("brave") }, "wicho coding agent harness");
    expect(out).toBe(`No results for "wicho coding agent harness".`);
    // Only the Brave call went out; DuckDuckGo was never reached.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(BRAVE);
  });

  it("falls back to DuckDuckGo with the notice when Brave can't be reached", async () => {
    fetchMock.mockImplementation(async (url: any) => {
      const { brave } = route(url, null);
      if (brave) throw Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } });
      return new Response(RESULTS_HTML, { status: 200 });
    });

    const out = await run({ store: store("brave") });
    expect(out.startsWith("Brave search is unavailable (couldn't reach Brave (ENOTFOUND)); used DuckDuckGo.")).toBe(true);
    expect(out).toContain("DuckDuckGo result");
  });

  it("says both are down when Brave fails and DuckDuckGo is rate-limited", async () => {
    fetchMock.mockImplementation(async (url: any) => {
      const { brave } = route(url, null);
      if (brave) return new Response("", { status: 401 });
      return new Response("", { status: 202 });
    });

    const out = await run({ store: store("brave") });
    expect(out).toContain("Brave search is unavailable (Brave rejected the API key)");
    expect(out).toContain("DuckDuckGo is also unavailable");
    expect(out).toContain("is limiting requests right now");
    // The "carry on" advice appears once, not repeated by both messages.
    expect(out.match(/Carry on without web search/g)?.length).toBe(1);
  });

  it("never calls Brave when the provider is duckduckgo", async () => {
    fetchMock.mockImplementation(async () => new Response(RESULTS_HTML, { status: 200 }));

    const out = await run({ store: store("duckduckgo") });
    expect(out).toContain("DuckDuckGo result");
    expect(out).not.toContain("Brave search is unavailable");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).not.toContain(BRAVE);
  });

  it("uses DuckDuckGo without the notice when the provider is brave but no key is saved", async () => {
    fetchMock.mockImplementation(async () => new Response(RESULTS_HTML, { status: 200 }));

    const out = await run({ store: store("brave", "") });
    expect(out).toContain("DuckDuckGo result");
    expect(out).not.toContain("Brave search is unavailable");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).not.toContain(BRAVE);
  });

  it("keeps the tool's name, description and arguments unchanged", () => {
    expect(search.name).toBe("web_search");
    expect(search.definition.function.name).toBe("web_search");
    expect(search.definition.function.description).toContain("DuckDuckGo");
    expect(Object.keys((search.definition.function.parameters as any).properties)).toEqual(["query", "max_results"]);
  });
});
