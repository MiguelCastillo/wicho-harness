// The trajectory view's routes (backend/api/trajectoryRoutes.ts) through the
// app's real /api handler: the list of viewable chats and one chat's
// trajectory (shared/sessions/trajectory.ts). A well-shaped id with no saved
// session is a 404, an id shaped like a path is a 400 that touches nothing,
// reading never changes the saved session, and the routes sit behind the
// pairing gate.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A home of this file's own: the list reads the whole sessions folder, which
// other test files write sessions into.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { handler } = await import("../api/plugin.ts");
const { sessionFile } = await import("../sessions/sessionFile.ts");
const { dataDir } = await import("../platform/dataDir.ts");
const { sessionsDir } = await import("../tools/disk.ts");
const { logsDir } = await import("../platform/log.ts");
// Only to write an audit file the routes must not read; this test never reads it.
const { auditDir } = await import("../platform/audit.ts");

const T0 = Date.parse("2030-02-01T10:00:00Z");

let front: Server;
let url = "";

const saveChat = (id: string, session: Record<string, unknown>) => {
  mkdirSync(path.dirname(sessionFile(id)), { recursive: true });
  writeFileSync(sessionFile(id), JSON.stringify({ id, messages: [], ...session }));
};

async function api(route: string, init: RequestInit = {}) {
  const res = await fetch(`${url}${route}`, init);
  const text = await res.text();
  return { status: res.status, text, json: text ? JSON.parse(text) : undefined };
}

