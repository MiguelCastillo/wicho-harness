import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../io/fetch.ts", () => ({ auditedFetch: fetchMock }));

const { modelAdminRoutes } = await import("../models/modelAdmin.ts");
const { quantCache } = await import("../models/modelQuants.ts");

const REPO = "unsloth/Qwen3.6-35B-A3B-MTP-GGUF";
const f = (path: string, size: number) => ({ type: "file", path, size });
const tree = [
  f("README.md", 5),
  { type: "directory", path: "MTP", size: 0 },
  f("Model-Q4_K_M.gguf", 100),
  f("Model-Q8_0-00001-of-00003.gguf", 1000),
  f("Model-Q8_0-00002-of-00003.gguf", 1000),
  f("Model-Q8_0-00003-of-00003.gguf", 500),
  f("mmproj-F16.gguf", 20),
  f("MTP/mtp-Q4_K_M.gguf", 7),
];
const ok = (body: unknown, etag = '"v1"') => new Response(JSON.stringify(body), { status: 200, headers: { etag } });

async function quants(repo: string) {
  let body = "";
  const res = { statusCode: 0, setHeader() {}, end: (b: string) => (body = b) } as unknown as ServerResponse;
  await modelAdminRoutes({
    req: {} as IncomingMessage,
    res,
    parts: ["c", "abc", "models", "quants"],
    method: "GET",
    search: `repo=${encodeURIComponent(repo)}`,
  });
  return { status: res.statusCode, json: JSON.parse(body) };
}

describe("quantizations of a repo", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    quantCache.clear();
  });

  it("groups by quant, sums split files, keeps sidecars (also from folders) out of the size", async () => {
    fetchMock.mockResolvedValue(ok(tree));
    const { json } = await quants(REPO);
    const sidecars = [
      { kind: "mmproj", file: "mmproj-F16.gguf", sizeBytes: 20 },
      { kind: "mtp", file: "MTP/mtp-Q4_K_M.gguf", sizeBytes: 7 },
    ];
    expect(json.quants).toEqual([
      { quant: "Q4_K_M", sizeBytes: 100, files: 1, sidecars },
      { quant: "Q8_0", sizeBytes: 2500, files: 3, sidecars },
    ]);
    const [url, , opts] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://huggingface.co/api/models/${REPO}/tree/main?recursive=true`);
    expect(opts).toEqual({ why: "model.quants" });
  });

  it("asks only 'has it changed?' the second time and reuses the answer on 304", async () => {
    fetchMock.mockResolvedValueOnce(ok(tree, '"abc"'));
    await quants(REPO);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    const { json } = await quants(REPO);
    expect(fetchMock.mock.calls[1][1].headers).toEqual({ "If-None-Match": '"abc"' });
    expect(json.quants.map((q: any) => q.quant)).toEqual(["Q4_K_M", "Q8_0"]);
  });

  it("gives an empty list, not an error, for a missing or private repo, a failed request or a bad name", async () => {
    fetchMock.mockResolvedValueOnce(new Response("no", { status: 404 }));
    expect((await quants(REPO)).json).toEqual({ quants: [] });
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect((await quants(REPO)).json).toEqual({ quants: [] });
    fetchMock.mockClear();
    expect((await quants("not a repo")).json).toEqual({ quants: [] });
    expect((await quants("a/b:Q4_K_M")).json).toEqual({ quants: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
