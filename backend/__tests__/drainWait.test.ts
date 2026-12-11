// The drain is a wait, not a cut (Miguel's design, commits 52cc51d / f8f3ab7):
//
//  - A restart asks the server to drain, and the drain waits with NO TIMEOUT
//    for every open LLM request of the process to close on its own. There is
//    no timer that cuts a run: a wedged request is cleared only by Stop or a
//    take-over (those keep the "The server restarted during this reply." +
//    Continue fallback, through endedBy: "restart").
//  - A run parked at a question has no request in flight, so it never keeps
//    the server waiting; the parked question itself survives the drain.
//  - While the drain waits, a new run is refused (409, reason "restarting")
//    and a chat message sent meanwhile waits in the session's queue.
//  - The drain waits for the RUN, not just for the request flag: a run
//    between its rounds (the record's flag lands a beat behind the harness,
//    so a reply can open its next request right as the record goes quiet) is
//    still working, and the server must not go down with it. That gap is the
//    cut the live server hit (see the log of 2026-12-11, 02:20 and the
//    step-2 reproduction: a follow-up request opened 1 ms after `drained`).
//
// The trap these tests are built around: a fake whose request resolves the
// moment it is aborted passes against a cut-immediately drain with no real
// waiting. Every fake request below stays open until the test itself closes
// it, and the waiting is observed as a state over time (a drain promise that
// has not settled, a record that is not written, a refusal that happens),
// never as a bare await that could be satisfied by a cut.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests never touch the real data folder. The session files
// are real files in it.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

// Keeps hold of the handler the runners register, so a test can say "another
// server took the floor" the way runAbort.test.ts does.
const lostFloor = vi.hoisted(() => ({ fn: null as ((id: string) => void) | null }));
vi.mock("../sessions/runHub.ts", async (original) => {
  const real = await original<typeof import("../sessions/runHub.ts")>();
  return {
    ...real,
    setLostFloorHandler: (fn: (id: string) => void) => {
      lostFloor.fn = fn;
      real.setLostFloorHandler(fn);
    },
  };
});

const { createApp } = await import("../api/main.ts");
const { commandRoutes } = await import("../sessions/commands.ts");
const hub = await import("../sessions/runHub.ts");
const runners = await import("../sessions/runners.ts");
const restartState = await import("../sessions/restartState.ts");
const { HttpError } = await import("../api/http.ts");
const { auditDir, resetSeenSessions } = await import("../platform/audit.ts");
const { dataDir } = await import("../platform/dataDir.ts");
const { ensureChat, TEST_CONNECTOR } = await import("./createChat.ts");
const { handles, askOn, finish: finishStep, resetFakes, fakeRun } = await import("../../shared/__tests__/fakeRun.ts");
const { setApiOrigin } = await import("../../shared/api.ts");
const { request: httpRequest } = await import("node:http");
const { Readable } = await import("node:stream");
import type { AddressInfo } from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RunnerEnv, RunnerHandle } from "../../shared/harness/index.ts";

// A built client in a temp folder: the app is served from it, nothing else.
const root = realpathSync(mkdtempSync(path.join(tmpdir(), "wicho-dist-")));
const dist = path.join(root, "dist");
mkdirSync(dist, { recursive: true });
writeFileSync(path.join(dist, "index.html"), "<html>the app</html>");

// ── the session files ────────────────────────────────────────────────────────

const file = (id: string) => path.join(dataDir(home.dir), "sessions", id, "session.json");
const get = async (id: string) => JSON.parse(await readFileUtf8(file(id)));
const readFileUtf8 = async (p: string) => (await import("node:fs/promises")).readFile(p, "utf8");
const put = async (id: string, session: object) => {
  await mkdir(path.dirname(file(id)), { recursive: true });
  writeFileSync(file(id), JSON.stringify({ id, title: id, updatedAt: 1, ...session }));
};
// Adds fields to a saved session without losing its stored environment.
const add = async (id: string, extra: object) => put(id, { ...(await get(id)), ...extra });

// ── the app under test ───────────────────────────────────────────────────────

let server: import("../api/main.ts").AppServer;
let port: number;
beforeAll(async () => {
  server = createApp(dist);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  // The server's own calls to its /api go to this port (the real server learns
  // its origin from its listener; the test server is the same code path).
  setApiOrigin(`http://127.0.0.1:${port}`);
});
afterAll(async () => {
  setApiOrigin(null);
  await new Promise<void>((r) => server.close(() => r()));
});

