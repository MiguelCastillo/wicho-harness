import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests write their own settings.json, never the real one.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { load, save } = await import("../sessions/store.ts");
const { modelAnswer, BASALT_LIST_ENTRY, BASALT_PROPS } = await import("../../shared/__tests__/capabilityFixtures.ts");
const { forgetCapabilities } = await import("../../shared/api.ts");
const { modelSettingRoutes } = await import("../models/models.ts");

const invoke = async (method: string, body?: unknown) => {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method,
    headers: {},
  }) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, on() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  await modelSettingRoutes({ req, res, parts: ["model-settings"], method, search: "" } as any);
  return { status: res.statusCode, body: text ? JSON.parse(text) : {} };
};

const CLAUDE = "claude-opus-5-5";

describe("a model's effort", () => {
  it("is left out by default", async () => {
    expect((await invoke("GET")).body.defaults).toEqual({});
  });

  it("can be set, keeping an old saved think untouched, and is saved", async () => {
    const store = await load();
    store.models[CLAUDE] = { think: true };
    await save(store);
    expect((await invoke("PATCH", { model: CLAUDE, effort: "xhigh" })).body).toEqual({ think: true, effort: "xhigh" });
    expect((await load()).models[CLAUDE]).toEqual({ think: true, effort: "xhigh" });
    // A think sent now is not read or saved.
    expect((await invoke("PATCH", { model: CLAUDE, think: false })).body).toEqual({ think: true, effort: "xhigh" });
  });

  it("is cleared by null or an empty string", async () => {
    await invoke("PATCH", { model: CLAUDE, effort: "low" });
    expect((await invoke("PATCH", { model: CLAUDE, effort: null })).body).not.toHaveProperty("effort");
    await invoke("PATCH", { model: CLAUDE, effort: "max" });
    expect((await invoke("PATCH", { model: CLAUDE, effort: "" })).body).not.toHaveProperty("effort");
    expect((await load()).models[CLAUDE]).not.toHaveProperty("effort");
  });

  it("must be one of the levels", async () => {
    await expect(invoke("PATCH", { model: CLAUDE, effort: "extreme" })).rejects.toThrow(/effort must be one of low, medium, high, xhigh, max/);
    await expect(invoke("PATCH", { model: CLAUDE, effort: 3 })).rejects.toThrow(/effort must be one of/);
  });
});

// With a connector, the connection's module checks the settings: Think for
// llama.cpp, and for Claude the effort levels the model's own capabilities
// (the Models API's real answers) say it supports.
describe("a model's settings, checked by its connection", () => {
  const connector = (id: string, kind: "llama" | "anthropic") => ({ id, kind, name: id, url: "http://x", api: "anthropic" as const, apiKey: "" });
  const SONNET = "claude-sonnet-5-5";
  const HAIKU = "claude-haiku-4-5-20251001";

  const withConnectors = async () => {
    const store = await load();
    store.connectors = [connector("llama-c", "llama"), connector("claude-c", "anthropic")] as any;
    await save(store);
    forgetCapabilities();
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => modelAnswer(String(url), init?.method) ?? new Response("{}", { status: 404 })));
  };
  afterEach(() => vi.unstubAllGlobals());

  it("takes a level the Claude model supports", async () => {
    await withConnectors();
    expect((await invoke("PATCH", { model: SONNET, connectorId: "claude-c", effort: "max" })).body).toMatchObject({ effort: "max" });
  });

  it("refuses an effort for a Claude model that takes none (Haiku 4.5)", async () => {
    await withConnectors();
    await expect(invoke("PATCH", { model: HAIKU, connectorId: "claude-c", effort: "low" })).rejects.toThrow(/no effort setting/);
    expect((await load()).models[HAIKU]).toBeUndefined();
  });

  it("still clears an effort on a model that takes none", async () => {
    await withConnectors();
    expect((await invoke("PATCH", { model: HAIKU, connectorId: "claude-c", effort: null })).body).not.toHaveProperty("effort");
  });

  it("saves no thinking level for Claude, and no effort or think for llama.cpp", async () => {
    await withConnectors();
    const claude = (await invoke("PATCH", { model: "claude-opus-5-5", connectorId: "claude-c", thinkingLevel: "high", think: true })).body;
    // (Earlier tests left this model's think and effort saved; they stay.)
    expect(claude).not.toHaveProperty("thinkingLevel");
    const llama = (await invoke("PATCH", { model: "qwen", connectorId: "llama-c", thinkingLevel: "high", think: true, effort: "high" })).body;
    expect(llama).toEqual({ thinkingLevel: "high" });
    expect((await load()).models.qwen).toEqual({ thinkingLevel: "high" });
  });

  it("keeps a llama.cpp thinking level whether or not the model is loaded", async () => {
    await withConnectors();
    // No capabilities are asked for llama.cpp: any text level is kept, so a
    // level saved while the model is unloaded is never reset.
    expect((await invoke("PATCH", { model: "qwen", connectorId: "llama-c", thinkingLevel: "default" })).body).toEqual({ thinkingLevel: "default" });
    expect((await invoke("PATCH", { model: "qwen", connectorId: "llama-c", thinkingLevel: "xhigh" })).body).toEqual({ thinkingLevel: "xhigh" });
  });

  it("clears a thinking level (None) with null or an empty string, keeping the rest", async () => {
    await withConnectors();
    await invoke("PATCH", { model: "qwen", connectorId: "llama-c", thinkingLevel: "low" });
    expect((await invoke("PATCH", { model: "qwen", connectorId: "llama-c", thinkingLevel: null })).body).toEqual({});
    await invoke("PATCH", { model: "qwen", connectorId: "llama-c", thinkingLevel: "low" });
    expect((await invoke("PATCH", { model: "qwen", connectorId: "llama-c", thinkingLevel: "" })).body).toEqual({});
    expect((await load()).models.qwen).toEqual({});
  });

  it("refuses a thinking level that isn't text", async () => {
    await withConnectors();
    await expect(invoke("PATCH", { model: "qwen-2", connectorId: "llama-c", thinkingLevel: 3 })).rejects.toThrow(/thinkingLevel must be text/);
    expect((await load()).models["qwen-2"]).toBeUndefined();
  });
});

