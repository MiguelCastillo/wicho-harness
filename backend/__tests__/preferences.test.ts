import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

describe("unknown preferences", () => {
  const settingsFile = () => path.join(dataDir(home.dir), "settings.json");
  const writeSettings = (preferences: object) => {
    mkdirSync(dataDir(home.dir), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ preferences }));
  };
  const savedPreferences = () => JSON.parse(readFileSync(settingsFile(), "utf8")).preferences;

  it("refuses an unknown key, and saves nothing", async () => {
    writeSettings({ renderMarkdown: false });
    await expect(invoke("PATCH", { notAPreference: true })).rejects.toMatchObject({ status: 400 });
    await expect(invoke("PATCH", { notAPreference: true })).rejects.toThrow(/Invalid preference: notAPreference/);
    await expect(invoke("PATCH", { renderMarkdown: true, notAPreference: 1 })).rejects.toThrow(/Invalid preference: notAPreference/);
    expect(savedPreferences()).toEqual({ renderMarkdown: false });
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

  it("loads a settings file that still holds freshPlanSteps, ignores it and doesn't return it", async () => {
    const dir = dataDir(home.dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ preferences: { freshPlanSteps: false, renderMarkdown: false } }));
    const prefs = (await load()).preferences;
    expect(prefs).not.toHaveProperty("freshPlanSteps");
    expect(prefs.renderMarkdown).toBe(false);
    expect((await invoke("GET")).body).not.toHaveProperty("freshPlanSteps");
  });

  it("loads a settings file that still holds the removed showContextMeter, doesn't return or accept it, and drops it on the next save", async () => {
    const dir = dataDir(home.dir);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "settings.json");
    writeFileSync(file, JSON.stringify({ preferences: { showContextMeter: false, renderMarkdown: false } }));
    const prefs = (await load()).preferences;
    expect(prefs).not.toHaveProperty("showContextMeter");
    expect(prefs.renderMarkdown).toBe(false);
    expect((await invoke("GET")).body).not.toHaveProperty("showContextMeter");
    await expect(invoke("PATCH", { showContextMeter: true })).rejects.toThrow(/Invalid preference: showContextMeter/);
    await invoke("PATCH", { renderMarkdown: true });
    expect(JSON.parse(readFileSync(file, "utf8")).preferences).not.toHaveProperty("showContextMeter");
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

describe("the verification kind preference", () => {
  const settingsFile = () => path.join(dataDir(home.dir), "settings.json");
  const writeSettings = (preferences: object) => {
    mkdirSync(dataDir(home.dir), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ preferences }));
  };
  const savedPreferences = () => JSON.parse(readFileSync(settingsFile(), "utf8")).preferences;

  it("is the single check by default", async () => {
    writeSettings({});
    expect((await load()).preferences.answerVerification).toBe("singleCheck");
    expect((await invoke("GET")).body.answerVerification).toBe("singleCheck");
  });

  it("reads an older file's check-chat-answers switch turned off as off, and stops writing the switch", async () => {
    writeSettings({ checkChatAnswers: false, renderMarkdown: false });
    const prefs = (await load()).preferences;
    expect(prefs.answerVerification).toBe("off");
    expect(prefs).not.toHaveProperty("checkChatAnswers");
    expect((await invoke("PATCH", { renderMarkdown: true })).body.answerVerification).toBe("off");
    expect(savedPreferences().answerVerification).toBe("off");
    expect(savedPreferences()).not.toHaveProperty("checkChatAnswers");
  });

  it("reads an older file's switch turned on, or a file without either, as the single check", async () => {
    writeSettings({ checkChatAnswers: true });
    expect((await load()).preferences.answerVerification).toBe("singleCheck");
    writeSettings({ renderMarkdown: false });
    expect((await load()).preferences.answerVerification).toBe("singleCheck");
    expect((await invoke("PATCH", { renderMarkdown: true })).body).not.toHaveProperty("checkChatAnswers");
  });

  it("lets a saved kind win over an older switch still in the file", async () => {
    writeSettings({ answerVerification: "singleCheck", checkChatAnswers: false });
    expect((await load()).preferences.answerVerification).toBe("singleCheck");
  });

  it("reads an older file's answerValidation (the earlier name) and stops writing it", async () => {
    writeSettings({ answerValidation: "off", checkChatAnswers: true });
    const prefs = (await load()).preferences;
    expect(prefs.answerVerification).toBe("off");
    expect(prefs).not.toHaveProperty("answerValidation");
    expect((await invoke("GET")).body.answerVerification).toBe("off");
    expect((await invoke("PATCH", { renderMarkdown: true })).body).not.toHaveProperty("answerValidation");
    expect(savedPreferences().answerVerification).toBe("off");
    expect(savedPreferences()).not.toHaveProperty("answerValidation");
  });

  it("lets answerVerification win over answerValidation in the same file", async () => {
    writeSettings({ answerVerification: "singleCheck", answerValidation: "off" });
    expect((await load()).preferences.answerVerification).toBe("singleCheck");
    writeSettings({ answerVerification: "off", answerValidation: "singleCheck" });
    expect((await load()).preferences.answerVerification).toBe("off");
  });

  it("reads a saved id the server doesn't know as the single check", async () => {
    writeSettings({ answerVerification: "fromANewerVersion" });
    expect((await load()).preferences.answerVerification).toBe("singleCheck");
    writeSettings({ answerVerification: 7, checkChatAnswers: false });
    expect((await load()).preferences.answerVerification).toBe("singleCheck");
  });

  it("is saved through the route, off and back", async () => {
    writeSettings({});
    expect((await invoke("PATCH", { answerVerification: "off" })).body.answerVerification).toBe("off");
    expect((await load()).preferences.answerVerification).toBe("off");
    expect((await invoke("PATCH", { answerVerification: "singleCheck" })).body.answerVerification).toBe("singleCheck");
  });

  it("rejects an id that isn't in the server's list, and the old names, and saves nothing", async () => {
    writeSettings({ answerVerification: "off" });
    await expect(invoke("PATCH", { answerVerification: "doubleCheck" })).rejects.toThrow(/Invalid preference: answerVerification/);
    await expect(invoke("PATCH", { answerVerification: true })).rejects.toThrow(/Invalid preference/);
    await expect(invoke("PATCH", { checkChatAnswers: true })).rejects.toThrow(/Invalid preference: checkChatAnswers/);
    await expect(invoke("PATCH", { answerValidation: "singleCheck" })).rejects.toThrow(/Invalid preference: answerValidation/);
    expect(savedPreferences()).not.toHaveProperty("answerValidation");
    expect((await load()).preferences.answerVerification).toBe("off");
  });

  it("comes with the server's list of kinds on every answer, which is never saved", async () => {
    writeSettings({});
    const kinds = [
      { id: "off", label: "Off", description: expect.any(String) },
      { id: "singleCheck", label: "Single check", description: expect.any(String) },
    ];
    expect((await invoke("GET")).body.verificationKinds).toEqual(kinds);
    expect((await invoke("PATCH", { renderMarkdown: false })).body.verificationKinds).toEqual(kinds);
    expect(savedPreferences()).not.toHaveProperty("verificationKinds");
    expect((await load()).preferences).not.toHaveProperty("verificationKinds");
    await expect(invoke("PATCH", { verificationKinds: [] })).rejects.toThrow(/Invalid preference/);
  });
});

