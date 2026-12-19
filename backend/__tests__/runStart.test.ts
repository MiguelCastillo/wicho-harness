import type { IncomingMessage, ServerResponse } from "node:http";
import { dataDir } from "../platform/dataDir.ts";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunnerEnv } from "../../shared/harness/index.ts";
import type { HubEvent } from "../sessions/runHub.ts";
import { fakeRun, finish, handles, makeSession, resetFakes } from "../../shared/__tests__/fakeRun.ts";
import { fileOf, files, putFile } from "./memorySessions.ts";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests write their own settings.json (with a made-up key),
// never the real one. Session files are held in memory (see memorySessions.ts).
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});
vi.mock("../sessions/sessionFile.ts", async (original) => (await import("./memorySessions.ts")).withMemory(await original<object>()));
// The step framing file's text, as a test sets it (the shipped file stays as
// it is), and how many times it was read.
const framing = vi.hoisted(() => ({ text: "", reads: 0 }));
vi.mock("../prompt/stepFraming.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../prompt/stepFraming.ts")>();
  return { ...actual, stepFraming: async () => (framing.reads++, { text: framing.text }) };
});

const { load, save } = await import("../sessions/store.ts");
const { toolRoutes } = await import("../tools/tools.ts");
const { connectorRoutes } = await import("../models/connectors.ts");
const { setApiOrigin } = await import("../../shared/api.ts");
const { startFromOptions, startTurnFromOptions } = await import("../sessions/runStart.ts");
const { HttpError } = await import("../api/http.ts");
const hub = await import("../sessions/runHub.ts");
const runners = await import("../sessions/runners.ts");

const KEY = "sk-test-secret-0123456789";
const options = { connectorId: "c1", model: "m", toolsOn: true, modelOptions: {} };
const toolContext = { definitions: [{ name: "read_file" }], systemPrompt: "Use tools.", offered: ["read_file"], update: "", checkCommands: {} };

// The server's own /api, with no network: the connector list is the real route
// (reading a settings.json that holds KEY), the model server and the tools are
// made up. Every request is kept, to see what a run sends.
interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  answer: string;
}
const calls: Call[] = [];
let modelsStatus = 200;
// On: the tools' answer is the server's real one, not the made-up toolContext.
let realContext = false;

async function ownApi(url: string, init: RequestInit = {}): Promise<Response> {
  const { pathname, search } = new URL(url);
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? init.body : "";
  const headers = Object.fromEntries(Object.entries((init.headers as Record<string, string>) ?? {}));
  const respond = (status: number, text: string) => {
    calls.push({ url: pathname + search, method, headers, body, answer: text });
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
    return modelsStatus === 200
      ? respond(200, JSON.stringify({ data: [{ id: "m", status: { value: "loaded" } }] }))
      : respond(modelsStatus, JSON.stringify({ error: "Can't reach Studio: connection refused" }));
  }
  if (pathname === "/api/tools/context" && realContext) {
    // The server's real answer, built from the step framing the test set.
    const req = Readable.from([Buffer.from(body)]) as unknown as IncomingMessage;
    let text = "";
    const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
    await toolRoutes({ req, res, parts: ["tools", "context"], method: "POST", search: "" });
    return respond(res.statusCode, text);
  }
  if (pathname === "/api/tools/context") return respond(200, JSON.stringify(toolContext));
  return respond(404, JSON.stringify({ error: "Not found" }));
}

const envs: RunnerEnv[] = [];
// No model: the run and the reply are fakes, the rest is what the command does.
const fakes = {
  run: (id: string) => (cb: Parameters<typeof fakeRun>[1]) => fakeRun(id, cb),
  reply: (h: any) => {
    handles.set(h.sessionId, h);
    envs.push(h.env);
    return async (_text: string, before: any) => ({ ok: true, messages: before });
  },
};
const start = (id: string, o = options) => startFromOptions(id, o, { run: fakes.run(id), reply: fakes.reply });
// A plan that was moved in already, so a run starts it where it is (a plan that
// hasn't started moves to a thread: see the tests of that below).
const saved = (id: string, extra: object = {}) => putFile(id, { ...makeSession(id, 2), connectorId: "c1", revision: 1, planMovedIn: true, ...extra });
const refusal = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (err) => err,
  );
  expect(e).toBeInstanceOf(HttpError);
  return e as InstanceType<typeof HttpError>;
};

let events: HubEvent[] = [];
let unsubscribe = () => {};

beforeEach(async () => {
  resetFakes();
  calls.length = 0;
  envs.length = 0;
  modelsStatus = 200;
  realContext = false;
  framing.text = "";
  framing.reads = 0;
  await save({
    ...(await load()),
    experiments: { progressNotes: false, planWorktrees: false },
    connectors: [{ id: "c1", name: "Studio", url: "http://127.0.0.1:1", apiKey: KEY, kind: "llama", api: "openai" }],
  });
  setApiOrigin("http://self.test");
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => ownApi(url, init));
  events = [];
  unsubscribe = hub.subscribe((e) => events.push(e));
});
afterEach(async () => {
  unsubscribe();
  await runners.resetRunners();
  files.clear();
  setApiOrigin(null);
  vi.unstubAllGlobals();
});

