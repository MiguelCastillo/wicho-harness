import type { IncomingMessage, ServerResponse } from "node:http";
import { dataDir } from "../platform/dataDir.ts";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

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
const { load, save } = await import("../sessions/store.ts");
const { environmentForCreate, newChatEnvironment } = await import("../sessions/sessionEnvironment.ts");
import { existsSync, readdirSync } from "node:fs";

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

const conn = (id: string, defaultModel?: string) => ({ id, name: id, url: "http://127.0.0.1:1", apiKey: "", kind: "llama" as const, ...(defaultModel ? { defaultModel } : {}) });

describe("what a new chat starts with (pure)", () => {
  const connectors = [conn("a", "model-a"), conn("b")];
  it("takes the newest chat's connection if it still exists, and that connection's default model", () => {
    const env = newChatEnvironment({ connectors, recent: [{ connectorId: "gone" }, { connectorId: "a" }, { connectorId: "b" }], persona: "Builder" });
    expect(env).toEqual({ connectorId: "a", model: "model-a", persona: "Builder" });
  });
  it("takes the first connection when no chat has one, and has no model if it has no default", () => {
    expect(newChatEnvironment({ connectors, recent: [] })).toEqual({ connectorId: "a", model: "model-a" });
    expect(newChatEnvironment({ connectors, recent: [{ connectorId: "b" }] })).toEqual({ connectorId: "b" });
  });
  it("has nothing to pick with no connections", () => {
    expect(newChatEnvironment({ connectors: [], recent: [], persona: "Builder" })).toEqual({ persona: "Builder" });
  });
});

const logLines = async () => {
  const dir = path.join(dataDir(home.dir), "logs");
  const out: any[] = [];
  for (const f of existsSync(dir) ? readdirSync(dir) : []) for (const l of (await readFile(path.join(dir, f), "utf8")).split("\n")) if (l) out.push(JSON.parse(l));
  return out.filter((l) => l.event === "session.environment");
};

describe("the create check (pure)", () => {
  const connectors = [conn("c1")];
  it("refuses a missing connection, an unknown one and a missing model, each in plain words", () => {
    const noConnection = [{ field: "connectorId", problem: "missing", message: "No connection was chosen. Choose a connection." }];
    const unknown = [{ field: "connectorId", problem: "unknown", message: 'The connection "gone" isn\'t in Settings. Choose another connection.' }];
    const noModel = [{ field: "model", problem: "missing", message: "No model was chosen. Choose a model." }];
    expect(environmentForCreate({ model: "m" }, connectors)).toEqual({
      ok: false,
      fields: noConnection,
      error: "No connection was chosen, so the chat wasn't created. Choose a connection and send again.",
    });
    expect(environmentForCreate({ connectorId: "", model: "m" }, connectors)).toEqual({ ok: false, fields: noConnection, error: expect.stringContaining("No connection was chosen") });
    expect(environmentForCreate({ connectorId: "gone", model: "m" }, connectors)).toEqual({ ok: false, fields: unknown, error: expect.stringContaining('"gone" isn\'t in Settings') });
    expect(environmentForCreate({ connectorId: "c1" }, connectors)).toEqual({
      ok: false,
      fields: noModel,
      error: "No model was chosen, so the chat wasn't created. Choose a model and send again.",
    });
    expect(environmentForCreate({ connectorId: "c1", model: "" }, connectors)).toEqual({ ok: false, fields: noModel, error: expect.stringContaining("No model was chosen") });
  });
  it("lists both fields when the connection and the model are both wrong, in one plain sentence", () => {
    expect(environmentForCreate({}, connectors)).toEqual({
      ok: false,
      fields: [
        { field: "connectorId", problem: "missing", message: "No connection was chosen. Choose a connection." },
        { field: "model", problem: "missing", message: "No model was chosen. Choose a model." },
      ],
      error: "No connection was chosen and no model was chosen, so the chat wasn't created. Choose a connection and a model and send again.",
    });
    const r = environmentForCreate({ connectorId: "gone" }, connectors);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.fields.map((f) => [f.field, f.problem])).toEqual([
      ["connectorId", "unknown"],
      ["model", "missing"],
    ]);
    expect(r.error).toBe('The connection "gone" isn\'t in Settings and no model was chosen, so the chat wasn\'t created. Choose another connection and a model and send again.');
  });
  it("takes the chosen items, never approvals, and leaves out an invalid optional one", () => {
    const r = environmentForCreate({ connectorId: "c1", model: "m", workingDir: 5, attachments: [{ path: "/a" }], persona: "P", autoApprove: { commands: true } }, connectors);
    expect(r).toEqual({ ok: true, environment: { connectorId: "c1", model: "m", attachments: [{ path: "/a" }], persona: "P" } });
  });
});

