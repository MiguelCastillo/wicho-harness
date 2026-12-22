import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunnerEnv } from "../../shared/harness/index.ts";
import { fakeRun, finish, handles, resetFakes, started } from "../../shared/__tests__/fakeRun.ts";
import { fileOf, files, putFile } from "./memorySessions.ts";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests write their own settings.json, never the real one.
// Session files are held in memory (see memorySessions.ts).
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
const { recoverAndResume } = await import("../sessions/resume.ts");
const { buildEnv, startTurnFromOptions } = await import("../sessions/runStart.ts");
const hub = await import("../sessions/runHub.ts");
const runners = await import("../sessions/runners.ts");

const KEY = "sk-test-secret-0123456789";
const toolContext = { definitions: [{ name: "read_file" }], systemPrompt: "Use tools.", offered: ["read_file"], update: "", checkCommands: {} };

// The server's own /api, with no network (the same stand-in runStart's tests use).
async function ownApi(url: string): Promise<Response> {
  const { pathname } = new URL(url);
  const respond = (status: number, text: string) => new Response(text, { status, headers: { "Content-Type": "application/json" } });
  if (pathname === "/api/connectors") {
    const req = Object.assign(Readable.from([]), { method: "GET", headers: {} }) as unknown as IncomingMessage;
    let text = "";
    const res = { statusCode: 200, setHeader() {}, on() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
    await connectorRoutes({ req, res, parts: ["connectors"], method: "GET", search: "" });
    return respond(res.statusCode, text);
  }
  if (pathname === "/api/c/c1/v1/models") return respond(200, JSON.stringify({ data: [{ id: "m", status: { value: "loaded" } }] }));
  if (pathname === "/api/tools/context") return respond(200, JSON.stringify(toolContext));
  return respond(404, JSON.stringify({ error: "Not found" }));
}

const envs: RunnerEnv[] = [];
let said: string[] = [];
const fakes = {
  run: (id: string) => (cb: Parameters<typeof fakeRun>[1]) => fakeRun(id, cb),
  reply: (h: any) => {
    handles.set(h.sessionId, h);
    envs.push(h.env);
    return async (text: string, before: any) => {
      said.push(text);
      const messages = [...before, { role: "assistant", content: "Fine." }];
      h.edit((s: any) => ({ ...s, messages }));
      return { ok: true, messages };
    };
  },
};
// The deps the resume pass is given: the real starters, with fake runs. The
// plan's env is built from the saved session and the choices, as the real one.
// The sessions are held in memory, so the pass reads their names from there.
const deps = {
  start: async (id: string, o: any) => {
    await runners.startRunner(id, await buildEnv(fileOf(id), o), { run: fakes.run(id), reply: fakes.reply });
    return { sessionId: id };
  },
  chat: (id: string, text: string, o: any) => startTurnFromOptions(id, text, o, { reply: fakes.reply }),
  // The sessions are held in memory: the pass walks their names.
  names: async () => [...files.keys()],
};

// A session as the settle leaves it, plus the run record the drain would have
// written: the dead owner, the restart, and the choices of the run that was cut.
const deadRun = (extra: object = {}) => ({ status: "running", startedAt: 1, endedBy: "restart", owner: { pid: 4242, port: 9, checkedAt: 1, serverId: "old-server" }, ...extra });
const savedOptions = { connectorId: "c1", model: "m", toolsOn: true, modelOptions: {} };
const chat = (id: string, extra: object = {}) =>
  putFile(id, {
    id,
    title: id,
    connectorId: "c1",
    model: "m",
    revision: 1,
    messages: [],
    contextStart: 0,
    attachments: [],
    usage: null,
    failed: null,
    plan: null,
    ...extra,
  });

let warned: string[] = [];
const warn = vi.spyOn(console, "warn").mockImplementation((...args) => void warned.push(args.join(" ")));

beforeEach(async () => {
  resetFakes();
  said = [];
  warned = [];
  await save({
    ...(await load()),
    experiments: { progressNotes: false, planWorktrees: false },
    connectors: [{ id: "c1", name: "Studio", url: "http://127.0.0.1:1", apiKey: KEY, kind: "llama", api: "openai" }],
  });
  setApiOrigin("http://self.test");
  vi.stubGlobal("fetch", (url: string) => ownApi(url));
});
afterEach(async () => {
  await runners.resetRunners();
  files.clear();
  setApiOrigin(null);
  vi.unstubAllGlobals();
  warn.mockClear();
});

describe("recoverAndResume", () => {
  it("re-asks a parked approval: the plan resumes at the step that asked, with no question of its own", async () => {
    // The step was waiting on an approval when the server went down. The
    // record's ask is gone with the settle; the step is back to pending with
    // its note, so the resume starts the plan and the step asks again.
    chat("parked", {
      planMovedIn: true,
      plan: [
        { id: "s1", text: "Step 1", status: "done" },
        { id: "s2", text: "Step 2", status: "pending", note: "Interrupted by a restart" },
      ],
      messages: [{ role: "user", content: "Do it" }, { role: "assistant", content: "", toolCalls: [{ id: "call-1", name: "run_command", arguments: "{}" }], planStep: "s2" }],
      run: deadRun({
        status: "waiting",
        ask: { id: "ask-1", kind: "approval", details: { name: "run_command" } },
        options: savedOptions,
      }),
    });
    const out = await recoverAndResume(deps);
    expect(out).toEqual({ settled: ["parked"], resumed: ["parked"] });
    // The plan runs where it is, and the step that was waiting is the one
    // that starts again.
    await vi.waitFor(() => expect(started).toContain("s2"));
    expect(fileOf("parked").run).toMatchObject({ status: "running" });
    // The settled record's question is gone; the step will ask again on its own.
    expect(fileOf("parked").run.ask).toBeUndefined();
    await finish("parked", "s2");
    await vi.waitFor(() => expect(hub.liveRun("parked")).toBeNull());
  });

  it("resumes a mid-plan at its step, with the choices the record carried", async () => {
    chat("midplan", {
      planMovedIn: true,
      plan: [
        { id: "s1", text: "Step 1", status: "done" },
        { id: "s2", text: "Step 2", status: "pending", note: "Interrupted by a restart" },
        { id: "s3", text: "Step 3", status: "pending" },
      ],
      run: deadRun({ streaming: true, request: "check", options: { ...savedOptions, toolsOn: false } }),
    });
    const out = await recoverAndResume(deps);
    expect(out).toEqual({ settled: ["midplan"], resumed: ["midplan"] });
    await vi.waitFor(() => expect(started).toContain("s2"));
    // The run uses the record's saved choices, and runs where it is.
    expect(envs[envs.length - 1]).toMatchObject({ model: "m", toolsOn: false });
    expect(envs[0].connector!.id).toBe("c1");
    expect(fileOf("midplan").planMovedIn).toBe(false);
    // No message was cleared.
    expect(fileOf("midplan").messages).toHaveLength(0);
    await finish("midplan", "s2");
    await finish("midplan", "s3");
    await vi.waitFor(() => expect(hub.liveRun("midplan")).toBeNull());
  });

  it("picks a step that was running mid-reply up with the restart note, not a new step prompt", async () => {
    // The real plan runner, with a fake model: what it is asked is recorded,
    // with the marks the message carries.
    const asked: { text: string; opts: any }[] = [];
    const pickUpReply = (h: any) => {
      handles.set(h.sessionId, h);
      return async (text: string, before: any, opts: any) => {
        asked.push({ text, opts });
        // The step reports it finished (report_step_result, alone in its
        // round): a step is done only on that report.
        const report = [
          { role: "assistant", content: "", toolCalls: [{ id: "result", name: "report_step_result", arguments: "{\"finished\":true}" }], planStep: opts?.planStep },
          { role: "tool", content: "Result recorded.", toolCallId: "result", planStep: opts?.planStep },
        ];
        const messages = [...before, { role: "user", content: text, planStep: opts?.planStep, ...(opts?.retryNote ? { retryNote: true } : {}) }, ...report, { role: "assistant", content: "Done.", planStep: opts?.planStep }];
        h.edit((s: any) => ({ ...s, messages }));
        return { ok: true, messages };
      };
    };
    // The step had read a file, and its next round was streaming when the
    // server went down.
    chat("midreply", {
      planMovedIn: true,
      plan: [{ id: "s1", text: "Step 1", status: "running" }],
      messages: [
        { role: "user", content: "Do step 1 of 1", planStep: "s1", opensStep: true },
        { role: "assistant", content: "", toolCalls: [{ id: "call-1", name: "read_file", arguments: "{\"path\":\"a.ts\"}" }], planStep: "s1" },
        { role: "tool", content: "file text", toolCallId: "call-1", planStep: "s1" },
        { role: "assistant", content: "Now I will", planStep: "s1" },
      ],
      run: deadRun({ streaming: true, request: "reply", options: savedOptions }),
    });
    const out = await recoverAndResume({
      ...deps,
      start: async (id: string, o: any) => {
        // The step check is off: the step is done once its reply reports finished.
        await runners.startRunner(id, { ...(await buildEnv(fileOf(id), o)), checkSteps: false }, { reply: pickUpReply });
        return { sessionId: id };
      },
    });
    expect(out).toEqual({ settled: ["midreply"], resumed: ["midreply"] });
    await vi.waitFor(() => expect(hub.liveRun("midreply")).toBeNull());
    // The step's first reply is the restart's note, sent after the step's own
    // history: no new "Do step 1" message.
    expect(asked[0]).toMatchObject({ text: "Your last attempt was cut off because the app restarted.", opts: { planStep: "s1", from: 0, retryNote: true } });
    expect(asked[0].opts.opensStep).toBeUndefined();
    expect(asked.some((a) => a.text.startsWith("Do step"))).toBe(false);
    // The history is kept: the step's start, its work, the cut-off round.
    const messages = fileOf("midreply").messages;
    expect(messages.filter((m: any) => m.opensStep)).toHaveLength(1);
    expect(messages[3]).toMatchObject({ content: "Now I will", cutOff: true });
    expect(fileOf("midreply").plan[0]).toMatchObject({ status: "done" });
    expect(fileOf("midreply").plan[0].stopped).toBeUndefined();
  });

  it("sends a cut-off reply again, the way Continue would, with the reply's own switches", async () => {
    chat("cutreply", {
      messages: [{ role: "user", content: "Explain it" }, { role: "assistant", content: "The answer was", cutOff: true }],
      failed: "interrupted",
      endedBy: "restart",
      run: deadRun({ kind: "turn", streaming: true, request: "reply", options: { ...savedOptions, planning: true } }),
    });
    const out = await recoverAndResume(deps);
    expect(out).toEqual({ settled: ["cutreply"], resumed: ["cutreply"] });
    await vi.waitFor(() => expect(said).toEqual(["Explain it"]));
    expect(envs[0]).toMatchObject({ model: "m", toolsOn: true });
    // The reply runs as a turn.
    // The reply runs as a turn (it may already be over by now: the fake's
    // reply resolves at once), and its record is a turn's while it runs.
    const seen = hub.liveRun("cutreply");
    expect(seen === null || seen.kind === "turn").toBe(true);
    await vi.waitFor(() => expect(hub.liveRun("cutreply")).toBeNull());
    // The history keeps the cut-off message; the new reply is added after it.
    expect(fileOf("cutreply").messages.map((m: any) => m.content)).toEqual(["Explain it", "The answer was", "Fine."]);
  });

  it("leaves a session another live server runs untouched", async () => {
    // The owner checked in a moment ago: alive, on any server.
    chat("live", {
      planMovedIn: true,
      plan: [{ id: "s1", text: "Step 1", status: "running" }],
      run: { status: "running", startedAt: 1, owner: { pid: 4321, port: 8, checkedAt: Date.now(), serverId: "other-server" } },
    });
    const out = await recoverAndResume(deps);
    expect(out).toEqual({ settled: [], resumed: [] });
    // Nothing was written, settled or started.
    expect(fileOf("live").run).toMatchObject({ owner: { serverId: "other-server" } });
    expect(fileOf("live").plan[0].status).toBe("running");
    expect(hub.liveRun("live")).toBeNull();
    expect(said).toEqual([]);
  });

  it("does not auto-start a chat whose saved settings are missing, and leaves Continue available", async () => {
    // No `options` in the record (a run cut before this build): nothing is
    // guessed, the chat is settled and left interrupted with Continue.
    chat("nochoices", {
      planMovedIn: true,
      plan: [{ id: "s1", text: "Step 1", status: "running" }],
      messages: [{ role: "user", content: "Do it" }],
      run: deadRun({ streaming: true, request: "reply" }),
    });
    const out = await recoverAndResume(deps);
    expect(out).toEqual({ settled: ["nochoices"], resumed: [] });
    expect(hub.liveRun("nochoices")).toBeNull();
    // Settled as interrupted, and left for the user: the step is pending with
    // its note, and the record's question is gone.
    expect(fileOf("nochoices").failed).toBe("interrupted");
    expect(fileOf("nochoices").endedBy).toBe("restart");
    expect(fileOf("nochoices").plan[0]).toMatchObject({ status: "pending", note: "Interrupted by a restart" });
    expect(warned.join("\n")).toContain("nochoices");
  });

  it("does not auto-start when the saved connection is gone from the list, or disagrees with the session", async () => {
    chat("gone", {
      planMovedIn: true,
      plan: [{ id: "s1", text: "Step 1", status: "pending" }],
      run: deadRun({ options: { ...savedOptions, connectorId: "c-gone" } }),
    });
    chat("disagree", {
      planMovedIn: true,
      connectorId: "c-other",
      plan: [{ id: "s1", text: "Step 1", status: "pending" }],
      run: deadRun({ options: savedOptions }),
    });
    const out = await recoverAndResume(deps);
    expect(out).toEqual({ settled: ["gone", "disagree"], resumed: [] });
    expect(hub.liveRun("gone")).toBeNull();
    expect(hub.liveRun("disagree")).toBeNull();
    expect(said).toEqual([]);
  });

  it("keeps the queue paused: a resumed reply sends nothing from the queue", async () => {
    chat("paused", {
      messages: [{ role: "user", content: "Explain it" }, { role: "assistant", content: "The answer was", cutOff: true }],
      failed: "interrupted",
      queue: [{ id: "q1", text: "later", options: { connectorId: "c1", model: "m", toolsOn: true, modelOptions: {} }, queuedAt: 1 }],
      queuePaused: true,
      run: deadRun({ kind: "turn", streaming: true, request: "reply", options: savedOptions }),
    });
    const out = await recoverAndResume(deps);
    expect(out).toEqual({ settled: ["paused"], resumed: ["paused"] });
    await vi.waitFor(() => expect(said).toEqual(["Explain it"]));
    await vi.waitFor(() => expect(hub.liveRun("paused")).toBeNull());
    // The queued message is still waiting, and the queue is still paused.
    expect(fileOf("paused").queue).toHaveLength(1);
    expect(fileOf("paused").queuePaused).toBe(true);
  });
});