describe("the run command's starter", () => {
  // The thinking level comes from the model's own settings now; an old
  // connector-wide level left in settings.json is not read.
  it("never hands the run a reasoning effort, even when an old file still holds one", async () => {
    saved("re1");
    await start("re1");
    expect(envs[0]).not.toHaveProperty("reasoningEffort");
    const settings = await load();
    await save({ ...settings, preferences: { ...settings.preferences, reasoningEffort: "low" } as typeof settings.preferences });
    try {
      saved("re2");
      await start("re2");
      expect(envs[1]).not.toHaveProperty("reasoningEffort");
    } finally {
      await save({ ...settings });
    }
  });
  it("hands the saved smart trimming to the plan run, on by default, and no step context", async () => {
    saved("st1");
    await start("st1");
    expect(envs[0]!.smartTrimming).toBe(true);
    expect(envs[0]).not.toHaveProperty("stepContext");
    const settings = await load();
    await save({ ...settings, preferences: { ...settings.preferences, smartTrimming: false } });
    try {
      saved("st2");
      await start("st2");
      expect(envs[1]!.smartTrimming).toBe(false);
    } finally {
      await save({ ...settings });
    }
  });
  it("runs the single check by default and names its kind, and no verification when the saved verification kind is off", async () => {
    saved("ac1");
    await start("ac1");
    expect(envs[0]!.verifyAnswers).toBe(true);
    expect(envs[0]!.verificationKind).toBe("singleCheck");
    const settings = await load();
    await save({ ...settings, preferences: { ...settings.preferences, answerVerification: "off" } });
    try {
      saved("ac2");
      await start("ac2");
      expect(envs[1]!.verifyAnswers).toBe(false);
      expect(envs[1]!).not.toHaveProperty("verificationKind");
      await save({ ...settings, preferences: { ...settings.preferences, answerVerification: "singleCheck" } });
      saved("ac3");
      await start("ac3");
      expect(envs[2]!.verifyAnswers).toBe(true);
      expect(envs[2]!.verificationKind).toBe("singleCheck");
    } finally {
      await save({ ...settings });
    }
  });
  it("checks plan steps by default, and not when the saved step check is off; an unknown id reads as on", async () => {
    saved("stc1");
    await start("stc1");
    expect(envs[0]!.checkSteps).toBe(true);
    const settings = await load();
    await save({ ...settings, preferences: { ...settings.preferences, stepCheck: "off" } });
    try {
      saved("stc2");
      await start("stc2");
      expect(envs[1]!.checkSteps).toBe(false);
      await save({ ...settings, preferences: { ...settings.preferences, stepCheck: "fromANewerVersion" } as any });
      saved("stc3");
      await start("stc3");
      expect(envs[2]!.checkSteps).toBe(true);
    } finally {
      await save({ ...settings });
    }
  });

  it("builds the run from the page's choices, the saved session and the server's own answers", async () => {
    saved("a", { workingDir: "/work/app", attachments: [{ path: "/work/notes.txt", kind: "file", source: "manual" }] });
    await start("a");

    const env = envs[0]!;
    expect(env.model).toBe("m");
    expect(env).toMatchObject({ toolsOn: true, modelOptions: {} });
    // The connector is the list's entry: that a key is set, not the key.
    expect(env.connector).toEqual({ id: "c1", name: "Studio", url: "http://127.0.0.1:1", hasKey: true, kind: "llama", api: "openai" });
    expect(env.models.map((m) => m.id)).toEqual(["m"]);
    expect(env.toolContext).toEqual(toolContext);
    // The tools were asked for with the session's working directory and its own attachments, and the working directory as the prompt's.
    const context = calls.find((c) => c.url === "/api/tools/context")!;
    expect(JSON.parse(context.body)).toEqual({ workingDir: "/work/app", attachments: ["/work/notes.txt"], promptDir: "/work/app", chatId: "a", forSteps: true });
    expect(hub.liveRun("a")).toMatchObject({ status: "running" });
  });

  it("keeps the prompt's folder a session already fixed, even none", async () => {
    saved("a", { promptDir: null, workingDir: "/work/app", attachments: [{ path: "/work/notes.txt", kind: "file", source: "manual" }] });
    await start("a");
    const context = calls.find((c) => c.url === "/api/tools/context")!;
    expect(JSON.parse(context.body)).toEqual({ workingDir: "/work/app", attachments: ["/work/notes.txt"], promptDir: null, chatId: "a", forSteps: true });
  });

  it("has no working directory, and so no prompt folder, when a folder is only attached", async () => {
    saved("a", { workingDir: null, attachments: [{ path: "/work/app", kind: "folder", source: "manual" }] });
    await start("a");
    const context = calls.find((c) => c.url === "/api/tools/context")!;
    expect(JSON.parse(context.body)).toEqual({ workingDir: null, attachments: ["/work/app"], promptDir: null, chatId: "a", forSteps: true });
  });

  it("holds no key anywhere: not in the run, its events, its requests or the saved session", async () => {
    saved("a");
    await start("a");
    await vi.waitFor(() => expect(hub.liveRun("a")?.streaming).toBe(true));
    // Something to see in the events: step changes, a status change, a save.
    finish("a", "s1");
    await vi.waitFor(() => expect(fileOf("a").plan[0].status).toBe("done"));
    finish("a", "s2");
    await vi.waitFor(() => expect(hub.liveRun("a")).toBeNull());
    await vi.waitFor(() => expect(events.some((e) => e.type === "status" && (e.data as any).run === null)).toBe(true));

    expect(events.length).toBeGreaterThan(3);
    expect(JSON.stringify(events)).not.toContain(KEY);
    expect(JSON.stringify(envs)).not.toContain(KEY);
    expect(JSON.stringify(fileOf("a"))).not.toContain(KEY);
    expect(fileOf("a")).not.toHaveProperty("apiKey");
    // The run's own requests carry no key, and none of the answers it read had one:
    // the proxy adds it, upstream, where the run never sees it.
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const c of calls) {
      expect(JSON.stringify(c)).not.toContain(KEY);
      expect(Object.keys(c.headers).map((h) => h.toLowerCase())).not.toContain("authorization");
      expect(Object.keys(c.headers).map((h) => h.toLowerCase())).not.toContain("x-api-key");
    }
    // The key is in the settings the test wrote, so the check above could have failed.
    expect(JSON.stringify(await load())).toContain(KEY);
  });

  it("refuses a server that isn't in the list, and starts nothing", async () => {
    saved("a", { connectorId: "gone" });
    const e = await refusal(start("a"));
    expect(e.status).toBe(409);
    expect(e.extra.reason).toBe("no connector");
    expect(e.extra.fields).toEqual([{ field: "connectorId", problem: "unknown", message: 'The connection "gone" isn\'t in Settings. Choose another connection.' }]);
    expect(e.message).toMatch(/isn't in your list/);
    expect(hub.liveRun("a")).toBeNull();
    expect(calls.map((c) => c.url)).toEqual(["/api/connectors"]);
  });

  it("says plainly when the model server can't be reached, and starts nothing", async () => {
    saved("a");
    modelsStatus = 502;
    const e = await refusal(start("a"));
    expect(e.status).toBe(502);
    expect(e.extra.reason).toBe("unreachable");
    expect(e.message).toBe("The plan didn't start: couldn't ask Studio for its models. Can't reach Studio: connection refused");
    expect(hub.liveRun("a")).toBeNull();
  });

  it("says plainly when the server itself can't be reached", async () => {
    saved("a");
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    const e = await refusal(start("a"));
    expect(e).toMatchObject({ status: 502, message: "The plan didn't start: couldn't read the list of servers. Can't reach the wicho server." });
  });

  it("refuses a second start before asking anything", async () => {
    saved("a");
    await start("a");
    calls.length = 0;
    const e = await refusal(start("a"));
    expect(e).toMatchObject({ status: 409, extra: { reason: "already running" } });
    expect(calls).toEqual([]);
  });

  it("says when there is no such session, or no step left", async () => {
    expect((await refusal(start("missing"))).status).toBe(404);
    putFile("done", { ...makeSession("done", 1), connectorId: "c1", plan: [{ id: "s1", text: "x", status: "done" }] });
    expect(await refusal(start("done"))).toMatchObject({ status: 409, extra: { reason: "nothing to run" } });
    expect(hub.liveRun("done")).toBeNull();
  });

  it("starts a plan whose only open step failed or waits, as the card's Continue offers", async () => {
    for (const status of ["failed", "waiting"]) {
      const id = `last-${status}`;
      putFile(id, {
        ...makeSession(id, 2),
        connectorId: "c1",
        revision: 1,
        planMovedIn: true,
        plan: [
          { id: "s1", text: "a", status: "done" },
          { id: "s2", text: "b", status },
        ],
      });
      // Accepted, not refused with "nothing to run". (The fake run only walks
      // pending steps, so it ends at once; the real one starts at the first
      // step that isn't done.)
      expect(await start(id)).toEqual({ sessionId: id });
    }
  });

  it("still refuses a plan whose next open step is disputed: it waits for the user", async () => {
    putFile("disputed", {
      ...makeSession("disputed", 2),
      connectorId: "c1",
      revision: 1,
      planMovedIn: true,
      plan: [
        { id: "s1", text: "a", status: "done" },
        { id: "s2", text: "b", status: "disputed" },
      ],
    });
    expect(await refusal(start("disputed"))).toMatchObject({ status: 409, extra: { reason: "nothing to run" } });
    expect(hub.liveRun("disputed")).toBeNull();
  });

  it("answers with the session it runs in: the one it was sent to", async () => {
    saved("a");
    expect(await start("a")).toEqual({ sessionId: "a" });
  });
});