describe("creating a chat", () => {
  it("stores the environment chosen on the draft, and logs each item as created", async () => {
    await save({ ...(await load()), connectors: [conn("c1", "m-default"), conn("c2")], defaultPersona: "Builder" });
    const r = await call("POST", [], { id: "new1", connectorId: "c2", model: "m-chosen", workingDir: "/work/here", attachments: [{ path: "/work/extra" }], persona: "Reviewer" });
    expect(r.status).toBe(200);
    expect(r.body.created).toBe(true);
    const chosen = { connectorId: "c2", model: "m-chosen", workingDir: "/work/here", attachments: [{ path: "/work/extra" }], persona: "Reviewer" };
    expect(r.body.environment).toEqual(chosen);
    expect(await onDisk("new1")).toMatchObject({ id: "new1", messages: [], ...chosen });
    expect((await call("GET", ["new1"])).body.model).toBe("m-chosen");
    const lines = (await logLines()).filter((l) => l.chat === "new1");
    expect(lines.map((l) => l.who)).toEqual(["created", "created", "created", "created", "created"]);
    expect(lines.map((l) => l.item)).toEqual(["connectorId", "model", "workingDir", "attachments", "persona"]);
    expect(lines.find((l) => l.item === "model")).toMatchObject({ to: "m-chosen" });
    expect(JSON.stringify(lines)).not.toContain("Reviewer");
  });

  it("takes the default persona when the draft sends none", async () => {
    const r = await call("POST", [], { id: "new2", connectorId: "c1", model: "m" });
    expect(r.status).toBe(200);
    expect(r.body.environment).toMatchObject({ connectorId: "c1", model: "m", persona: "Builder" });
  });

  it.each([
    ["no model", { connectorId: "c1" }, "No model was chosen"],
    ["no connection", { model: "m" }, "No connection was chosen"],
    ["a connection not in Settings", { connectorId: "gone", model: "m" }, "isn't in Settings"],
  ])("refuses %s with a 400 and writes nothing", async (_name, env, words) => {
    const id = `refused-${String(_name).toLowerCase().replace(/\W+/g, "-").replace(/-+$/, "")}`;
    const r = await call("POST", [], { id, ...env });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain(words);
    expect(r.body.error).toContain("wasn't created");
    expect(await onDisk(id).catch(() => null)).toBeNull();
    expect((await logLines()).filter((l) => l.chat === id)).toEqual([]);
  });

  it("lists the wrong fields in the refusal body, both together", async () => {
    const both = await call("POST", [], { id: "refused-both" });
    expect(both.status).toBe(400);
    expect(both.body).toMatchObject({ reason: "environment incomplete", error: expect.stringContaining("wasn't created") });
    expect(both.body.fields).toEqual([
      { field: "connectorId", problem: "missing", message: "No connection was chosen. Choose a connection." },
      { field: "model", problem: "missing", message: "No model was chosen. Choose a model." },
    ]);
    const unknown = await call("POST", [], { id: "refused-unknown", connectorId: "gone", model: "m" });
    expect(unknown.status).toBe(400);
    expect(unknown.body.fields).toEqual([{ field: "connectorId", problem: "unknown", message: 'The connection "gone" isn\'t in Settings. Choose another connection.' }]);
  });

  it("never re-runs for a chat that exists: it is answered as it is and nothing is written", async () => {
    const before = await onDisk("new1");
    const r = await call("POST", [], { id: "new1", connectorId: "c1", model: "other", workingDir: "/other" });
    expect(r.status).toBe(200);
    expect(r.body.created).toBe(false);
    expect(r.body.environment).toMatchObject({ connectorId: "c2", model: "m-chosen", workingDir: "/work/here", persona: "Reviewer" });
    expect(await onDisk("new1")).toEqual(before);
  });

  it("refuses a bad id", async () => {
    expect((await call("POST", [], { id: "../x" })).status).toBe(400);
    expect((await call("POST", [], {})).status).toBe(400);
  });
});

