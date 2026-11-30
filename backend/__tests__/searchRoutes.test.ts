// The /api/search-settings routes: the provider is a plain setting, the Brave key only
// in the encrypted .keys. GET reports hasKey without the key; PUT seals a typed
// key and clearKey removes it; the test route runs one real search and reports
// a rejected key.

import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rm, readFile } from "node:fs/promises";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests never touch the real data folder or ~/.config.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-search-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

// No network: the one place the test route fetches from is replaced.
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../io/fetch.ts", () => ({ auditedFetch: fetchMock }));

const { KEYS_FILE, SECRET_KEY_FILE } = await import("../platform/secrets.ts");
const { SETTINGS_FILE, load, save, BRAVE_KEY_ID } = await import("../sessions/store.ts");
const { openKeys } = await import("../platform/secrets.ts");
const { searchRoutes } = await import("../api/search.ts");

const SECRET = vi.hoisted(() => {
  const { randomBytes } = require("node:crypto");
  return randomBytes(32).toString("base64");
});

const KEY = "brave-key-123";
const reset = () => Promise.all([KEYS_FILE, SECRET_KEY_FILE, SETTINGS_FILE].map((f) => rm(f, { force: true })));

beforeEach(async () => {
  vi.stubEnv("LLAMA_MUI_SECRET_KEY", SECRET);
  await reset();
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const invoke = async (parts: string[], method: string, body?: unknown) => {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method,
    headers: {},
  }) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, on() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  const handled = await searchRoutes({ req, res, parts, method, search: "" });
  expect(handled).toBe(true);
  return { status: res.statusCode, text };
};

describe("the /api/search-settings routes", () => {
  it("GET reports the provider and hasKey, never the key", async () => {
    const store = await load();
    store.braveApiKey = KEY;
    store.searchProvider = "brave";
    await save(store);

    const out = await invoke(["search-settings"], "GET");
    expect(out.text).not.toContain(KEY);
    expect(JSON.parse(out.text)).toEqual({ provider: "brave", hasKey: true });
  });

  it("PUT seals a typed key into .keys, not settings.json", async () => {
    const out = await invoke(["search-settings"], "PUT", { provider: "brave", apiKey: KEY });
    expect(JSON.parse(out.text)).toEqual({ provider: "brave", hasKey: true });
    expect(out.text).not.toContain(KEY);

    const settingsText = await readFile(SETTINGS_FILE, "utf8");
    expect(settingsText).not.toContain(KEY);
    expect((await openKeys()).keys[BRAVE_KEY_ID]).toBe(KEY);
    expect((await load()).braveApiKey).toBe(KEY);
  });

  it("PUT with a blank key keeps the saved one; clearKey removes it", async () => {
    await invoke(["search-settings"], "PUT", { provider: "brave", apiKey: KEY });

    const blank = await invoke(["search-settings"], "PUT", { apiKey: "" });
    expect(JSON.parse(blank.text).hasKey).toBe(true);
    expect((await load()).braveApiKey).toBe(KEY);

    const cleared = await invoke(["search-settings"], "PUT", { clearKey: true });
    expect(JSON.parse(cleared.text).hasKey).toBe(false);
    expect((await openKeys()).keys[BRAVE_KEY_ID]).toBeUndefined();
  });

  it("the test route runs one search with the typed key and reports a rejected one", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 401 }));
    const out = await invoke(["search-settings", "test"], "POST", { apiKey: "bad-key" });
    expect(JSON.parse(out.text)).toEqual({ ok: false, error: "Brave rejected the API key" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The key goes only in the outgoing request's header, never in the URL.
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).not.toContain("bad-key");
    expect(init.headers["X-Subscription-Token"]).toBe("bad-key");
  });

  it("the test route uses the saved key when none is typed", async () => {
    const store = await load();
    store.braveApiKey = KEY;
    await save(store);
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    const out = await invoke(["search-settings", "test"], "POST", {});
    expect(JSON.parse(out.text)).toEqual({ ok: true });
    expect(fetchMock.mock.calls[0][1].headers["X-Subscription-Token"]).toBe(KEY);
  });

  it("the test route describes network failures", async () => {
    fetchMock.mockRejectedValue(Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } }));
    const out = await invoke(["search-settings", "test"], "POST", { apiKey: KEY });
    expect(JSON.parse(out.text)).toEqual({ ok: false, error: "Can't reach Brave: host not found" });
  });
});