describe("the message command's starter for a chat reply", () => {
  const turnOptions = { ...options, planning: false };
  const said: { text: string; before: any[]; planning?: boolean }[] = [];
  let finishReply: (ok: boolean) => void = () => {};
  // The reply is a fake that waits for the test; the rest is what the starter does.
  const reply = (h: any) => {
    handles.set(h.sessionId, h);
    envs.push(h.env);
    return async (text: string, before: any[], opts: { planning?: boolean } = {}) => {
      said.push({ text, before, planning: opts.planning });
      const messages = [...before, { role: "user", content: text }, { role: "assistant", content: "Fine." }];
      h.edit((s: any) => ({ ...s, messages }));
      const ok = await new Promise<boolean>((resolve) => (finishReply = resolve));
      return { ok, messages };
    };
  };
  const chat = (id: string, text: string, o = turnOptions) => startTurnFromOptions(id, text, o, { reply });
  const history = [
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hello!" },
  ];

  beforeEach(() => {
    said.length = 0;
    finishReply = () => {};
  });

  it("builds the reply's run from the page's choices and the saved session, and sends the text with its history", async () => {
    saved("a", { plan: null, messages: history, workingDir: "/work/app", attachments: [{ path: "/work/notes.txt", kind: "file", source: "manual" }] });
    await chat("a", "And now?");
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(said[0]).toEqual({ text: "And now?", before: history, planning: false });
    expect(envs[0]).toMatchObject({ model: "m", toolsOn: true, modelOptions: {} });
    // The connector is the list's entry: that a key is set, not the key.
    expect(envs[0].connector).toEqual({ id: "c1", name: "Studio", url: "http://127.0.0.1:1", hasKey: true, kind: "llama", api: "openai" });
    const context = calls.find((c) => c.url === "/api/tools/context")!;
    expect(JSON.parse(context.body)).toEqual({ workingDir: "/work/app", attachments: ["/work/notes.txt"], promptDir: "/work/app", chatId: "a", forSteps: true });
    expect(hub.liveRun("a")).toMatchObject({ kind: "turn", status: "running" });
    finishReply(true);
    await vi.waitFor(() => expect(hub.liveRun("a")).toBeNull());
    expect(fileOf("a").messages.map((m: any) => m.content)).toEqual(["Hi", "Hello!", "And now?", "Fine."]);
  });

  it("hands the saved smart trimming to the chat reply, read when it starts", async () => {
    saved("a", { plan: null, messages: history });
    await chat("a", "Trim?");
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(envs[0]!.smartTrimming).toBe(true);
    finishReply(true);
    await vi.waitFor(() => expect(hub.liveRun("a")).toBeNull());
    const settings = await load();
    await save({ ...settings, preferences: { ...settings.preferences, smartTrimming: false } });
    try {
      await chat("a", "And now?");
      await vi.waitFor(() => expect(said).toHaveLength(2));
      expect(envs[1]!.smartTrimming).toBe(false);
      finishReply(true);
      await vi.waitFor(() => expect(hub.liveRun("a")).toBeNull());
    } finally {
      await save({ ...settings });
    }
  });

  it("passes the planning switch on", async () => {
    saved("a", { plan: null, messages: history });
    await chat("a", "Plan it", { ...turnOptions, planning: true });
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(said[0].planning).toBe(true);
    finishReply(true);
    await vi.waitFor(() => expect(hub.liveRun("a")).toBeNull());
  });

  it("holds no key anywhere", async () => {
    saved("a", { plan: null, messages: history });
    await chat("a", "Hello");
    await vi.waitFor(() => expect(said).toHaveLength(1));
    finishReply(true);
    await vi.waitFor(() => expect(hub.liveRun("a")).toBeNull());
    expect(JSON.stringify(events)).not.toContain(KEY);
    expect(JSON.stringify(envs)).not.toContain(KEY);
    expect(JSON.stringify(fileOf("a"))).not.toContain(KEY);
    for (const c of calls) expect(JSON.stringify(c)).not.toContain(KEY);
  });

  it("refuses a server that isn't in the list, and starts nothing", async () => {
    saved("a", { plan: null, messages: history, connectorId: "gone" });
    const e = await refusal(chat("a", "Hello"));
    expect(e).toMatchObject({ status: 409, extra: { reason: "no connector" } });
    expect(hub.liveRun("a")).toBeNull();
    expect(said).toEqual([]);
  });

  it("runs on the chat's stored connection and model, not the ones the page sent", async () => {
    // A second connection in Settings, so the page's choice is a real one that could have been taken.
    const settings = await load();
    await save({ ...settings, connectors: [...settings.connectors, { id: "c2", name: "Other", url: "http://127.0.0.1:2", apiKey: "", kind: "llama", api: "openai" }] });
    saved("a", { plan: null, messages: history });
    await chat("a", "Hello", { ...turnOptions, connectorId: "c2", model: "page-model" });
    await vi.waitFor(() => expect(said).toHaveLength(1));
    expect(envs[0].model).toBe("m");
    expect(envs[0].connector!.id).toBe("c1");
    // The models were asked of the stored connection only.
    expect(calls.some((c) => c.url.startsWith("/api/c/c2/"))).toBe(false);
    finishReply(true);
    await vi.waitFor(() => expect(hub.liveRun("a")).toBeNull());
  });

  it("a chat with no stored model or connection is refused and sends nothing upstream", async () => {
    for (const extra of [{ model: undefined }, { model: "" }, { connectorId: undefined }, { connectorId: "" }]) {
      files.clear();
      calls.length = 0;
      saved("a", { plan: null, messages: history, ...extra });
      const e = await refusal(chat("a", "Hello"));
      expect(e).toMatchObject({ status: 409, extra: { reason: "no model" } });
      expect(e.message).toBe("This chat has no model chosen, so nothing was sent. Choose a model and send again.");
      expect(calls).toEqual([]);
      expect(said).toEqual([]);
      expect(hub.liveRun("a")).toBeNull();
    }
  });

  it("says plainly when the model server can't be reached, and starts nothing", async () => {
    saved("a", { plan: null, messages: history });
    modelsStatus = 502;
    const e = await refusal(chat("a", "Hello"));
    expect(e).toMatchObject({ status: 502, extra: { reason: "unreachable" } });
    expect(hub.liveRun("a")).toBeNull();
  });

  it("is refused while a reply or a plan already runs, and says the text is still in the box", async () => {
    saved("a", { plan: null, messages: history });
    await chat("a", "First");
    await vi.waitFor(() => expect(said).toHaveLength(1));
    const e = await refusal(chat("a", "Second"));
    expect(e).toMatchObject({ status: 409, extra: { reason: "already running" } });
    expect(e.message).toMatch(/still in the box/);
    expect(said).toHaveLength(1);
    finishReply(true);
    await vi.waitFor(() => expect(hub.liveRun("a")).toBeNull());
  });

  it("is a 404 for a session with no file", async () => {
    expect((await refusal(chat("missing", "Hello"))).status).toBe(404);
  });
});

