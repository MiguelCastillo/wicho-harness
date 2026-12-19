import type { IncomingMessage, ServerResponse } from "node:http";
import { PassThrough, Readable } from "node:stream";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The model-admin routes ask the connector's vendor module (shared/
// connections) for the server's management paths — llama.cpp's /models,
// /models/load and basalt's /v1/models, /v1/load, /v1/unload — and refuse
// what the vendor module leaves out (a basalt server has no download, no
// delete and no event stream). Nothing here touches the network or the real
// data folder: the audited fetch is replaced and the connectors are saved
// into a temporary home.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../io/fetch.ts", () => ({ auditedFetch: fetchMock }));

const { load, save } = await import("../sessions/store.ts");
const { modelAdminRoutes } = await import("../models/modelAdmin.ts");

const KEY = "sk-test-admin-0123456789";

beforeAll(async () => {
  await save({
    ...(await load()),
    connectors: [
      { id: "ll", name: "llama", url: "http://l:1", apiKey: KEY, kind: "llama", api: "openai" },
      { id: "bs", name: "basalt", url: "http://b:2", apiKey: KEY, kind: "basalt" },
      { id: "an", name: "claude", url: "http://a:3", apiKey: KEY, kind: "anthropic", api: "anthropic" },
    ],
  });
});

const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

async function invoke(id: string, parts: string[], method: string, body?: unknown, search = "") {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method,
    headers: {},
  }) as unknown as IncomingMessage;
  const out = new PassThrough();
  let text = "";
  out.on("data", (d) => (text += d));
  const res = Object.assign(out, { statusCode: 200, setHeader() {} }) as unknown as ServerResponse;
  let error: any = null;
  try {
    const handled = await modelAdminRoutes({ req, res, parts: ["c", id, ...parts], method, search } as any);
    expect(handled).toBe(true);
  } catch (e) {
    error = e;
  }
  return { status: res.statusCode, text, error };
}

const calledUrl = (i = 0) => String(fetchMock.mock.calls[i]?.[0]);
const calledBody = (i = 0) => {
  const b = fetchMock.mock.calls[i]?.[1]?.body;
  return b ? Buffer.from(b).toString("utf8") : undefined;
};

beforeEach(() => fetchMock.mockReset());

describe("the routes ask the vendor module for the server's paths", () => {
  it("lists a basalt server's models at its own /v1/models, with the key", async () => {
    fetchMock.mockResolvedValue(reply({ object: "list", data: [{ id: "qwen4" }] }));
    const r = await invoke("bs", ["models"], "GET");
    expect(r.error).toBeNull();
    expect(r.status).toBe(200);
    expect(calledUrl()).toBe("http://b:2/v1/models");
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(fetchMock.mock.calls[0][2]).toEqual({ why: "model.admin" });
    expect(JSON.parse(r.text)).toEqual({ object: "list", data: [{ id: "qwen4" }] });
  });

  it("loads and unloads a basalt model at /v1/load and /v1/unload, passing the {model} body through", async () => {
    fetchMock.mockResolvedValue(reply({ ok: true }));
    await invoke("bs", ["models", "load"], "POST", { model: "qwen4" });
    expect(calledUrl()).toBe("http://b:2/v1/load");
    expect(calledBody()).toBe(JSON.stringify({ model: "qwen4" }));
    await invoke("bs", ["models", "unload"], "POST", { model: "qwen4" });
    expect(calledUrl(1)).toBe("http://b:2/v1/unload");
    expect(calledBody(1)).toBe(JSON.stringify({ model: "qwen4" }));
  });

  it("keeps llama.cpp's own paths for a llama server", async () => {
    fetchMock.mockResolvedValue(reply({ data: [] }));
    await invoke("ll", ["models"], "GET");
    expect(calledUrl()).toBe("http://l:1/models");
    await invoke("ll", ["models", "load"], "POST", { model: "m" });
    expect(calledUrl(1)).toBe("http://l:1/models/load");
    await invoke("ll", ["models", "sse"], "GET");
    expect(calledUrl(2)).toBe("http://l:1/models/sse");
  });
});

describe("a route the server has no endpoint for is refused, and nothing is called", () => {
  it("a basalt server does not download, remove, or stream events", async () => {
    const r1 = await invoke("bs", ["models"], "POST", { model: "x" });
    expect(r1.error?.status).toBe(400);
    expect(r1.error.message).toMatch(/does not download/);
    const r2 = await invoke("bs", ["models"], "DELETE", undefined, "model=x");
    expect(r2.error?.status).toBe(400);
    expect(r2.error.message).toMatch(/does not remove/);
    const r3 = await invoke("bs", ["models", "sse"], "GET");
    expect(r3.error?.status).toBe(400);
    expect(r3.error.message).toMatch(/no model event stream/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a connection with no model manager at all is refused", async () => {
    const r = await invoke("an", ["models"], "GET");
    expect(r.error?.status).toBe(400);
    expect(r.error.message).toMatch(/does not manage its models/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
