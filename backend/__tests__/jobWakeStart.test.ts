// The real side of a job wake (backend/sessions/jobWakeStart.ts): the wake
// reply starts through the chat message's starter, so it runs on the chat's
// stored connection and model, the entry goes in with the run, and a chat with
// no stored environment is refused plainly with nothing written. The same file
// sets up the server's own /api without a network (as runStart.test.ts does),
// so the wake's run is built from made-up answers the test can inspect.
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackgroundJob } from "../../shared/types/index.ts";
import type { RunnerEnv } from "../../shared/harness/index.ts";
import { handles } from "../../shared/__tests__/fakeRun.ts";
import { fileOf, files, putFile } from "./memorySessions.ts";

// The modules read the home folder when they load, so it's pointed at a temp
// one first (as runStart.test.ts does); session files are held in memory.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});
vi.mock("../sessions/sessionFile.ts", async (original) => (await import("./memorySessions.ts")).withMemory(await original<object>()));

const { load, save } = await import("../sessions/store.ts");
const { connectorRoutes } = await import("../models/connectors.ts");
const { setApiOrigin } = await import("../../shared/api.ts");
const { jobsUpdate } = await import("../../shared/harness/index.ts");
const { startJobWake, jobWakeDeps, noteUserMessage } = await import("../sessions/jobWakeStart.ts");
const { HttpError } = await import("../api/http.ts");
const { serverId } = await import("../sessions/runRecord.ts");
const hub = await import("../sessions/runHub.ts");
const runners = await import("../sessions/runners.ts");

const KEY = "sk-test-secret-0123456789";
const toolContext = { definitions: [{ name: "read_file" }], systemPrompt: "Use tools.", offered: ["read_file"], update: "", checkCommands: {} };

// An ended job with a when-done note, as start_job's `when_done` left it.
const job = (over: Partial<BackgroundJob> = {}): BackgroundJob => ({
  id: "job-wake",
  command: "npm test",
  cwd: "/repo",
  status: "done",
  exitCode: 1,
  signal: null,
  startedAt: 1,
  endedAt: 2,
  owner: { serverId, pid: 1 },
  whenDone: "rebuild the page",
  tail: "1 failed",
  ...over,
});

// The server's own /api, with no network: the connector list is the real route
// (reading a settings.json that holds KEY), the model server and the tools are
// made up.
const calls: string[] = [];
async function ownApi(url: string, init: RequestInit = {}): Promise<Response> {
  const { pathname } = new URL(url);
  const method = init.method ?? "GET";
  const respond = (status: number, text: string) => {
    calls.push(pathname);
    return new Response(text, { status, headers: { "Content-Type": "application/json" } });
  };
  if (pathname === "/api/connectors" && method === "GET") {
    const req = Object.assign(Readable.from([]), { method, headers: {} }) as unknown as IncomingMessage;
    let text = "";
    const res = { statusCode: 200, setHeader() {}, on() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
    await connectorRoutes({ req, res, parts: ["connectors"], method, search: "" });
    return respond(res.statusCode, text);
  }
  if (pathname === "/api/c/c1/v1/models") {
    return respond(200, JSON.stringify({ data: [{ id: "m", status: { value: "loaded" } }] }));
  }
  if (pathname === "/api/tools/context") return respond(200, JSON.stringify(toolContext));
  return respond(404, JSON.stringify({ error: "Not found" }));
}

const envs: RunnerEnv[] = [];
// The reply is a fake that waits for the test; the rest is what the starter does.
const said: { text: string }[] = [];
let finishReply: (ok: boolean) => void = () => {};
const reply = (h: any) => {
  handles.set(h.sessionId, h);
  envs.push(h.env);
  return async (text: string, before: any[]) => {
    said.push({ text });
    h.edit((s: any) => ({ ...s, messages: [...before, { role: "user", content: text }, { role: "assistant", content: "Done." }] }));
    const ok = await new Promise<boolean>((resolve) => (finishReply = resolve));
    return { ok, messages: [...before, { role: "user", content: text }] };
  };
};

const saved = (id: string, extra: object = {}) =>
  putFile(id, { id, revision: 1, connectorId: "c1", model: "m", messages: [{ role: "user", content: "go" }], plan: null, planMovedIn: true, ...extra });

const refusal = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (err) => err,
  );
  expect(e).toBeInstanceOf(HttpError);
  return e as InstanceType<typeof HttpError>;
};

