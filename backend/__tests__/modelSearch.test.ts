import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The route only talks to Hugging Face through the audited fetch wrapper, so
// that is replaced: nothing here touches the network or the real the data folder.
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../io/fetch.ts", () => ({ auditedFetch: fetchMock }));

const { modelAdminRoutes, nextCursor } = await import("../models/modelAdmin.ts");

const reply = (models: unknown[], link?: string) =>
  new Response(JSON.stringify(models), { status: 200, headers: link ? { Link: link } : {} });

async function search(query: string) {
  let status = 0;
  let body = "";
  const fake = {
    statusCode: 0,
    setHeader() {},
    end(b: string) {
      status = fake.statusCode;
      body = b;
    },
  };
  const res = fake as unknown as ServerResponse;
  let error: any = null;
  try {
    await modelAdminRoutes({
      req: {} as IncomingMessage,
      res,
      parts: ["c", "abc", "models", "search"],
      method: "GET",
      search: query,
    });
  } catch (e) {
    error = e;
  }
  return { status, json: body ? JSON.parse(body) : null, error };
}

const calledUrl = () => new URL(fetchMock.mock.calls[0][0]);

describe("model search route", () => {
  beforeEach(() => fetchMock.mockReset());

  it("works with no search word: lists GGUF models, most downloaded first", async () => {
    fetchMock.mockResolvedValue(reply([{ id: "a/b" }]));
    const r = await search("");
    expect(r.error).toBeNull();
    expect(r.json).toEqual({ models: [{ id: "a/b", tags: [], details: {} }], next: null });
    const url = calledUrl();
    expect(url.searchParams.has("search")).toBe(false);
    expect(url.searchParams.get("filter")).toBe("gguf");
    expect(url.searchParams.get("sort")).toBe("downloads");
    expect(url.searchParams.get("limit")).toBe("20");
    expect(fetchMock.mock.calls[0][2]).toEqual({ why: "model.search" });
  });

  it("ignores a blank search word and passes a real one", async () => {
    fetchMock.mockResolvedValue(reply([]));
    await search("q=%20%20");
    expect(calledUrl().searchParams.has("search")).toBe(false);
    fetchMock.mockClear();
    await search("q=llama%203");
    expect(calledUrl().searchParams.get("search")).toBe("llama 3");
  });

  it("passes an allowed sort and refuses another without calling Hugging Face", async () => {
    fetchMock.mockResolvedValue(reply([]));
    await search("sort=trendingScore");
    expect(calledUrl().searchParams.get("sort")).toBe("trendingScore");
    fetchMock.mockClear();
    const r = await search("sort=bogus");
    expect(r.error?.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes the cursor through and returns the next one from the Link header", async () => {
    fetchMock.mockResolvedValue(
      reply([], '<https://huggingface.co/api/models?filter=gguf&limit=20&cursor=NEXT123>; rel="next"'),
    );
    const r = await search("cursor=CUR1");
    expect(calledUrl().searchParams.get("cursor")).toBe("CUR1");
    expect(r.json.next).toBe("NEXT123");
  });

  it("next is null when there is no Link header", async () => {
    fetchMock.mockResolvedValue(reply([{ id: "x/y" }]));
    expect((await search("")).json.next).toBeNull();
  });

  it("reads rel=next out of a Link header with several links", () => {
    const link = '<https://h/api/models?cursor=P>; rel="prev", <https://h/api/models?cursor=N>; rel="next"';
    expect(nextCursor(link)).toBe("N");
    expect(nextCursor('<https://h/api/models?cursor=P>; rel="prev"')).toBeNull();
  });
});
