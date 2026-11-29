import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, fieldProblemsOf, forgetRevisions } from "../../shared/api";
import type { Session } from "../../shared/types/index";
import { createEnvironmentOf, holdForSend, saveIfHeld } from "../state/chatOnServer";

const session = (id: string, extra: Partial<Session> = {}): Session => ({
  id,
  title: "T",
  model: "m-1",
  connectorId: "c-1",
  messages: [],
  contextStart: 0,
  attachments: [],
  workingDir: "/work",
  usage: null,
  failed: null,
  plan: null,
  ...extra,
});

const NOT_ON_SERVER = { status: 404, body: { error: "This chat isn't on the server yet, so nothing was saved.", reason: "no such chat" } };

// Answers each fetch with the next reply and keeps what was sent.
function serve(...replies: { status?: number; body: unknown }[]) {
  const sent: { method: string; url: string; body: any }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const r = replies.shift();
      if (!r) throw new Error(`unexpected ${init.method} ${url}`);
      const status = r.status ?? 200;
      return { ok: status < 400, status, statusText: "", json: async () => r.body } as Response;
    }),
  );
  return sent;
}

const env = (s: Session) => createEnvironmentOf(s, { connectorId: s.connectorId, model: s.model });

beforeEach(() => forgetRevisions());
afterEach(() => vi.unstubAllGlobals());

describe("a draft lives in the browser", () => {
  it("is never saved", async () => {
    const sent = serve();
    expect(await saveIfHeld(session("d"), false)).toBe("draft");
    expect(sent).toEqual([]);
  });

  it("becomes a chat at its first Send only through the create step, with the choice on the page", async () => {
    const sent = serve({ body: { id: "d", revision: 1, created: true, environment: {} } }, { body: { id: "d", revision: 2 } });
    const s = session("d", { persona: "plain" });
    const r = await holdForSend(s, { held: false, inSync: false, environment: env(s) });
    expect(r.created).toBe(true);
    expect(sent.map((x) => `${x.method} ${x.url}`)).toEqual(["POST /api/sessions", "PUT /api/sessions/d"]);
    expect(sent[0].body).toEqual({ id: "d", connectorId: "c-1", model: "m-1", workingDir: "/work", attachments: [], persona: "plain" });
    // The save after it carries the revision the create answered, and no model or connection.
    expect(sent[1].body.revision).toBe(1);
    expect(sent[1].body).not.toHaveProperty("model");
    expect(sent[1].body).not.toHaveProperty("connectorId");
  });

  it("sends nothing when the create step refuses, and the refusal is the server's message", async () => {
    const sent = serve({ status: 400, body: { error: "No model was chosen, so the chat wasn't created. Choose a model and send again." } });
    const s = session("d", { model: undefined });
    const err = await holdForSend(s, { held: false, inSync: false, environment: env(s) }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toMatch(/wasn't created/);
    expect(sent).toHaveLength(1);
    expect(sent[0].body.model).toBeNull();
  });
});

describe("a refusal names the fields to fix", () => {
  const BOTH = [
    { field: "connectorId", problem: "missing", message: "No connection was chosen." },
    { field: "model", problem: "missing", message: "No model was chosen." },
  ];

  it("a refused create gives both field problems, with the plain message kept", async () => {
    serve({ status: 400, body: { error: "No connection or model was chosen, so the chat wasn't created.", fields: BOTH } });
    const s = session("d", { model: undefined, connectorId: undefined });
    const err = await holdForSend(s, { held: false, inSync: false, environment: env(s) }).catch((e) => e);
    expect(err.message).toMatch(/wasn't created/);
    expect(fieldProblemsOf(err)).toEqual(BOTH);
  });

  it("keeps entries with field or problem names it doesn't know", () => {
    const later = { field: "workingDir", problem: "not a folder", message: "That folder is gone." };
    expect(fieldProblemsOf(new ApiError("x", 400, { fields: [later] }))).toEqual([later]);
  });

  it("answers nothing for a missing or malformed list", () => {
    expect(fieldProblemsOf(new ApiError("x", 400, {}))).toEqual([]);
    expect(fieldProblemsOf(new ApiError("x", 400, { fields: "model" }))).toEqual([]);
    expect(fieldProblemsOf(new ApiError("x", 400, { fields: [null, 3, { field: "model" }, { field: 1, problem: "missing", message: "m" }] }))).toEqual([]);
    expect(fieldProblemsOf(new Error("plain"))).toEqual([]);
    expect(fieldProblemsOf(undefined)).toEqual([]);
  });
});

describe("a chat the server holds", () => {
  it("is saved without its model and connection, and never created again", async () => {
    const sent = serve({ body: { id: "a", revision: 3 } });
    const r = await saveIfHeld(session("a"), true);
    expect(r).toMatchObject({ row: { id: "a" } });
    expect(sent.map((x) => x.method)).toEqual(["PUT"]);
    expect(sent[0].body).not.toHaveProperty("model");
  });

  it("isn't sent again before a message when the server already has this copy", async () => {
    const sent = serve();
    const s = session("a");
    expect(await holdForSend(s, { held: true, inSync: true, environment: env(s) })).toEqual({ row: null, created: false });
    expect(sent).toEqual([]);
  });
});

describe("a chat deleted while it was open", () => {
  it("is a draft again after a save: nothing recreates it", async () => {
    const sent = serve(NOT_ON_SERVER);
    expect(await saveIfHeld(session("a", { messages: [{ role: "user", content: "hi" }] }), true)).toBe("gone");
    expect(sent.map((x) => x.method)).toEqual(["PUT"]);
  });

  it("goes through the create step when a message is then sent from it", async () => {
    const sent = serve(NOT_ON_SERVER, { body: { id: "a", revision: 1, created: true, environment: {} } }, { body: { id: "a", revision: 2 } });
    const s = session("a", { messages: [{ role: "user", content: "hi" }] });
    // The page still thought the server held it; the save says otherwise.
    const r = await holdForSend(s, { held: true, inSync: false, environment: env(s) });
    expect(sent.map((x) => `${x.method} ${x.url}`)).toEqual(["PUT /api/sessions/a", "POST /api/sessions", "PUT /api/sessions/a"]);
    expect(sent[1].body).toMatchObject({ connectorId: "c-1", model: "m-1" });
    expect(r.created).toBe(true);
  });

  it("then sends nothing if it has no model to be created with", async () => {
    const sent = serve(NOT_ON_SERVER, { status: 400, body: { error: "No model was chosen, so the chat wasn't created. Choose a model and send again." } });
    const s = session("a", { model: "" });
    const err = await holdForSend(s, { held: true, inSync: false, environment: env(s) }).catch((e) => e);
    expect(err.message).toMatch(/wasn't created/);
    expect(sent.map((x) => x.method)).toEqual(["PUT", "POST"]);
  });

  it("other refusals of a save are passed on, not taken as a deleted chat", async () => {
    serve({ status: 409, body: { error: "changed elsewhere", reason: "stale revision" } });
    const err = await saveIfHeld(session("a"), true).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(409);
  });
});