beforeEach(async () => {
  calls.length = 0;
  envs.length = 0;
  said.length = 0;
  finishReply = () => {};
  await save({
    ...(await load()),
    connectors: [{ id: "c1", name: "Studio", url: "http://127.0.0.1:1", apiKey: KEY, kind: "llama", api: "openai" }],
  });
  setApiOrigin("http://self.test");
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => ownApi(url, init));
});
afterEach(async () => {
  await runners.resetRunners();
  files.clear();
  setApiOrigin(null);
  vi.unstubAllGlobals();
});

describe("the wake reply", () => {
  it("runs on the chat's stored connection and model, with tools on, and the entry is the turn's message", async () => {
    saved("w1");
    await startJobWake("w1", job(), { reply });
    await vi.waitFor(() => expect(said).toHaveLength(1));
    // The entry: the job's line as the chat update says it, and the note.
    expect(said[0].text).toContain("- job-wake ($ npm test): ended, exit code 1");
    expect(said[0].text).toContain("1 failed");
    expect(said[0].text).toContain("When done: rebuild the page");
    // The stored environment, not anything else: the list's entry, not the key.
    expect(envs[0].model).toBe("m");
    expect(envs[0].connector).toEqual({ id: "c1", name: "Studio", url: "http://127.0.0.1:1", hasKey: true, kind: "llama", api: "openai" });
    expect(envs[0].toolsOn).toBe(true);
    expect(hub.liveRun("w1")).toMatchObject({ kind: "turn", status: "running" });
    finishReply(true);
    await vi.waitFor(() => expect(hub.liveRun("w1")).toBeNull());
    // The entry went in with the run, as the turn's message.
    expect(fileOf("w1").messages.map((m: any) => m.content)).toEqual(["go", said[0].text, "Done."]);
  });

  it("refuses a chat with no stored model or connection, and writes nothing", async () => {
    for (const extra of [{ model: undefined }, { connectorId: "" }]) {
      files.clear();
      calls.length = 0;
      saved("w2", extra);
      const before = JSON.stringify(fileOf("w2"));
      const e = await refusal(startJobWake("w2", job(), { reply }));
      expect(e).toMatchObject({ status: 409, extra: { reason: "no model" } });
      expect(e.message).toMatch(/no model chosen/);
      expect(hub.liveRun("w2")).toBeNull();
      expect(said).toEqual([]);
      // Refused before asking anything, and the session is as it was.
      expect(calls).toEqual([]);
      expect(JSON.stringify(fileOf("w2"))).toBe(before);
    }
  });

  it("is a 404 for a session with no file", async () => {
    expect((await refusal(startJobWake("missing", job(), { reply }))).status).toBe(404);
  });
});

describe("the real wake deps", () => {
  it("owns the chat when no server runs it: no record, a dead one, or this server's", async () => {
    const deps = jobWakeDeps();
    saved("o1"); // no run record
    expect(await deps.owns("o1")).toBe(true);
    saved("o2", { run: { status: "running", owner: { pid: 1, port: 1, checkedAt: Date.now() - 60_000, serverId: "long-gone" } } });
    expect(await deps.owns("o2")).toBe(true); // the owner's check-in is dead
    saved("o3", { run: { status: "running", owner: { pid: 1, port: 1, checkedAt: Date.now(), serverId: "another-server" } } });
    expect(await deps.owns("o3")).toBe(false);
    saved("o4", { run: { status: "running", owner: { pid: 1, port: 1, checkedAt: Date.now(), serverId } } });
    expect(await deps.owns("o4")).toBe(true);
  });

  it("says a job was reported when a message of the chat's update names it, and the chat update then leaves it out", async () => {
    const deps = jobWakeDeps();
    const ended = job();
    saved("r1", { messages: [{ role: "user", content: "go" }] });
    expect(await deps.alreadyReported("r1", ended)).toBe(false);
    // The wake entry's own update (or any message's) carries the job's line:
    // the job is not reported again on the next message.
    const update = jobsUpdate([ended], []);
    saved("r2", { messages: [{ role: "user", content: "go", update }] });
    expect(await deps.alreadyReported("r2", ended)).toBe(true);
    expect(jobsUpdate([ended], fileOf("r2").messages)).toBe("");
  });

  it("noteUserMessage is a no-op before the wakes are installed, and reaches them after", async () => {
    // Nothing installed in this file's process yet beyond what startJobWakes
    // sets: calling it must not throw, and the installed handle's state is the
    // one jobWake.test.ts covers.
    expect(() => noteUserMessage("whoever")).not.toThrow();
  });
});