// With a basalt connector, the effort is checked against the model's own
// reasoning report: the levels its list entry advertises (read by basalt's
// module, kept in the model's capabilities), which include levels outside
// the app's Effort union — "none" is one of them.
describe("a basalt model's effort", () => {
  const QWEN4 = "qwen4";
  const withBasalt = async () => {
    const store = await load();
    store.connectors = [{ id: "basalt-c", kind: "basalt", name: "Basalt", url: "http://z", apiKey: "" } as any];
    // A model nobody changed yet: each test starts from the bare saved settings.
    store.models = {};
    await save(store);
    forgetCapabilities();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.includes("/props")) return new Response(JSON.stringify(BASALT_PROPS));
        if (u.includes("/models")) return new Response(JSON.stringify({ object: "list", data: [BASALT_LIST_ENTRY] }));
        return new Response("{}", { status: 404 });
      }),
    );
    // Nothing reads the list first here: the server has no page to list with.
    // The first ask reads the connector's list itself and keeps the entry's
    // reasoning report, so the ask for /props answers on top of it.
  };
  afterEach(() => vi.unstubAllGlobals());

  it("takes a level the model advertises, 'none' included, and saves it", async () => {
    await withBasalt();
    expect((await invoke("PATCH", { model: QWEN4, connectorId: "basalt-c", effort: "high" })).body).toMatchObject({ effort: "high" });
    expect((await invoke("PATCH", { model: QWEN4, connectorId: "basalt-c", effort: "none" })).body).toMatchObject({ effort: "none" });
    expect((await load()).models[QWEN4]).toMatchObject({ effort: "none" });
  });

  it("refuses a level the model doesn't advertise, even though the server takes it anyway", async () => {
    await withBasalt();
    await expect(invoke("PATCH", { model: QWEN4, connectorId: "basalt-c", effort: "medium" })).rejects.toThrow(/doesn't take effort medium/);
    expect((await load()).models[QWEN4]).toBeUndefined();
  });

  it("clears the effort with null, and reads or saves no Think", async () => {
    await withBasalt();
    await invoke("PATCH", { model: QWEN4, connectorId: "basalt-c", effort: "low" });
    expect((await invoke("PATCH", { model: QWEN4, connectorId: "basalt-c", effort: null })).body).toEqual({});
    expect((await load()).models[QWEN4]).toEqual({});
    // A think sent now is not read or saved: the Think switch is gone, and
    // basalt's row carries the effort dropdown alone.
    expect((await invoke("PATCH", { model: QWEN4, connectorId: "basalt-c", think: true })).body).toEqual({});
    expect((await load()).models[QWEN4]).toEqual({});
  });
});