describe("the step check preference", () => {
  const settingsFile = () => path.join(dataDir(home.dir), "settings.json");
  const writeSettings = (preferences: object) => {
    mkdirSync(dataDir(home.dir), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ preferences }));
  };
  const savedPreferences = () => JSON.parse(readFileSync(settingsFile(), "utf8")).preferences;

  it("is the model check by default and for a file saved before it existed", async () => {
    writeSettings({ renderMarkdown: false });
    expect((await load()).preferences.stepCheck).toBe("modelCheck");
    expect((await invoke("GET")).body.stepCheck).toBe("modelCheck");
  });

  it("reads a saved id the server doesn't know as the model check", async () => {
    writeSettings({ stepCheck: "fromANewerVersion" });
    expect((await load()).preferences.stepCheck).toBe("modelCheck");
    writeSettings({ stepCheck: false });
    expect((await load()).preferences.stepCheck).toBe("modelCheck");
  });

  it("saves off through the route, reads it back, and back to the model check", async () => {
    writeSettings({});
    expect((await invoke("PATCH", { stepCheck: "off" })).body.stepCheck).toBe("off");
    expect(savedPreferences().stepCheck).toBe("off");
    expect((await load()).preferences.stepCheck).toBe("off");
    expect((await invoke("GET")).body.stepCheck).toBe("off");
    expect((await invoke("PATCH", { renderMarkdown: true })).body.stepCheck).toBe("off");
    expect((await invoke("PATCH", { stepCheck: "modelCheck" })).body.stepCheck).toBe("modelCheck");
  });

  it("rejects an id that isn't in the server's list, and saves nothing", async () => {
    writeSettings({ stepCheck: "off" });
    await expect(invoke("PATCH", { stepCheck: "doubleCheck" })).rejects.toThrow(/Invalid preference: stepCheck/);
    await expect(invoke("PATCH", { stepCheck: false })).rejects.toThrow(/Invalid preference: stepCheck/);
    expect(savedPreferences()).toEqual({ stepCheck: "off" });
  });

  it("comes with the server's list of kinds on every answer, which is never saved", async () => {
    writeSettings({});
    const kinds = [
      { id: "off", label: "Off", description: expect.any(String) },
      { id: "modelCheck", label: "Model check", description: expect.any(String) },
    ];
    expect((await invoke("GET")).body.stepCheckKinds).toEqual(kinds);
    expect((await invoke("PATCH", { renderMarkdown: false })).body.stepCheckKinds).toEqual(kinds);
    expect(savedPreferences()).not.toHaveProperty("stepCheckKinds");
    expect((await load()).preferences).not.toHaveProperty("stepCheckKinds");
    await expect(invoke("PATCH", { stepCheckKinds: [] })).rejects.toThrow(/Invalid preference/);
  });
});