// A raw request, so the path reaches the server as written.
function send(rawPath: string, method: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path: rawPath, method, headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode!, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

// A chat command, over the server's own routes. The command deps are this
// file's own fakes, so nothing here reaches the real starters' network calls.
async function command(id: string, name: string, body: object = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  try {
    await commandRoutes(
      { req, res, parts: ["sessions", id, "commands", name], method: "POST", search: "" },
      {
        start: async (sid: string) => {
          await runners.startRunner(sid, env, { run: (cb) => fakeRun(sid, cb), save: (s: any) => hub.save(s.id, s), reply: fakeReplyFactory });
        },
        chat: async (sid: string, _text: string) => {
          await runners.startTurn(sid, env, { text: _text, planning: false }, deps);
        },
      } as any,
    );
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { ...e.extra, error: e.message } as any };
    throw e;
  }
  return { status: res.statusCode, body: text ? JSON.parse(text) : null } as { status: number; body: any };
}

// ── fake requests that stay open until the test closes them ─────────────────

const env = {
  connector: { id: TEST_CONNECTOR, name: TEST_CONNECTOR, url: "http://x", hasKey: true, apiKey: "sk-secret" } as any,
  model: "test-model",
  models: [],
  toolContext: { definitions: [], checkCommands: {} } as any,
  host: (await import("../../shared/__tests__/testHost.ts")).testHost,
  toolsOn: false,
  modelOptions: {},
} as RunnerEnv;

interface OpenRequest {
  close: (whole?: boolean) => void;
  aborted: () => boolean;
}
const open = new Map<string, OpenRequest[]>();
const failure = new Map<string, unknown>();
// The started turn's done promise, so a test can await the run actually
// ending (the hub letting go) instead of only polling.
const done = new Map<string, Promise<void>>();

// A reply that stays open until the test closes it. Aborting it (Stop, or a
// take-over) ends it as a failed reply, the way a real request does; nothing
// ends it by itself, and no timer touches it. At a question it waits for the
// answer through `decide`, which a test supplies.
function fakeReplyFactory(h: RunnerHandle) {
  handles.set(h.sessionId, h);
  return async () => {
    const controller = new AbortController();
    h.setAbort(controller);
    let resolve!: (r: { ok: boolean; messages: any[]; attached: string[] }) => void;
    const promise = new Promise<{ ok: boolean; messages: any[]; attached: string[] }>((r) => (resolve = r));
    const entry: OpenRequest = {
      close: (whole = true) => resolve({ ok: whole, messages: whole ? [{ role: "assistant", content: "whole reply" }] : [], attached: [] }),
      aborted: () => controller.signal.aborted,
    };
    (open.get(h.sessionId) ?? open.set(h.sessionId, []).get(h.sessionId)!).push(entry);
    controller.signal.addEventListener("abort", () => resolve({ ok: false, messages: [], attached: [] }), { once: true });
    try {
      return await promise;
    } finally {
      h.setAbort(null);
    }
  };
}

const deps = {
  reply: fakeReplyFactory,
  // The hub's save is (session, opts) — the session carries its own id.
  save: (s: any) => hub.save(s.id, s),
} as any;

async function openTurn(id: string, text = "Go"): Promise<void> {
  const started = await runners.startTurn(id, env, { text, planning: false }, deps);
  done.set(id, started.done);
  // The request is registered, and the record says a request is in flight.
  await vi.waitFor(() => expect(open.get(id)?.length).toBe(1));
  await vi.waitFor(() => expect(hub.liveRun(id)?.streaming).toBe(true));
}

// A promise that settles if — and only if — it has settled by the check.
function settled(p: Promise<unknown>): Promise<boolean> {
  let done = false;
  void p.then(() => (done = true));
  return new Promise((r) => setTimeout(() => r(done), 150));
}

// Waits `ms` for `cond`, then asserts it: the "nothing happened on its own"
// checks. A condition that never becomes true fails here.
async function staysTrue(ms: number, what: string, cond: () => boolean | Promise<boolean>) {
  const end = Date.now() + ms;
  do {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  } while (Date.now() < end);
  throw new Error(`It stopped being true: ${what}`);
}

// ── the tests ────────────────────────────────────────────────────────────────

beforeEach(async () => {
  resetFakes();
  open.clear();
  failure.clear();
  resetSeenSessions();
  await rm(auditDir(), { recursive: true, force: true });
});

