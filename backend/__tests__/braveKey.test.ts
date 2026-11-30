// The Brave search key: a plain setting (the provider) in settings.json, and
// the key itself only in the encrypted <data folder>/.keys, never in
// settings.json. Saving seals it, loading returns it, clearing removes the
// entry.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rm, readFile, writeFile } from "node:fs/promises";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests never touch the real data folder or ~/.config.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-brave-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { KEYS_FILE, SECRET_KEY_FILE } = await import("../platform/secrets.ts");
const { SETTINGS_FILE, load, save, BRAVE_KEY_ID } = await import("../sessions/store.ts");
const { openKeys } = await import("../platform/secrets.ts");

const SECRET = vi.hoisted(() => {
  const { randomBytes } = require("node:crypto");
  return randomBytes(32).toString("base64");
});

const KEY = "brave-key-123";
const reset = () => Promise.all([KEYS_FILE, SECRET_KEY_FILE, SETTINGS_FILE].map((f) => rm(f, { force: true })));

beforeEach(async () => {
  vi.stubEnv("LLAMA_MUI_SECRET_KEY", SECRET);
  await reset();
});

afterEach(async () => {
  vi.unstubAllEnvs();
});

describe("the brave key", () => {
  it("seals a saved key into .keys, not settings.json, and loads it back", async () => {
    const store = await load();
    expect(store.braveApiKey).toBe("");
    store.braveApiKey = KEY;
    store.searchProvider = "brave";
    await save(store);

    const settingsText = await readFile(SETTINGS_FILE, "utf8");
    expect(settingsText).not.toContain(KEY);
    expect(JSON.parse(settingsText).braveApiKey).toBe("");
    expect(JSON.parse(settingsText).searchProvider).toBe("brave");

    const { keys } = await openKeys();
    expect(keys[BRAVE_KEY_ID]).toBe(KEY);

    const again = await load();
    expect(again.braveApiKey).toBe(KEY);
    expect(again.searchProvider).toBe("brave");
  });

  it("clearing the key removes its entry from .keys", async () => {
    const store = await load();
    store.braveApiKey = KEY;
    await save(store);

    const cleared = await load();
    cleared.braveApiKey = "";
    await save(cleared);

    const { keys } = await openKeys();
    expect(keys[BRAVE_KEY_ID]).toBeUndefined();
    expect((await load()).braveApiKey).toBe("");
  });

  it("keeps the provider and the key independent", async () => {
    // A key with the default provider: the key is saved, the provider stays.
    const s1 = await load();
    s1.braveApiKey = "brave-key-456";
    await save(s1);
    const again = await load();
    expect(again.braveApiKey).toBe("brave-key-456");
    expect(again.searchProvider).toBe("duckduckgo");

    // The provider without a key: it's saved and read back.
    const s2 = await load();
    s2.searchProvider = "brave";
    await save(s2);
    const back = await load();
    expect(back.searchProvider).toBe("brave");
    expect(back.braveApiKey).toBe("brave-key-456");
  });

  it("an unknown provider in the file reads as the default", async () => {
    await writeFile(SETTINGS_FILE, JSON.stringify({ searchProvider: "bing" }), "utf8");
    expect((await load()).searchProvider).toBe("duckduckgo");
  });

  it("a key an old version left in settings.json is sealed and taken out of the file", async () => {
    await writeFile(SETTINGS_FILE, JSON.stringify({ braveApiKey: "left-behind" }), "utf8");
    const store = await load();
    expect(store.braveApiKey).toBe("left-behind");
    expect((await openKeys()).keys[BRAVE_KEY_ID]).toBe("left-behind");
    expect(JSON.parse(await readFile(SETTINGS_FILE, "utf8")).braveApiKey).toBe("");
  });
});
