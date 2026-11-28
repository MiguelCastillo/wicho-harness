import type { IncomingMessage, ServerResponse } from "node:http";
import { dataDir } from "../platform/dataDir.ts";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { beforeAll, describe, expect, it, vi } from "vitest";

// Home folder pointed at a temp one: these tests never touch the real the data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { HttpError } = await import("../api/http.ts");
const { sessionRoutes } = await import("../sessions/sessions.ts");
const hub = await import("../sessions/runHub.ts");
const { ENVIRONMENT_ITEMS, environmentForSave } = await import("../sessions/sessionEnvironment.ts");
const { createAndSave, ensureTestConnector } = await import("./createChat.ts");

const onDisk = async (id: string) =>
  JSON.parse(await readFile(path.join(dataDir(home.dir), "sessions", id, "session.json"), "utf8"));

const call = async (method: string, parts: string[], body?: unknown) => {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  try {
    await sessionRoutes({ req, res, parts: ["sessions", ...parts], method, search: "" });
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { ...e.extra, error: e.message } as any };
    throw e;
  }
  return { status: res.statusCode, body: text ? JSON.parse(text) : null } as { status: number; body: any };
};

const environment = {
  connectorId: "local",
  model: "chosen-model",
  workingDir: "/work/a",
  attachments: [{ path: "/work/b" }],
  autoApprove: { write: true, commands: false },
};
const stale = {
  connectorId: "other",
  model: "default-model",
  workingDir: "/work/other",
  attachments: [],
  autoApprove: {},
};
const started = [{ role: "user", content: "hi" }];

describe("a save and the session environment", () => {
  beforeAll(() => ensureTestConnector("local"));

  it("keeps the created environment of a chat not started when a save sends other values", async () => {
    await createAndSave("env-new", { messages: [], ...environment });
    expect(await onDisk("env-new")).toMatchObject(environment);
    expect((await call("PUT", ["env-new"], { id: "env-new", messages: [], ...stale })).status).toBe(200);
    expect(await onDisk("env-new")).toMatchObject(environment);
  });

  it("keeps every stored item of a started chat when a save sends stale or default values", async () => {
    await createAndSave("env-old", { messages: started, ...environment });
    const r = await call("PUT", ["env-old"], { id: "env-old", messages: started, ...stale });
    expect(r.status).toBe(200);
    const saved = await onDisk("env-old");
    for (const item of ENVIRONMENT_ITEMS) {
      if (item.key === "persona") continue;
      expect(saved[item.key], item.key).toEqual((environment as any)[item.key]);
    }
  });

  it("keeps the stored model and connection of a chat not started when a save leaves them out", async () => {
    await createAndSave("env-draft", { messages: [], ...environment });
    const { model: _m, connectorId: _c, ...without } = environment;
    await call("PUT", ["env-draft"], { id: "env-draft", messages: [], ...without });
    expect(await onDisk("env-draft")).toMatchObject(environment);
  });

  it("keeps the stored environment when a save sends none of it", async () => {
    await createAndSave("env-none", { messages: started, ...environment });
    await call("PUT", ["env-none"], { id: "env-none", messages: started });
    expect(await onDisk("env-none")).toMatchObject(environment);
  });

  it("holds while a run is live and after it ends and is settled", async () => {
    await createAndSave("env-run", { messages: started, ...environment });
    await hub.beginRun("env-run");
    const during = await call("PUT", ["env-run"], { id: "env-run", messages: started, ...stale });
    expect(during.status).toBe(409);
    expect(await onDisk("env-run")).toMatchObject(environment);
    await hub.endRun("env-run");
    const after = await call("PUT", ["env-run"], { id: "env-run", messages: started, ...stale });
    expect(after.status).toBe(200);
    expect(await onDisk("env-run")).toMatchObject(environment);
  });

  it("keeps the stored environment, started or not", () => {
    expect(environmentForSave({ messages: [], promptDir: null, ...environment } as any)).toMatchObject(environment);
    expect(environmentForSave({ messages: [], ...environment } as any)).toMatchObject(environment);
  });
});