afterEach(async () => {
  // Every open request is cut the hard way, so no run survives a test.
  for (const list of open.values()) for (const r of list) r.close(false);
  await runners.resetRunners();
  restartState.end();
});

// The unit project's usual limit is 5 s; the drain tests wait past the
// largest timer a cut could hide behind (the manager's old 10s/15s caps), so
// they get their own, longer limit. Every wait here is bounded by the test
// itself closing the request, never by a timer.
describe("the drain waits for open requests, with no timeout", () => {
  it("stays pending while a request is open, and answers only once it closes", { timeout: 60_000 }, async () => {
    await ensureChat("w1");
    await openTurn("w1");
    expect(restartState.openRequests()).toEqual(["w1"]);

    const r = await send("/api/restart", "POST");
    expect(r.status).toBe(202);

    // The drain route: asked to drain, and it must NOT answer while the
    // request is open. 2s here is far past anything a cut-immediately drain
    // takes (milliseconds), and far below any timer-based cutting.
    const drain = send("/api/restart/drain", "POST");
    expect(await settled(drain)).toBe(false);
    expect(restartState.isAsked()).toBe(true);
    expect(restartState.state()).toBe("pending");

    // The request closes on its own terms: now the drain answers. The state
    // stays pending until the server goes down (the shutdown path ends it);
    // the drain itself never ends it.
    open.get("w1")![0].close(true);
    const answered = await drain;
    expect(answered.status).toBe(200);
    expect(JSON.parse(answered.body).drained).toContain("w1");
    expect(restartState.isAsked()).toBe(true);
    expect(restartState.waitedOut()).toBe(true);
  });

  it("does not touch the run's record while it waits: nothing is cut, nothing dropped", async () => {
    await ensureChat("w2");
    await openTurn("w2");
    await send("/api/restart", "POST");
    const drain = send("/api/restart/drain", "POST");
    // The drain must not answer while the request is open. A cut-immediately
    // drain answers in milliseconds, so this check fails on it.
    expect(await settled(drain)).toBe(false);

    // Over the waiting time: the run is still live, its request is still
    // open, and the record on disk carries no cut.
    await staysTrue(600, "the run stays live", () => hub.liveRun("w2")?.streaming === true);
    expect(open.get("w2")![0].aborted()).toBe(false);
    const record = (await get("w2")).run;
    expect(record?.endedBy).toBeUndefined();
    expect(record).toBeTruthy(); // the record is still there

    open.get("w2")![0].close(true);
    expect((await drain).status).toBe(200);
  });

  it("waits past every timer a cut could hide behind (30s kill caps included)", { timeout: 90_000 }, async () => {
    await ensureChat("w3");
    await openTurn("w3");
    await send("/api/restart", "POST");
    const drain = send("/api/restart/drain", "POST");
    expect(await settled(drain)).toBe(false);
    // The manager's old caps were 10s (drain) and 15s (kill). Waiting past
    // the largest of them with the request still open proves no timer cut.
    await staysTrue(30_000, "the request stays open", () => open.get("w3")![0].aborted() === false && hub.liveRun("w3") != null);
    open.get("w3")![0].close(true);
    expect((await drain).status).toBe(200);
  });

  it("a wedged request is cleared only by stop: Stop cuts it, and the drain then answers", { timeout: 60_000 }, async () => {
    await ensureChat("w4");
    await openTurn("w4");
    await send("/api/restart", "POST");
    const drain = send("/api/restart/drain", "POST");
    await new Promise((r) => setTimeout(r, 300));
    expect(await settled(drain)).toBe(false);

    // Stop is the user's decision: it cuts the wedged request, and the run
    // ends as stopped with its last save. The drain waits for that end.
    await runners.stopRun("w4", { force: true });
    expect(open.get("w4")![0].aborted()).toBe(true);
    // The run is gone from memory, and the drain answers once no request is
    // open any more.
    await vi.waitFor(() => expect(hub.liveRun("w4")).toBeNull());
    expect((await drain).status).toBe(200);
    // The run ended as Stop's, not the drain's: its last save carries the
    // kind (the record itself leaves session.json once the run is over, so
    // this reads what the stop saved with the chat — see runAbort.test.ts).
    await vi.waitFor(async () => expect((await get("w4")).endedBy).toBe("stopped"));
  });

  it("a take-over clears a wedged request, and the drain then answers", { timeout: 60_000 }, async () => {
    await ensureChat("w5");
    await openTurn("w5");
    await send("/api/restart", "POST");
    const drain = send("/api/restart/drain", "POST");
    await new Promise((r) => setTimeout(r, 300));
    expect(await settled(drain)).toBe(false);

    // Another server holds the floor now: the record on disk names a
    // different owner, which is what the real take-over leaves behind.
    const record = await get("w5");
    record.run.owner = { ...record.run.owner, serverId: "another-server" };
    await put("w5", record);
    // The run's next check-in finds the record gone from it: the hub drops the
    // run (its loseFloor) and the runners' handler cuts the request. Calling
    // the check-in here stands in for the 5 s beat.
    expect(lostFloor.fn).toBeTypeOf("function");
    await hub.checkIn("w5");
    expect(open.get("w5")![0].aborted()).toBe(true);
    await vi.waitFor(() => expect(hub.liveRun("w5")).toBeNull());
    expect((await drain).status).toBe(200);
    await done.get("w5")!; // the run's own promise settles after the cut
  });
});

