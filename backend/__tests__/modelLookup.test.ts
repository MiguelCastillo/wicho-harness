import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Hugging Face is replaced by a mocked audited fetch; nothing touches the network.
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../io/fetch.ts", () => ({ auditedFetch: fetchMock }));

const { modelAdminRoutes } = await import("../models/modelAdmin.ts");
const { cache, MAX_LOOKUP_IDS, repoOf } = await import("../models/modelLookup.ts");

const TEMPLATE_TEXT = "{%- if tools %}SECRET-TEMPLATE-BODY{%- endif %}";
const files = (...names: string[]) => names.map((rfilename) => ({ rfilename }));

const repoAnswer = (over: Record<string, unknown> = {}) => ({
  id: "unsloth/Qwen3.5-9B-GGUF",
  sha: "abc123",
  lastModified: "2026-05-02T00:00:00.000Z",
  siblings: files("Qwen3.5-9B-Q4_K_M.gguf", "mmproj-F16.gguf"),
  gguf: { total: 9_000_000_000, architecture: "qwen3", context_length: 262144, chat_template: TEMPLATE_TEXT },
  ...over,
});

const ok = (body: unknown, etag = '"v1"') =>
  new Response(JSON.stringify(body), { status: 200, headers: { etag } });

async function details(ids: string[]) {
  let body = "";
  let status = 0;
  const res = {
    set statusCode(v: number) { status = v; },
    get statusCode() { return status; },
    setHeader() {},
    end: (b: string) => (body = b),
  } as unknown as ServerResponse;
  await modelAdminRoutes({
    req: {} as IncomingMessage,
    res,
    parts: ["c", "abc", "models", "details"],
    method: "GET",
    search: `ids=${encodeURIComponent(ids.join(","))}`,
  });
  return { body, status, json: JSON.parse(body) };
}

const ID = "unsloth/Qwen3.5-9B-GGUF:Q4_K_M";

describe("downloaded model details from Hugging Face", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    cache.clear();
  });

  it("the repo is the text before the colon; ids that can't be a repo are skipped without a request", async () => {
    expect(repoOf(ID)).toBe("unsloth/Qwen3.5-9B-GGUF");
    expect(repoOf("local-model")).toBeNull();
    fetchMock.mockResolvedValue(ok(repoAnswer()));
    const { json } = await details(["local-model", ID]);
    expect(Object.keys(json.details)).toEqual([ID]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toBe("/api/models/unsloth/Qwen3.5-9B-GGUF");
    const asked = url.searchParams.getAll("expand[]");
    for (const f of ["gguf", "siblings", "lastModified", "sha"]) expect(asked).toContain(f);
    expect(fetchMock.mock.calls[0][2]).toEqual({ why: "model.lookup" });
  });

  it("first call fetches and returns compact details with lastModified", async () => {
    fetchMock.mockResolvedValue(ok(repoAnswer()));
    const { json } = await details([ID]);
    expect(json.details[ID]).toEqual({
      sidecars: ["mmproj"],
      architecture: "qwen3",
      contextLength: 262144,
      parameters: "9B",
      quantizations: ["Q4_K_M"],
      tools: true,
      thinking: false,
      lastModified: "2026-05-02T00:00:00.000Z",
    });
    expect(cache.get("unsloth/Qwen3.5-9B-GGUF")).toMatchObject({ etag: '"v1"', sha: "abc123", lastModified: "2026-05-02T00:00:00.000Z" });
    expect(typeof cache.get("unsloth/Qwen3.5-9B-GGUF")?.fetchedAt).toBe("number");
  });

  it("second call sends If-None-Match and uses the cache on 304", async () => {
    fetchMock.mockResolvedValueOnce(ok(repoAnswer()));
    const first = await details([ID]);
    expect(fetchMock.mock.calls[0][1]).toBeUndefined();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    const second = await details([ID]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1]).toEqual({ cache: "no-cache", headers: { "If-None-Match": '"v1"' } });
    expect(second.json).toEqual(first.json);
  });

  it("a changed answer replaces the cache", async () => {
    fetchMock.mockResolvedValueOnce(ok(repoAnswer()));
    await details([ID]);
    fetchMock.mockResolvedValueOnce(ok(repoAnswer({ sha: "def456", gguf: { total: 9_000_000_000, architecture: "qwen3", context_length: 131072 } }), '"v2"'));
    const { json } = await details([ID]);
    expect(json.details[ID].contextLength).toBe(131072);
    expect(cache.get("unsloth/Qwen3.5-9B-GGUF")).toMatchObject({ etag: '"v2"', sha: "def456" });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    await details([ID]);
    expect(fetchMock.mock.calls[2][1]).toEqual({ cache: "no-cache", headers: { "If-None-Match": '"v2"' } });
  });

  it("a missing, private or gated repo, or a network error, is left out and the rest still answers", async () => {
    const answers: Record<string, () => Response> = {
      "a/found": () => ok(repoAnswer()),
      "a/missing": () => new Response("{}", { status: 404 }),
      "a/private": () => new Response("{}", { status: 401 }),
      "a/gated": () => new Response("{}", { status: 403 }),
    };
    fetchMock.mockImplementation(async (url: string) => {
      const repo = new URL(url).pathname.replace("/api/models/", "");
      if (repo === "a/down") throw new TypeError("fetch failed");
      return answers[repo]();
    });
    const { status, json } = await details(["a/found:Q4", "a/missing:Q4", "a/private:Q4", "a/gated:Q4", "a/down:Q4"]);
    expect(status).not.toBe(502);
    expect(Object.keys(json.details)).toEqual(["a/found:Q4"]);
  });

  it("two quantizations of one repo cost one request", async () => {
    fetchMock.mockResolvedValue(ok(repoAnswer()));
    const { json } = await details([ID, "unsloth/Qwen3.5-9B-GGUF:Q8_0"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(Object.keys(json.details)).toHaveLength(2);
  });

  it("a repo that later turns 404 is dropped from the cache", async () => {
    fetchMock.mockResolvedValueOnce(ok(repoAnswer()));
    await details([ID]);
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 404 }));
    const { json } = await details([ID]);
    expect(json.details).toEqual({});
    expect(cache.size).toBe(0);
  });

  it("asks for at most the cap, and runs only a few repos at once", async () => {
    const tooMany = Array.from({ length: MAX_LOOKUP_IDS + 1 }, (_, i) => `a/m${i}:Q4`);
    await expect(details(tooMany)).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();

    let running = 0;
    let peak = 0;
    fetchMock.mockImplementation(async () => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return ok(repoAnswer());
    });
    await details(Array.from({ length: MAX_LOOKUP_IDS }, (_, i) => `a/m${i}:Q4`));
    expect(fetchMock).toHaveBeenCalledTimes(MAX_LOOKUP_IDS);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
  });

  it("never sends the template text, tokens, sha or file list", async () => {
    fetchMock.mockResolvedValue(ok(repoAnswer()));
    const { body } = await details([ID]);
    for (const s of ["SECRET-TEMPLATE-BODY", "chat_template", "siblings", "rfilename", "abc123"]) expect(body).not.toContain(s);
  });

  it("a vision-file header gives no architecture or size", async () => {
    fetchMock.mockResolvedValue(
      ok(repoAnswer({ gguf: { total: 461_000_000, architecture: "clip", context_length: 8192 } })),
    );
    const { json } = await details([ID]);
    expect(json.details[ID].architecture).toBeUndefined();
    expect(json.details[ID].parameters).toBeUndefined();
  });
});