describe("a plan that hasn't started", () => {
  const request = { role: "user", content: "Please do two things" };
  // The thread's first message is the plan's goal sentence, not the request.
  const goal = { role: "user", content: "Do two things" };
  const fresh = (id: string, extra: object = {}) =>
    saved(id, {
      planMovedIn: false,
      connectorId: "c1",
      model: "m",
      // The assistant's turn is the one whose create_plan call (call-1) wrote the plan.
      messages: [request, { role: "assistant", content: "Here is a plan.", toolCalls: [{ id: "call-1", name: "create_plan", arguments: "{}" }] }],
      planSummary: "Do two things",
      planAnchor: "call-1",
      workingDir: "/work/app", attachments: [{ path: "/work/notes.txt", kind: "file", source: "manual" }],
      ...extra,
    });
  // The run is the fake's, bound to the thread the test expects.
  const startThread = (id: string, childId = "child-1", o = options) =>
    startFromOptions(id, o, { run: fakes.run(childId), reply: fakes.reply, newId: () => childId });

  it("moves into a new thread, which is saved first and runs; the session keeps a note", async () => {
    fresh("p");
    expect(await startThread("p")).toEqual({ sessionId: "child-1" });

    // The thread runs, not the session it came from.
    expect(hub.liveRun("child-1")).toMatchObject({ status: "running" });
    expect(hub.liveRun("p")).toBeNull();
    const child = fileOf("child-1");
    expect(child).toMatchObject({ id: "child-1", parentId: "p", title: "Do two things", planSummary: "Do two things", planMovedIn: false });
    expect(child.messages).toEqual([goal]);
    expect(child.workingDir).toBe("/work/app");
    expect(child.attachments).toEqual([{ path: "/work/notes.txt", kind: "file", source: "manual" }]);
    expect(child.plan.map((s: any) => s.id)).toEqual(["s1", "s2"]);
    expect(child.planId).toEqual(expect.any(String));
    expect(child.run).toMatchObject({ status: "running" });

    // The session has no plan, and a note that names the thread and its plan.
    const parent = fileOf("p");
    expect(parent.plan).toBeNull();
    expect(parent.threads).toEqual([{ sessionId: "child-1", summary: "Do two things", anchor: "call-1", planId: child.planId }]);
    expect(parent.messages).toHaveLength(2);
    expect(parent.revision).toBe(2);
    expect(parent.run).toBeUndefined();

    // The thread was saved before the session; both reached the list.
    const savedIds = events.filter((e) => e.type === "saved").map((e) => e.id);
    expect(savedIds.slice(0, 2)).toEqual(["child-1", "p"]);
    expect((events.find((e) => e.type === "saved" && e.id === "child-1")!.data as any).summary.parentId).toBe("p");
  });

  describe("when the turn that wrote the plan was cut away (Resend, Edit)", () => {
    // The message list is shorter than when the plan was written: its turn is gone.
    const cut = [request];
    const unchanged = (id: string) => JSON.stringify(fileOf(id));

    it("a plan that never ran is refused with a plain message, dropped, and no thread is made", async () => {
      fresh("p", { messages: cut, planContext: "ctx", planId: "p1", planProposal: { x: 1 } });
      const e = await refusal(startThread("p"));
      expect(e).toMatchObject({ status: 409, extra: { reason: "plan turn removed" } });
      expect(e.message).toMatch(/message that wrote this plan was removed/);
      expect([...files.keys()]).toEqual(["p"]);
      expect(hub.liveRun("child-1")).toBeNull();
      expect(hub.liveRun("p")).toBeNull();
      // The stuck plan is taken off; the messages are untouched.
      expect(fileOf("p")).toMatchObject({ plan: null, planAnchor: null, planContext: null, planSummary: null, planId: null, planProposal: null, messages: cut });
      expect(fileOf("p").revision).toBe(2);
    });

    it("the same refusal for a plan run where it is (moved in), with no thread either", async () => {
      fresh("p", { messages: cut, planMovedIn: true });
      expect(await refusal(startThread("p"))).toMatchObject({ status: 409, extra: { reason: "plan turn removed" } });
      expect(fileOf("p").plan).toBeNull();
      expect(hub.liveRun("p")).toBeNull();
    });

    it("a plan that already ran keeps running where it is, re-pinned below the last message", async () => {
      fresh("p", { messages: cut, plan: [{ id: "s1", text: "s1", status: "done" }, { id: "s2", text: "s2", status: "pending" }] });
      expect(await startThread("p")).toEqual({ sessionId: "p" });
      expect(fileOf("p")).toMatchObject({ planAnchor: "at:1", messages: cut });
      expect(fileOf("p").plan[0].status).toBe("done");
      expect(hub.liveRun("p")).toMatchObject({ status: "running" });
    });

    it("an older thread note and an archived plan whose turn is gone are re-pinned when a plan moves to a thread", async () => {
      fresh("p", {
        messages: [request, { role: "assistant", content: "Here is a plan.", toolCalls: [{ id: "call-1", name: "create_plan", arguments: "{}" }] }],
        threads: [{ sessionId: "old", summary: "earlier", anchor: "call-gone", planId: "x" }],
        pastPlans: [{ steps: [{ id: "o", text: "o", status: "done" }], anchor: "at:9" }],
      });
      expect(await startThread("p")).toEqual({ sessionId: "child-1" });
      const parent = fileOf("p");
      expect(parent.threads.map((t: any) => [t.sessionId, t.anchor])).toEqual([["old", "at:2"], ["child-1", "call-1"]]);
      expect(parent.pastPlans[0].anchor).toBe("at:2");
    });

    it("a plan whose turn is still there runs as before, with its position untouched", async () => {
      fresh("p");
      expect(await startThread("p")).toEqual({ sessionId: "child-1" });
      expect(fileOf("p").threads[0].anchor).toBe("call-1");
      expect(fileOf("p").messages).toHaveLength(2);
    });

    it("a session that has a run record is not written, though the plan is still refused", async () => {
      fresh("p", { messages: cut, run: { status: "running", owner: { serverId: "someone-else", at: Date.now() } } });
      const before = unchanged("p");
      expect(await refusal(startThread("p"))).toMatchObject({ status: 409 });
      expect(unchanged("p")).toBe(before);
    });
  });

  it("the thread is created with the parent's stored connection, model and persona, not the page's", async () => {
    // A second connection in Settings, so the page's choice is a real one that could have been taken.
    const settings = await load();
    await save({ ...settings, connectors: [...settings.connectors, { id: "c2", name: "Other", url: "http://127.0.0.1:2", apiKey: "", kind: "llama" }] });
    fresh("p", { persona: "Reviewer" });
    await startThread("p", "child-1", { ...options, connectorId: "c1", model: "page-model" });
    const child = fileOf("child-1");
    expect(child).toMatchObject({ connectorId: "c1", model: "m", persona: "Reviewer", workingDir: "/work/app" });
  });

  it("a parent with no model, no connection, or a connection not in Settings starts nothing and writes no thread", async () => {
    for (const [extra, reason, words] of [
      [{ model: undefined }, "no model", /no model chosen, so the plan wasn't moved/],
      [{ model: "" }, "no model", /no model chosen/],
      [{ connectorId: undefined }, "no model", /no model chosen/],
      [{ connectorId: "gone" }, "no connector", /"gone" isn't in Settings, so the plan wasn't moved/],
    ] as const) {
      files.clear();
      events.length = 0;
      calls.length = 0;
      fresh("p", extra);
      const before = JSON.stringify(fileOf("p"));
      const e = await refusal(startThread("p"));
      expect(e).toMatchObject({ status: 409, extra: { reason } });
      expect(e.message).toMatch(words);
      expect([...files.keys()]).toEqual(["p"]);
      expect(JSON.stringify(fileOf("p"))).toBe(before);
      expect(hub.liveRun("child-1")).toBeNull();
      expect(hub.liveRun("p")).toBeNull();
      expect(events.filter((ev) => ev.type === "saved")).toEqual([]);
      // Refused before asking anything: no model server, no tools.
      expect(calls).toEqual([]);
    }
  });

  it("a thread refused for its parent's model or connection names the field in fields", async () => {
    for (const [extra, field, problem] of [
      [{ model: undefined }, "model", "missing"],
      [{ connectorId: undefined }, "connectorId", "missing"],
      [{ connectorId: "gone" }, "connectorId", "unknown"],
    ] as const) {
      files.clear();
      fresh("p", extra);
      const e = await refusal(startThread("p"));
      expect(e.extra.fields).toEqual([{ field, problem, message: expect.any(String) }]);
    }
  });

  it("builds the run from the thread: its own folders and prompt folder", async () => {
    fresh("p", { promptDir: null });
    await startThread("p");
    const context = calls.find((c) => c.url === "/api/tools/context")!;
    // A thread fixes its prompt folder at its own first reply, not the session's.
    expect(JSON.parse(context.body)).toEqual({ workingDir: "/work/app", attachments: ["/work/notes.txt"], promptDir: "/work/app", chatId: "child-1", forSteps: true });
    expect(envs[0]!.connector!.hasKey).toBe(true);
  });

  it("the thread's steps run to the end, and the thread keeps the plan's id", async () => {
    fresh("p");
    await startThread("p");
    await vi.waitFor(() => expect(hub.liveRun("child-1")?.streaming).toBe(true));
    finish("child-1", "s1");
    await vi.waitFor(() => expect(fileOf("child-1").plan[0].status).toBe("done"));
    finish("child-1", "s2");
    await vi.waitFor(() => expect(hub.liveRun("child-1")).toBeNull());
    expect(fileOf("child-1").plan.map((s: any) => s.status)).toEqual(["done", "done"]);
    expect(fileOf("child-1").planId).toBe(fileOf("p").threads[0].planId);
  });

  it("holds no key in the thread, the note or the events", async () => {
    fresh("p");
    await startThread("p");
    expect(JSON.stringify(events)).not.toContain(KEY);
    expect(JSON.stringify(fileOf("child-1"))).not.toContain(KEY);
    expect(JSON.stringify(fileOf("p"))).not.toContain(KEY);
  });

  it("runs in place when the plan was moved in already", async () => {
    fresh("c", { planMovedIn: true, parentId: "p" });
    expect(await startThread("c", "never")).toEqual({ sessionId: "c" });
    expect(hub.liveRun("c")).toMatchObject({ status: "running" });
    expect([...files.keys()]).toEqual(["c"]);
    expect(fileOf("c").threads ?? []).toEqual([]);
  });

  it("runs in place when the plan has started, even a little", async () => {
    fresh("p", { plan: [{ id: "s1", text: "One", status: "done" }, { id: "s2", text: "Two", status: "pending" }] });
    expect(await startThread("p", "never")).toEqual({ sessionId: "p" });
    expect(hub.liveRun("p")).toMatchObject({ status: "running" });
    expect([...files.keys()]).toEqual(["p"]);
  });

  it("makes no thread when the server isn't in the list or can't be reached", async () => {
    fresh("p", { connectorId: "gone" });
    expect((await refusal(startThread("p"))).extra.reason).toBe("no connector");
    expect([...files.keys()]).toEqual(["p"]);
    files.clear();
    fresh("p");
    const before = JSON.stringify(fileOf("p"));
    modelsStatus = 502;
    expect((await refusal(startThread("p"))).extra.reason).toBe("unreachable");
    expect([...files.keys()]).toEqual(["p"]);
    expect(JSON.stringify(fileOf("p"))).toBe(before);
    expect(events.filter((e) => e.type === "saved")).toEqual([]);
  });

  it("is refused while the session itself runs", async () => {
    fresh("p", { planMovedIn: true });
    await start("p");
    const e = await refusal(startThread("p", "never"));
    expect(e).toMatchObject({ status: 409, extra: { reason: "already running" } });
    expect([...files.keys()]).toEqual(["p"]);
  });

  it("two windows starting the same plan make one thread, not two", async () => {
    fresh("p");
    const run = (childId: string) => startFromOptions("p", options, { run: fakes.run(childId), reply: fakes.reply, newId: () => childId });
    const results = await Promise.allSettled([run("c1"), run("c2")]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.reason).toBeInstanceOf(HttpError);
    expect(refused[0]!.reason.status).toBe(409);
    expect(refused[0]!.reason.message).toMatch(/changed just now/);
    // The thread that lost was deleted again: one thread, one note.
    const winner = (ok[0] as PromiseFulfilledResult<{ sessionId: string }>).value.sessionId;
    expect([...files.keys()].sort()).toEqual([winner, "p"].sort());
    expect(fileOf("p").threads.map((t: any) => t.sessionId)).toEqual([winner]);
    expect(hub.liveRun(winner)).not.toBeNull();
  });

  it("a save of the session from a page that hasn't seen the move is refused", async () => {
    fresh("p");
    await startThread("p");
    const stale = await hub.replace("p", () => ({ ...makeSession("p", 2) }), 1).then(
      () => null,
      (e) => e,
    );
    expect(stale).toMatchObject({ status: 409, extra: { reason: "stale revision", revision: 2 } });
    expect(fileOf("p").plan).toBeNull();
  });

  describe("with the planWorktrees switch", () => {
    const switchTo = async (on: boolean) => {
      const settings = await load();
      await save({ ...settings, experiments: { ...settings.experiments, planWorktrees: on } });
    };
    const made = { repo: "/work/app", path: `${dataDir("/h")}/sessions/child-1/worktrees/plan-child-1`, branch: "llama/plan-child-1", base: "HEAD" };
    const startWith = (make: any) =>
      startFromOptions("p", options, { run: fakes.run("child-1"), reply: fakes.reply, newId: () => "child-1", makeWorktree: make });

    it("on: makes one worktree for the thread, named from its id, and records it", async () => {
      await switchTo(true);
      fresh("p");
      const make = vi.fn(async () => made);
      await startWith(make);
      expect(make).toHaveBeenCalledTimes(1);
      expect(make).toHaveBeenCalledWith(
        { chatId: "child-1", workingDir: "/work/app", attachments: [] },
        { repo: "/work/app", name: "plan-child-1" },
      );
      const { createdWorktrees } = await import("../work/createdWorktrees.ts");
      expect(createdWorktrees(fileOf("child-1").messages)).toEqual([
        { name: "plan-child-1", path: made.path, branch: made.branch, repo: made.repo },
      ]);
      expect(fileOf("child-1").messages[0]).toEqual(goal);
      expect(fileOf("p").messages).toHaveLength(2);
    });

    it("on: the thread runs in the worktree, and its path, branch and rules are in the plan's context", async () => {
      await switchTo(true);
      fresh("p", { planContext: "Use TypeScript." });
      await startWith(async () => made);
      const child = fileOf("child-1");
      expect(child.workingDir).toBe(made.path);
      expect(child.planContext).toContain("Use TypeScript.");
      expect(child.planContext).toContain(made.path);
      expect(child.planContext).toContain(made.branch);
      expect(child.planContext).toMatch(/never in the main project folder \(\/work\/app\)/);
      expect(child.planContext).toMatch(/install the project's dependencies there/);
      expect(child.planContext).toMatch(/commit your changes on that branch.*Files: /);
      const contexts = calls.filter((c) => c.url === "/api/tools/context");
      expect(JSON.parse(contexts[contexts.length - 1]!.body).workingDir).toBe(made.path);
    });

    it("off, or failed: working directory and context stay as the plan had them", async () => {
      await switchTo(false);
      fresh("p", { planContext: "Use TypeScript." });
      await startWith(async () => made);
      expect(fileOf("child-1").workingDir).toBe("/work/app");
      expect(fileOf("child-1").planContext).toBe("Use TypeScript.");
    });

    it("off: asks git for nothing and leaves the thread's messages as they were", async () => {
      await switchTo(false);
      fresh("p");
      const make = vi.fn(async () => made);
      await startWith(make);
      expect(make).not.toHaveBeenCalled();
      expect(fileOf("child-1").messages).toEqual([goal]);
    });

    it("on, with no working directory: nothing made, nothing said", async () => {
      await switchTo(true);
      fresh("p", { workingDir: null });
      const make = vi.fn(async () => made);
      await startWith(make);
      expect(make).not.toHaveBeenCalled();
      expect(fileOf("child-1").messages).toEqual([goal]);
    });

    it("on but it fails: the thread still runs in the project folder, and says so", async () => {
      await switchTo(true);
      fresh("p");
      await startWith(async () => {
        throw new Error("/work/app is not in a git repository");
      });
      expect(hub.liveRun("child-1")).toMatchObject({ status: "running" });
      const messages = fileOf("child-1").messages;
      expect(messages).toHaveLength(2);
      expect(messages[1].content).toMatch(/No separate copy.*not in a git repository.*project folder/);
      const { createdWorktrees } = await import("../work/createdWorktrees.ts");
      expect(createdWorktrees(messages)).toEqual([]);
      expect(fileOf("child-1").workingDir).toBe("/work/app");
    });
  });
});

// The step framing is read once, when a run starts, and every step of that run
// gets the same text: a plan never changes while it runs. An edit to the file
// reaches the next run (Continue, or Run after Rerun step, starts one).
describe("the step framing a run uses", () => {
  // Runs each pending step through the reply, the way runPlan does, changing
  // the framing file after the first step. Each reply keeps the step prompt
  // its run handed it.
  const seen: string[] = [];
  const editAfterFirst = async (cb: any) => {
    cb.planRunningRef.current = true;
    try {
      for (const [i, step] of cb.planRef.current.filter((s: any) => s.status === "pending").entries()) {
        if (i === 1) framing.text = "Framing edited mid-run.";
        cb.setStep(step.id, { status: "running" });
        await cb.reply(`Do step ${i + 1}`, [], { planStep: step.id });
        cb.setStep(step.id, { status: "done" });
      }
    } finally {
      cb.planRunningRef.current = false;
    }
  };
  const keepsPrompt = (h: any) => {
    handles.set(h.sessionId, h);
    return async (_text: string, before: any) => {
      seen.push(h.env.toolContext.step.systemPrompt);
      return { ok: true, messages: before };
    };
  };
  beforeEach(() => {
    seen.length = 0;
    realContext = true;
  });

  it("is read once at the start and kept for every step, even when the file changes mid-run", async () => {
    framing.text = "Framing at the start.";
    saved("fr", { workingDir: "/work/app" });
    await startFromOptions("fr", options, { run: editAfterFirst, reply: keepsPrompt });
    await vi.waitFor(() => expect(hub.liveRun("fr")).toBeNull());
    expect(fileOf("fr").plan.map((s: any) => s.status)).toEqual(["done", "done"]);
    expect(calls.filter((c) => c.url === "/api/tools/context")).toHaveLength(1);
    expect(framing.reads).toBe(1);
    expect(seen).toHaveLength(2);
    for (const prompt of seen) {
      expect(prompt).toContain("Framing at the start.");
      expect(prompt).not.toContain("Framing edited mid-run.");
    }
  });

  it("an edit reaches the next run", async () => {
    framing.text = "Framing at the start.";
    saved("fr", { workingDir: "/work/app" });
    await startFromOptions("fr", options, { run: editAfterFirst, reply: keepsPrompt });
    await vi.waitFor(() => expect(hub.liveRun("fr")).toBeNull());
    // Rerun step sends a step back to pending; Continue starts a new run.
    putFile("fr", { ...fileOf("fr"), plan: fileOf("fr").plan.map((s: any) => ({ ...s, status: "pending" })) });
    framing.text = "Framing for the next run.";
    seen.length = 0;
    await startFromOptions("fr", options, { run: editAfterFirst, reply: keepsPrompt });
    await vi.waitFor(() => expect(hub.liveRun("fr")).toBeNull());
    expect(framing.reads).toBe(2);
    expect(seen).toHaveLength(2);
    for (const prompt of seen) expect(prompt).toContain("Framing for the next run.");
  });
});