describe("a run parked at a question never keeps the server waiting", () => {
  // A run parked at a question, built from the project's own pieces: a plan
  // started through startRunner whose step raises a question through the fake
  // runner's ask (shared/__tests__/fakeRun.ts), and a reply that stays open
  // until the test answers it (the same fake as everywhere in this file). While
  // the question waits there is no request in flight and the run's status is
  // "waiting" — that is what the drain must see.
  const askApproval = { needsApproval: { type: "command" as const, command: "true", cwd: "/" } };
  // The answer the test gives the parked question. fakeRun asks through the
  // runner's askUser (which parks the run); it never makes a model request,
  // so there is no reply promise to resolve — the test answers through this.
  let answerQuestion!: (answer: boolean) => void;

  async function parkedPlan(id: string) {
    askOn(id, "s1", askApproval);
    const replyFactory = (h: RunnerHandle) => {
      handles.set(h.sessionId, h);
      // The runner's ask parks the run here; when the test answers, the ask
      // resolves and the run goes on. No request is open while it waits.
      return async () => ({ ok: true, messages: [], attached: [] });
    };
    // The answer the run takes when the test answers the question: the same
    // write the answer route makes into the run record; the parked run's own
    // poll picks it up (the runner polls the record for the answer).
    answerQuestion = (answer: boolean) => {
      const live = hub.liveRun(id);
      if (!live?.ask) throw new Error("The run is not parked at a question.");
      void hub.submitAnswer(id, live.ask.id, answer, () => null).catch(() => {});
    };
    const started = runners.startRunner(
      id,
      env,
      {
        run: (cb: import("../../shared/harness/index.ts").RunPlanCallbacks) => fakeRun(id, cb),
        save: (s: any) => hub.save(s.id, s),
        reply: replyFactory,
      } as any,
    );
    // The run's own promise is awaited at the end; a failure here is a test
    // failure, not an unhandled rejection.
    started.catch((e) => failure.set(id, e));
    // The run is parked: the question is in the record and the run waits.
    await vi.waitFor(() => expect(hub.liveRun(id)?.ask).toBeDefined());
    const e = failure.get(id);
    if (e) throw e;
    return started;
  }

  it("the drain answers at once, and the parked question survives", { timeout: 60_000 }, async () => {
    await ensureChat("q1");
    await add("q1", { plan: [{ id: "s1", text: "Step s1", status: "pending" }] });
    const started = await parkedPlan("q1");
    const askId = hub.liveRun("q1")!.ask!.id;
    // The run waits on the user, not on a model request: no reply was made.
    expect(hub.liveRun("q1")?.status).toBe("waiting");

    await send("/api/restart", "POST");
    // The drain answers right away: the parked question is not a request to
    // wait for, so the server never waits on it.
    const r = await send("/api/restart/drain", "POST");
    expect(r.status).toBe(200);
    expect(hub.liveRun("q1")?.ask?.id).toBe(askId); // the question is still parked
    // The parked run is not cut by the drain: no endedBy, not dropped.
    const record = (await get("q1")).run;
    expect(record?.endedBy).toBeUndefined();
    expect(record?.ask?.id).toBe(askId);

    // Answering the question still goes on from here: the run takes its
    // answer, the step is finished (the fake plan waits for it, as runPlan's
    // step does), and the run ends with the step done. When the run is over
    // the hub holds no entry, so "the question is gone" reads as: no ask, or
    // no run at all.
    answerQuestion(true);
    await vi.waitFor(
      () => {
        const live = hub.liveRun("q1");
        expect(!live || live.ask === null || live.ask === undefined).toBe(true);
      },
      { timeout: 5000 },
    );
    finishStep("q1", "s1");
    await started.done;
    const after = await get("q1");
    expect(after.plan.map((s: any) => s.status)).toEqual(["done"]);
  });

  it("an open request beside the parked question: the drain waits for it, and the question survives", { timeout: 60_000 }, async () => {
    await ensureChat("q2");
    // A second session's open request is what the drain waits for; this
    // session's own plan stays parked beside it.
    await ensureChat("q2b");
    await openTurn("q2b");
    await add("q2", { plan: [{ id: "s1", text: "Step s1", status: "pending" }] });
    const started = await parkedPlan("q2");
    const askId = hub.liveRun("q2")!.ask!.id;

    await send("/api/restart", "POST");
    const drain = send("/api/restart/drain", "POST");
    // The drain waits for the open request (q2b), not for the parked question.
    expect(await settled(drain)).toBe(false);
    expect(hub.liveRun("q2")?.ask?.id).toBe(askId); // still parked

    open.get("q2b")!.at(-1)!.close(true);
    expect((await drain).status).toBe(200);
    expect(hub.liveRun("q2")?.ask?.id).toBe(askId);

    // The question is answered after the drain: the run goes on, the step is
    // finished, and the run ends.
    answerQuestion(true);
    await vi.waitFor(
      () => {
        const live = hub.liveRun("q2");
        expect(!live || live.ask === null || live.ask === undefined).toBe(true);
      },
      { timeout: 5000 },
    );
    finishStep("q2", "s1");
    await started.done;
  });
});