describe("a save never creates a chat or clears a required item", () => {
  it("answers a save of a chat the server doesn't have with a 404 and writes nothing", async () => {
    const r = await call("PUT", ["deleted-while-open"], { messages: [{ role: "user", content: "hi" }], connectorId: "c1", model: "m" });
    expect(r.status).toBe(404);
    expect(r.body.error).toBe("This chat isn't on the server yet, so nothing was saved. It is created when its first message is sent.");
    expect(existsSync(path.join(dataDir(home.dir), "sessions", "deleted-while-open"))).toBe(false);
    expect((await logLines()).filter((l) => l.chat === "deleted-while-open")).toEqual([]);
  });

  it("refuses a save that sets the connection or the model to null or empty text, and writes nothing", async () => {
    await save({ ...(await load()), connectors: [conn("c1")] });
    expect((await call("POST", [], { id: "kept1", connectorId: "c1", model: "m" })).status).toBe(200);
    const before = await onDisk("kept1");
    for (const bad of [{ connectorId: null }, { connectorId: "" }, { model: null }, { model: "" }]) {
      const r = await call("PUT", ["kept1"], { messages: [{ role: "user", content: "hi" }], ...bad });
      expect(r.status).toBe(400);
      expect(r.body.error).toContain("nothing was saved");
      expect(r.body.fields).toEqual([{ field: Object.keys(bad)[0], problem: "missing", message: expect.stringContaining("A save can't clear") }]);
      expect(await onDisk("kept1")).toEqual(before);
    }
    const r = await call("PUT", ["kept1"], { messages: [], model: null });
    expect(r.body.fields).toEqual([{ field: "model", problem: "missing", message: "A save can't clear the model. Choose another model." }]);
  });

  it("keeps the stored environment on a save that sends other values, or leaves them out", async () => {
    const before1 = await onDisk("kept1");
    const r = await call("PUT", ["kept1"], { messages: [], connectorId: "c2", model: "other", workingDir: "/elsewhere" });
    expect(r.status).toBe(200);
    expect(await onDisk("kept1")).toMatchObject({ connectorId: "c1", model: "m" });
    // No folder was chosen at create; the read conversion stores that as null. The save's folder is ignored.
    expect(before1.workingDir ?? null).toBeNull();
    expect((await onDisk("kept1")).workingDir ?? null).toBeNull();
    expect((await call("PUT", ["kept1"], { messages: [] })).status).toBe(200);
    expect(await onDisk("kept1")).toMatchObject({ connectorId: "c1", model: "m" });
  });
});

describe("a chat that is not saved yet", () => {
  it("is answered 'no such chat' together with what a new chat would start with, and nothing is written", async () => {
    await save({ ...(await load()), connectors: [conn("p1", "p-default")], defaultPersona: "Builder" });
    const r = await call("GET", ["never-saved"]);
    expect(r.status).toBe(404);
    expect(r.body.environment).toMatchObject({ connectorId: "p1", model: "p-default" });
    expect(await onDisk("never-saved").catch(() => null)).toBeNull();
  });
});