describe("the removed reasoning effort preference", () => {
  const settingsFile = () => path.join(dataDir(home.dir), "settings.json");
  const writeSettings = (preferences: object) => {
    mkdirSync(dataDir(home.dir), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ preferences }));
  };

  // The thinking level is set per model now (Settings → Models); the old
  // connector-wide level is read and returned by nobody. Nothing rewrites the
  // file for it: like any removed preference, load leaves it out, so a later
  // save of other preferences writes them without it.
  it("is not read or returned from an old file that holds one", async () => {
    for (const value of ["low", "xhigh", "", 3]) {
      writeSettings({ reasoningEffort: value, renderMarkdown: false });
      const prefs = (await load()).preferences;
      expect(prefs).not.toHaveProperty("reasoningEffort");
      expect(prefs.renderMarkdown).toBe(false);
      expect((await invoke("GET")).body).not.toHaveProperty("reasoningEffort");
    }
  });

  it("is never written: loading alone leaves the file as it was", async () => {
    writeSettings({ reasoningEffort: "high" });
    await load();
    await invoke("GET");
    expect(JSON.parse(readFileSync(settingsFile(), "utf8")).preferences).toEqual({ reasoningEffort: "high" });
  });

  it("is refused by the route, and a refused change saves nothing", async () => {
    writeSettings({ renderMarkdown: false });
    for (const value of ["low", "", 3]) await expect(invoke("PATCH", { reasoningEffort: value })).rejects.toThrow(/Invalid preference: reasoningEffort/);
    expect(JSON.parse(readFileSync(settingsFile(), "utf8")).preferences).toEqual({ renderMarkdown: false });
  });
});

describe("the record model traffic preference (Settings → Dev)", () => {
  const settingsFile = () => path.join(dataDir(home.dir), "settings.json");
  const writeSettings = (preferences: object) => {
    mkdirSync(dataDir(home.dir), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ preferences }));
  };
  const savedPreferences = () => JSON.parse(readFileSync(settingsFile(), "utf8")).preferences;

  it("is off for a file saved before it existed, and on the route", async () => {
    writeSettings({ renderMarkdown: false });
    expect((await load()).preferences.recordWire).toBe(false);
    expect((await invoke("GET")).body.recordWire).toBe(false);
  });

  it("reads anything but true in the file as off", async () => {
    for (const value of ["yes", 1, null, "true", {}]) {
      writeSettings({ recordWire: value });
      expect((await load()).preferences.recordWire).toBe(false);
    }
  });

  it("is saved on through the route, read back, and turned off again", async () => {
    writeSettings({});
    expect((await invoke("PATCH", { recordWire: true })).body.recordWire).toBe(true);
    expect(savedPreferences().recordWire).toBe(true);
    expect((await load()).preferences.recordWire).toBe(true);
    expect((await invoke("PATCH", { recordWire: false })).body.recordWire).toBe(false);
    expect((await load()).preferences.recordWire).toBe(false);
  });

  it("must be a boolean, and a bad value saves nothing", async () => {
    writeSettings({ recordWire: true });
    await expect(invoke("PATCH", { recordWire: "on" })).rejects.toThrow(/Invalid preference: recordWire/);
    expect(savedPreferences()).toEqual({ recordWire: true });
  });
});

describe("the record model traffic preference with no settings file", () => {
  it("is off", async () => {
    rmSync(path.join(dataDir(home.dir), "settings.json"), { force: true });
    expect((await load()).preferences.recordWire).toBe(false);
  });
});