beforeAll(async () => {
  front = createServer((req, res) => (handler as any)(req, res, () => {}));
  await new Promise<void>((r) => front.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
});
afterAll(() => {
  front.closeAllConnections();
  front.close();
});

beforeEach(() => {
  expect(sessionsDir.startsWith(home.dir)).toBe(true);
  // A plain chat, a chat with a plan and one with only a past plan.
  saveChat("traj-plain", { title: "Plain chat", updatedAt: T0 });
  saveChat("traj-plan", {
    title: "Plan chat",
    updatedAt: T0 + 60_000,
    plan: [{ id: "s1", text: "First step", status: "done" }],
    messages: [
      { role: "user", content: "go", planStep: "s1", opensStep: true },
      { role: "assistant", content: "working", planStep: "s1", toolCalls: [{ id: "c1", name: "run_command", arguments: '{"command":"ls"}' }] },
      { role: "tool", toolCallId: "c1", content: "Error: nope", stats: { ms: 25 } },
      { role: "assistant", content: "done", planStep: "s1", replyLog: { stopReason: "end_turn", outputTokens: 8 }, took: { ms: 1200 } },
    ],
  });
  saveChat("traj-past", { title: "Past chat", updatedAt: T0 + 120_000, plan: null, pastPlans: [{ steps: [{ id: "p1", text: "Old", status: "done" }] }] });
  // Folders the list must skip: not a session id's shape, no session.json,
  // and a session.json that can't be read.
  mkdirSync(path.join(sessionsDir, "Bad Folder"), { recursive: true });
  mkdirSync(path.join(sessionsDir, "nosession"), { recursive: true });
  mkdirSync(path.join(sessionsDir, "brokenjson"), { recursive: true });
  writeFileSync(path.join(sessionsDir, "brokenjson", "session.json"), "{ not json");
});

describe("trajectory routes", () => {
  it("lists every viewable chat newest first, with its id, title, last saved time and whether it has a plan", async () => {
    const r = await api("/trajectories");
    expect(r.status).toBe(200);
    expect(r.json.chats).toEqual([
      { id: "traj-past", title: "Past chat", updatedAt: T0 + 120_000, hasPlan: true },
      { id: "traj-plan", title: "Plan chat", updatedAt: T0 + 60_000, hasPlan: true },
      { id: "traj-plain", title: "Plain chat", updatedAt: T0, hasPlan: false },
    ]);
    // Nothing but the rows: no messages, no session fields beyond these.
    expect(r.text).not.toContain("working");
    expect(r.text).not.toContain("First step");
  });

  it("reads one chat's trajectory: events, step groups and totals, as the reader says", async () => {
    const before = readFileSync(sessionFile("traj-plan"), "utf8");
    const r = await api("/trajectories/traj-plan");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: "traj-plan", title: "Plan chat", updatedAt: T0 + 60_000, hasPlan: true });
    const t = r.json.trajectory;
    expect(t.totals).toEqual({
      userMessages: 0, modelTurns: 2, toolCalls: 1, failedToolCalls: 1, markers: 2, outputTokens: 8,
      replyMs: 1200, turnMs: null, toolMs: 25, toolRunTimes: 1,
      tokens: { fresh: null, reused: null, written: 8, total: 8, turnsWithoutCounts: 2 },
    });
    expect(t.events.map((e: any) => (e.kind === "marker" ? e.marker : e.kind))).toEqual(["stepStart", "model", "tool", "model", "stepEnd"]);
    // A chat saved before turn and call times existed: the call is timed by
    // its run time, marked as such; the reply's time stays the reply's, and
    // no turn gets one.
    expect(t.events[2]).toMatchObject({
      kind: "tool", callId: "c1", name: "run_command", arguments: '{"command":"ls"}', ok: false,
      runMs: 25, timeMs: 25, timeFrom: "run",
    });
    expect(t.events[3]).toMatchObject({ kind: "model", text: "done", stopReason: "end_turn", outputTokens: 8, replyMs: 1200 });
    expect(t.events[3].timeMs).toBeUndefined();
    expect(t.events[4]).toMatchObject({ kind: "marker", marker: "stepEnd", status: "done", stepId: "s1" });
    expect(t.groups).toHaveLength(1);
    expect(t.groups[0]).toMatchObject({ plan: "current", stepId: "s1", text: "First step", status: "done", replyMs: 1200 });
    expect(t.groups[0].events).toHaveLength(5);
    // Reading never changes the saved session.
    expect(readFileSync(sessionFile("traj-plan"), "utf8")).toBe(before);
  });

  it("times a turn saved without its own time from the server log, never from the audit log", async () => {
    const day = "2030-02-01";
    const idAt = (serial: string) => `${T0.toString(36)}${serial}`;
    const inLog = idAt("01");
    const onlyInAudit = idAt("02");
    const notLogged = idAt("03");
    const saved = idAt("04");
    const end = (id: string, ms: number, tokens?: object) =>
      JSON.stringify({ t: `${day}T10:00:01Z`, pid: 1, event: "upstream.end", id, outcome: "done", ms, ...(tokens ? { tokens } : {}) });
    mkdirSync(logsDir(), { recursive: true });
    writeFileSync(
      path.join(logsDir(), `server-${day}.log`),
      [end(inLog, 1800, { input: 100, cacheRead: 2000, cacheWrite: 0, output: 30 }), end(saved, 99_999, { input: 7, cacheRead: 0, cacheWrite: 0, output: 4 })].join("\n") + "\n",
    );
    mkdirSync(auditDir(), { recursive: true });
    writeFileSync(path.join(auditDir(), `audit-${day}.log`), end(onlyInAudit, 5000, { input: 1, cacheRead: 1, cacheWrite: 0, output: 1 }) + "\n");
    saveChat("traj-old", {
      title: "Old chat",
      updatedAt: T0,
      messages: [
        { role: "user", content: "go" },
        { role: "assistant", content: "a", replyLog: { requestId: inLog } },
        { role: "assistant", content: "b", replyLog: { requestId: onlyInAudit } },
        { role: "assistant", content: "c", replyLog: { requestId: notLogged }, stats: { ms: 400 }, took: { ms: 9000 } },
        { role: "assistant", content: "d", turnMs: 700, replyLog: { requestId: saved } },
      ],
    });
    const before = readFileSync(sessionFile("traj-old"), "utf8");
    const t = (await api("/trajectories/traj-old")).json.trajectory;
    const [, a, b, c, d] = t.events;
    expect(a).toMatchObject({
      kind: "model", requestId: inLog, timeMs: 1800, timeFrom: "serverLog",
    });
    expect(a.tokens).toEqual({ fresh: 100, reused: 2000, written: 30 });
    // Only the audit log has it: still untimed and without counts.
    expect(b.timeMs).toBeUndefined();
    expect(b.timeFrom).toBeUndefined();
    expect(b.tokens).toBeUndefined();
    // Not logged: untimed, and neither the thinking nor the reply's time stands in.
    expect(c.timeMs).toBeUndefined();
    expect(c.tokens).toBeUndefined();
    expect(c).toMatchObject({ thinkingMs: 400, replyMs: 9000 });
    // A saved turn time wins over the log's; its counts still come from the log.
    expect(d).toMatchObject({ timeMs: 700 });
    expect(d.tokens).toEqual({ fresh: 7, reused: 0, written: 4 });
    expect(d.timeFrom).toBeUndefined();
    expect(t.totals.turnMs).toBe(2500);
    // The run's tokens add up only the logged turns; the other two are counted.
    expect(t.totals.tokens).toEqual({ fresh: 107, reused: 2000, written: 34, total: 2141, turnsWithoutCounts: 2 });
    expect(readFileSync(sessionFile("traj-old"), "utf8")).toBe(before);
    // The other tests count the listed chats.
    rmSync(path.dirname(sessionFile("traj-old")), { recursive: true });
  });

  it("answers 404 for a well-shaped id with no saved session", async () => {
    expect(await api("/trajectories/nosuchchat")).toMatchObject({ status: 404 });
    expect((await api("/trajectories/nosuchchat")).json.error).toMatch(/No such session/);
  });

  it("refuses an id shaped like a path with a 400, and touches nothing", async () => {
    // Something a path could reach if it were let through.
    const sentinel = path.join(dataDir(), "sentinel.txt");
    mkdirSync(path.dirname(sentinel), { recursive: true });
    writeFileSync(sentinel, "still here");
    const bad = [
      "/trajectories/..%2F..%2Fsentinel.txt",
      "/trajectories/a%2Fb",
      "/trajectories/.hidden",
      "/trajectories/%E0%A4%A",
      "/trajectories/with%20space",
      "/trajectories/TRAJ-PLAN",
      "/trajectories/x".padEnd(80, "y"),
    ];
    for (const route of bad) {
      const r = await api(route);
      expect(r.status, route).toBe(400);
      expect(r.json.error, route).toMatch(/Not a session id/);
    }
    expect(readFileSync(sentinel, "utf8")).toBe("still here");
    expect((await api("/trajectories")).json.chats).toHaveLength(3);
  });

  it("is read-only: anything but a GET on these routes is not found", async () => {
    expect((await api("/trajectories/traj-plain", { method: "DELETE" })).status).toBe(404);
    expect((await api("/trajectories", { method: "POST" })).status).toBe(404);
    expect((await api("/trajectories/traj-plain/extra")).status).toBe(404);
  });

  it("is behind the pairing gate: a request that isn't from this computer is refused", async () => {
    const r = await api("/trajectories", { headers: { "x-forwarded-for": "203.0.113.9" } });
    expect(r.status).toBe(401);
    expect(r.text).not.toContain("traj-plain");
    const d = await api("/trajectories/traj-plain", { headers: { "x-forwarded-for": "203.0.113.9" } });
    expect(d.status).toBe(401);
    expect(d.text).not.toContain("done");
  });
});