// The one way a server test makes a chat: the server's create step
// (POST /api/sessions), with a test connection and model, as the page does at
// a draft's first Send. A save (PUT) never creates a chat, so a test that needs
// a saved chat creates it here first, then saves the rest.
//
// The test file must point os.homedir at a temp folder before this runs (see
// worktree.test.ts); the server modules are loaded only when a function here is
// called, so they see that folder.
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

export const TEST_CONNECTOR = "test-conn";
export const TEST_MODEL = "test-model";

// What the create step takes from a body; the rest goes to the save.
const CREATE_KEYS = ["connectorId", "model", "workingDir", "attachments", "persona"] as const;

export interface Answer {
  status: number;
  body: any;
}

// Calls the session routes in this process, the way the server would.
export async function sessionCall(method: string, parts: string[], body?: unknown): Promise<Answer> {
  const { HttpError } = await import("../api/http.ts");
  const { sessionRoutes } = await import("../sessions/sessions.ts");
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  try {
    await sessionRoutes({ req, res, parts: ["sessions", ...parts], method, search: "" });
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { ...e.extra, error: e.message } };
    throw e;
  }
  return { status: res.statusCode, body: text ? JSON.parse(text) : null };
}

// Makes sure Settings has the test connection, keeping any the test saved.
export async function ensureTestConnector(id = TEST_CONNECTOR): Promise<void> {
  const { load, save } = await import("../sessions/store.ts");
  const store = await load();
  if (store.connectors.some((c: { id: string }) => c.id === id)) return;
  await save({ ...store, connectors: [...store.connectors, { id, name: id, url: "http://127.0.0.1:1", apiKey: "", kind: "llama" }] });
}

// Creates a chat through the create step only. `environment` overrides the test
// connection and model, and may add a folder, attached folders and a persona.
// Throws if the create step refuses, so a test never runs on a missing chat.
export async function createChat(id: string, environment: Record<string, unknown> = {}): Promise<Answer> {
  const connectorId = (environment.connectorId as string | undefined) ?? TEST_CONNECTOR;
  if (connectorId === TEST_CONNECTOR) await ensureTestConnector();
  const r = await sessionCall("POST", [], { id, connectorId, model: TEST_MODEL, ...environment });
  if (r.status !== 200) throw new Error(`creating chat ${id} was refused (${r.status}): ${r.body?.error}`);
  return r;
}

// Creates the chat unless it is already saved, for a test whose own save
// helper is called for both the first and later saves (over HTTP, say).
export async function ensureChat(id: string, environment: Record<string, unknown> = {}): Promise<void> {
  if ((await sessionCall("GET", [id])).status === 404) await createChat(id, environment);
}

// Creates a chat, then saves the rest of `body` with PUT, as the page does
// after the first Send. Environment items in `body` go to the create step; the
// persona is sent with the save too, as the page's copy carries it. Approvals
// (autoApprove) go through their own command, since neither create nor save
// sets them. Answers the save's answer.
export async function createAndSave(id: string, body: Record<string, unknown> = {}): Promise<Answer> {
  const environment: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    const created = (CREATE_KEYS as readonly string[]).includes(k);
    if (created) environment[k] = v;
    if (k === "autoApprove") continue;
    if (!created || k === "persona") rest[k] = v;
  }
  await createChat(id, environment);
  if (body.autoApprove !== undefined) {
    const r = await sessionCall("POST", [id, "environment"], { item: "autoApprove", value: body.autoApprove });
    if (r.status !== 200) throw new Error(`setting approvals of ${id} was refused (${r.status}): ${r.body?.error}`);
  }
  return sessionCall("PUT", [id], { id, messages: [], ...rest });
}