describe("the removed step context preference", () => {
  const settingsFile = () => path.join(dataDir(home.dir), "settings.json");
  const writeSettings = (preferences: object) => {
    mkdirSync(dataDir(home.dir), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ preferences }));
  };
  const savedPreferences = () => JSON.parse(readFileSync(settingsFile(), "utf8")).preferences;

  // The user's file holds stepContext "trim" today. It is read and returned by
  // nobody, and the first save writes the preferences without it: load keeps
  // only the keys this version knows, so no code names the old key.
  it("is no longer read, returned or accepted, and the next save drops it from the file", async () => {
    for (const value of ["trim", "compact"]) {
      writeSettings({ stepContext: value, renderMarkdown: false });
      const prefs = (await load()).preferences;
      expect(prefs).not.toHaveProperty("stepContext");
      expect(prefs.renderMarkdown).toBe(false);
      expect((await invoke("GET")).body).not.toHaveProperty("stepContext");
      expect((await invoke("GET")).body).not.toHaveProperty("stepContextKinds");
      expect((await invoke("PATCH", { renderMarkdown: true })).body).not.toHaveProperty("stepContext");
      expect(savedPreferences()).not.toHaveProperty("stepContext");
      expect(savedPreferences().renderMarkdown).toBe(true);
    }
    await expect(invoke("PATCH", { stepContext: "trim" })).rejects.toThrow(/Invalid preference: stepContext/);
  });
});

describe("removed preferences in an old file", () => {
  const settingsFile = () => path.join(dataDir(home.dir), "settings.json");
  const savedPreferences = () => JSON.parse(readFileSync(settingsFile(), "utf8")).preferences;

  it("drops every key this version doesn't know on the next save, and keeps the known ones", async () => {
    mkdirSync(dataDir(home.dir), { recursive: true });
    writeFileSync(
      settingsFile(),
      JSON.stringify({ preferences: { showSteps: false, freshPlanSteps: true, stepContext: "compact", someday: 1, reasoningEffort: "high", recordWire: true } }),
    );
    await invoke("PATCH", { renderMarkdown: false });
    const saved = savedPreferences();
    for (const gone of ["showSteps", "freshPlanSteps", "stepContext", "someday", "reasoningEffort"]) expect(saved).not.toHaveProperty(gone);
    expect(saved).toMatchObject({ recordWire: true, renderMarkdown: false, smartTrimming: true });
  });
});

describe("the smart trimming preference", () => {
  const settingsFile = () => path.join(dataDir(home.dir), "settings.json");
  const writeSettings = (preferences: object) => {
    mkdirSync(dataDir(home.dir), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ preferences }));
  };
  const savedPreferences = () => JSON.parse(readFileSync(settingsFile(), "utf8")).preferences;

  it("is on with no settings file, and for a file saved before it existed", async () => {
    rmSync(settingsFile(), { force: true });
    expect((await load()).preferences.smartTrimming).toBe(true);
    writeSettings({ renderMarkdown: false });
    expect((await load()).preferences.smartTrimming).toBe(true);
    expect((await invoke("GET")).body.smartTrimming).toBe(true);
  });

  it("reads anything but false in the file as on", async () => {
    for (const value of ["no", 0, null, "false", {}]) {
      writeSettings({ smartTrimming: value });
      expect((await load()).preferences.smartTrimming).toBe(true);
    }
    writeSettings({ smartTrimming: false });
    expect((await load()).preferences.smartTrimming).toBe(false);
  });

  it("is saved off through the route, read back, and turned on again", async () => {
    writeSettings({});
    expect((await invoke("PATCH", { smartTrimming: false })).body.smartTrimming).toBe(false);
    expect(savedPreferences().smartTrimming).toBe(false);
    expect((await load()).preferences.smartTrimming).toBe(false);
    expect((await invoke("GET")).body.smartTrimming).toBe(false);
    expect((await invoke("PATCH", { renderMarkdown: true })).body.smartTrimming).toBe(false);
    expect((await invoke("PATCH", { smartTrimming: true })).body.smartTrimming).toBe(true);
  });

  it("must be a boolean, and a bad value saves nothing", async () => {
    writeSettings({ smartTrimming: false });
    await expect(invoke("PATCH", { smartTrimming: "on" })).rejects.toThrow(/Invalid preference: smartTrimming/);
    await expect(invoke("PATCH", { smartTrimming: 1 })).rejects.toThrow(/Invalid preference: smartTrimming/);
    expect(savedPreferences()).toEqual({ smartTrimming: false });
  });
});
