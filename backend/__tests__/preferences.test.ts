import { mkdirSync, writeFileSync } from "node:fs";
import { dataDir } from "../platform/dataDir.ts";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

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

const { load } = await import("../sessions/store.ts");
const { preferenceRoutes } = await import("../api/preferences.ts");

const invoke = async (method: string, body?: unknown) => {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method,
    headers: {},
  }) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, on() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  await preferenceRoutes({ req, res, parts: ["preferences"], method, search: "" } as any);
  return { status: res.statusCode, body: text ? JSON.parse(text) : {} };
};

describe("the send-thinking-back preference", () => {
  const writeSettings = (preferences: object) => {
    const dir = dataDir(home.dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ preferences }));
  };

  it("is off by default", async () => {
    writeSettings({});
    expect((await load()).preferences.sendThinkingBack).toBe(false);
  });

  it("is off for an old settings file without it, and saving another preference keeps it off", async () => {
    writeSettings({ renderMarkdown: false });
    expect((await load()).preferences.sendThinkingBack).toBe(false);
    expect((await invoke("PATCH", { renderMarkdown: true })).body.sendThinkingBack).toBe(false);
    expect((await load()).preferences.sendThinkingBack).toBe(false);
  });

  it("reads true when saved true", async () => {
    writeSettings({ sendThinkingBack: true });
    expect((await load()).preferences.sendThinkingBack).toBe(true);
    expect((await invoke("GET")).body.sendThinkingBack).toBe(true);
  });

  it("must be a boolean", async () => {
    await expect(invoke("PATCH", { sendThinkingBack: "yes" })).rejects.toThrow(/Invalid preference/);
  });
});

describe("the model name preference", () => {
  it("is off when there are no settings yet", async () => {
    expect((await load()).preferences.showModelName).toBe(false);
  });

  it("is off for a settings file saved before it existed, and the other preferences are kept", async () => {
    const dir = dataDir(home.dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ preferences: { renderMarkdown: false } }));
    const prefs = (await load()).preferences;
    expect(prefs.showModelName).toBe(false);
    expect(prefs.renderMarkdown).toBe(false);
  });

  it("loads a settings file that still holds the removed Show steps preference, and doesn't return it", async () => {
    const dir = dataDir(home.dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ preferences: { showSteps: false, renderMarkdown: false } }));
    const prefs = (await load()).preferences;
    expect(prefs).not.toHaveProperty("showSteps");
    expect(prefs.renderMarkdown).toBe(false);
    expect(await invoke("GET")).toMatchObject({ status: 200 });
    expect((await invoke("GET")).body).not.toHaveProperty("showSteps");
  });

  it("can be turned on and off through the preferences route", async () => {
    expect((await invoke("PATCH", { showModelName: true })).body.showModelName).toBe(true);
    expect((await invoke("GET")).body.showModelName).toBe(true);
    expect((await load()).preferences.showModelName).toBe(true);
    expect((await invoke("PATCH", { showModelName: false })).body.showModelName).toBe(false);
  });

  it("must be a boolean", async () => {
    await expect(invoke("PATCH", { showModelName: "yes" })).rejects.toThrow(/Invalid preference/);
  });
});

describe("the keep-thinking-on preference", () => {
  const writeSettings = (preferences: object) => {
    const dir = dataDir(home.dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ preferences }));
  };

  it("is off by default", async () => {
    writeSettings({});
    expect((await load()).preferences.thinkAllSteps).toBe(false);
  });

  it("is off for an old settings file without it, and saving another preference keeps it off", async () => {
    writeSettings({ renderMarkdown: false });
    expect((await load()).preferences.thinkAllSteps).toBe(false);
    expect((await invoke("PATCH", { renderMarkdown: true })).body.thinkAllSteps).toBe(false);
    expect((await load()).preferences.thinkAllSteps).toBe(false);
  });

  it("reads true when saved true", async () => {
    writeSettings({ thinkAllSteps: true });
    expect((await load()).preferences.thinkAllSteps).toBe(true);
    expect((await invoke("GET")).body.thinkAllSteps).toBe(true);
  });

  it("must be a boolean", async () => {
    await expect(invoke("PATCH", { thinkAllSteps: "yes" })).rejects.toThrow(/Invalid preference/);
  });
});

describe("the check-chat-answers preference", () => {
  const writeSettings = (preferences: object) => {
    const dir = dataDir(home.dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ preferences }));
  };

  it("is on by default", async () => {
    writeSettings({});
    expect((await load()).preferences.checkChatAnswers).toBe(true);
  });

  it("is on for an old settings file without it, and saving another preference keeps it on", async () => {
    writeSettings({ renderMarkdown: false, someFutureSwitch: 1 });
    expect((await load()).preferences.checkChatAnswers).toBe(true);
    expect((await invoke("PATCH", { renderMarkdown: true })).body.checkChatAnswers).toBe(true);
    expect((await load()).preferences.checkChatAnswers).toBe(true);
  });

  it("reads false when turned off, and back on through the route", async () => {
    writeSettings({});
    expect((await invoke("PATCH", { checkChatAnswers: false })).body.checkChatAnswers).toBe(false);
    expect((await load()).preferences.checkChatAnswers).toBe(false);
    expect((await invoke("PATCH", { checkChatAnswers: true })).body.checkChatAnswers).toBe(true);
  });

  it("must be a boolean", async () => {
    await expect(invoke("PATCH", { checkChatAnswers: "yes" })).rejects.toThrow(/Invalid preference/);
  });
});

describe("the reasoning effort preference", () => {
  const writeSettings = (preferences: object) => {
    const dir = dataDir(home.dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ preferences }));
  };

  it("is unset by default and for an old file, and saving another preference keeps it unset", async () => {
    writeSettings({ renderMarkdown: false });
    expect((await load()).preferences).not.toHaveProperty("reasoningEffort");
    expect((await invoke("PATCH", { renderMarkdown: true })).body).not.toHaveProperty("reasoningEffort");
    expect((await invoke("GET")).body).not.toHaveProperty("reasoningEffort");
  });

  it("is saved, read back, and cleared with an empty string", async () => {
    writeSettings({});
    expect((await invoke("PATCH", { reasoningEffort: "low" })).body.reasoningEffort).toBe("low");
    expect((await load()).preferences.reasoningEffort).toBe("low");
    expect((await invoke("PATCH", { reasoningEffort: "" })).body).not.toHaveProperty("reasoningEffort");
    expect((await load()).preferences).not.toHaveProperty("reasoningEffort");
  });

  it("reads as unset when the file holds something that is not a level name", async () => {
    writeSettings({ reasoningEffort: 3 });
    expect((await load()).preferences).not.toHaveProperty("reasoningEffort");
    writeSettings({ reasoningEffort: "" });
    expect((await load()).preferences).not.toHaveProperty("reasoningEffort");
  });

  it("must be a string", async () => {
    await expect(invoke("PATCH", { reasoningEffort: 3 })).rejects.toThrow(/Invalid preference/);
  });
});