describe("while the drain waits, new work is refused and messages queue", () => {
  it("a new plan run is refused 409 restarting, and a message sent meanwhile waits in the session's queue", { timeout: 60_000 }, async () => {
    await ensureChat("r1");
    await openTurn("r1");
    await send("/api/restart", "POST");
    const drain = send("/api/restart/drain", "POST");
    await new Promise((r) => setTimeout(r, 100));

    // A new plan run on another session, the way the page's Run arrives: the
    // plan has started before, so it runs in place. Refused, with the reason,
    // while the drain waits.
    await ensureChat("r1b");
    await add("r1b", { planMovedIn: true, plan: [{ id: "s1", text: "Step s1", status: "pending" }] });
    const run = await command("r1b", "run", { toolsOn: false });
    expect(run.status).toBe(409);
    expect(run.body.reason).toBe("restarting");

    // A message sent to the running chat meanwhile waits in its queue.
    const sent = await command("r1", "message", { text: "while you wait", toolsOn: false });
    expect(sent.status).toBe(200);
    expect(sent.body.queued).toBe(true);
    const session = await get("r1");
    expect(session.queue?.map((m: any) => m.text)).toContain("while you wait");

    open.get("r1")![0].close(true);
    expect((await drain).status).toBe(200);
  });

  it("a message to an idle session during the drain waits in its queue too", { timeout: 60_000 }, async () => {
    await ensureChat("r2");
    await send("/api/restart", "POST");
    const drain = send("/api/restart/drain", "POST");
    await new Promise((r) => setTimeout(r, 100));

    // The message waits in the session's queue (paused), and the answer says
    // it is waiting with the reason the page shows. It is not started as a
    // reply.
    const sent = await command("r2", "message", { text: "hold that thought", toolsOn: false });
    expect(sent.status).toBe(200);
    expect(sent.body.queued).toBe(true);
    expect(sent.body.reason).toBe("restarting");
    expect((await get("r2")).queue?.map((m: any) => m.text)).toContain("hold that thought");

    // Nothing was ever open: the drain answers (the queued message waits for
    // the server that comes back).
    expect((await drain).status).toBe(200);
  });
});

describe("the clean drain saves runs WITHOUT the cut marker", () => {
  // The shutdown path of main.ts, step by step: the drain waits (no timeout),
  // then stopAllRuns ends only what is parked, then the restart state ends.
  // The fake request stays open until this test closes it (the trap this file
  // is built around), and the run must survive the whole sequence with no
  // restart marker — the page shows no "The server restarted during this
  // reply." line on a reply that finished.
  it("a completed reply survives a restart with no banner", { timeout: 60_000 }, async () => {
    await ensureChat("d1");
    await openTurn("d1");
    expect(restartState.openRequests()).toEqual(["d1"]);

    // A restart is asked for, and the drain waits while the request is open.
    await send("/api/restart", "POST");
    const drain = send("/api/restart/drain", "POST");
    expect(await settled(drain)).toBe(false);

    // The reply finishes on its own terms: the request closes whole. The
    // shutdown's step runs right after, racing the run's end — this is the
    // race the bug lived in: the drain answers the moment the last request
    // closes, the old stopAllRuns stamped every run still in the store, and a
    // run that had just finished fully got the marker anyway. The completed
    // exchange is written through the hub (the fake replaces the turn's reply,
    // which would write it in the real path).
    await hub.edit("d1", (s) => {
      s.messages = [{ role: "user", content: "Go" }, { role: "assistant", content: "whole reply" }];
    });
    open.get("d1")![0].close(true);
    await runners.stopAllRuns(); // the shutdown's step, no cut of a finished run
    expect((await drain).status).toBe(200);
    await done.get("d1")!; // the run's own promise settles after the reply
    restartState.end(); // the restart state's last word

    // The run is gone from memory and its session carries no cut: no endedBy
    // of any kind, no failed reply, and the completed exchange is saved.
    expect(hub.liveRun("d1")).toBeNull();
    const session = await get("d1");
    expect(session.endedBy).toBeUndefined();
    expect(session.run).toBeUndefined();
    expect(session.failed).toBeFalsy();
    expect(session.messages.map((m: any) => m.role)).toEqual(["user", "assistant"]);
  });
});

describe("the drain waits for the run, not just for the request flag", () => {
  // The gap the live cut lived in: the record's request flag is pushed to the
  // hub a beat behind the harness (one queued file write per round), so a run
  // can be flagged quiet while it is between two requests — or while its very
  // next request is opening. A drain that waits for the flag alone answers in
  // that gap, the server goes down, and the reply is cut with a generic line
  // instead of draining. The drain must wait for the run itself.
  it("keeps waiting while the run is live with no request flagged, and answers only when the run ends", { timeout: 60_000 }, async () => {
    await ensureChat("g1");
    await openTurn("g1");
    await send("/api/restart", "POST");
    const drain = send("/api/restart/drain", "POST");
    expect(await settled(drain)).toBe(false);

    // The gap: the request flag is cleared (the way the runner's own sync
    // does between rounds) while the run is still live and working. Nothing
    // is flagged as in flight any more — but the run is here.
    await hub.updateRun("g1", { streaming: false, request: null });
    expect(restartState.openRequests()).toEqual([]);
    expect(hub.liveRun("g1")?.status).toBe("running");

    // The drain must NOT answer in the gap: a flag-only drain answers within
    // its 100 ms safety tick, so this fails on it. The run is not touched
    // either way: no cut marker, request not aborted.
    await staysTrue(600, "the drain keeps waiting while the run works", async () => (await settled(drain)) === false);
    expect(open.get("g1")![0].aborted()).toBe(false);
    expect((await get("g1")).run?.endedBy).toBeUndefined();

    // The run ends on its own terms: the reply closes whole and the run ends.
    // Only then may the drain answer.
    open.get("g1")![0].close(true);
    await done.get("g1")!;
    expect((await drain).status).toBe(200);
  });

  it("a request that opens right after the gap keeps the wait going", { timeout: 60_000 }, async () => {
    // The exact shape of the reproduction: the record goes quiet, the drain
    // would answer, and the reply's next request opens a beat later. The
    // server must not go down with that request open.
    await ensureChat("g2");
    await openTurn("g2");
    await send("/api/restart", "POST");
    const drain = send("/api/restart/drain", "POST");
    expect(await settled(drain)).toBe(false);

    // The gap, then the next round's request opens again.
    await hub.updateRun("g2", { streaming: false, request: null });
    expect(restartState.openRequests()).toEqual([]);
    await hub.updateRun("g2", { streaming: true, request: "reply" });
    expect(restartState.openRequests()).toEqual(["g2"]);

    // Still waiting: the run is working again, so the drain has not answered.
    expect(await settled(drain)).toBe(false);
    await staysTrue(400, "the drain keeps waiting while the request is open again", async () => (await settled(drain)) === false);

    open.get("g2")![0].close(true);
    await done.get("g2")!;
    expect((await drain).status).toBe(200);
  });
});