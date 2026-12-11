import { request as httpRequest } from "node:http";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests never touch the real data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { createApp } = await import("../api/main.ts");
const { eventRoutes, restartKind } = await import("../api/events.ts");
const { ensureChat } = await import("./createChat.ts");
const restartState = await import("../sessions/restartState.ts");

// A built client in a temp folder: the app is served from it, nothing else.
const root = realpathSync(mkdtempSync(path.join(tmpdir(), "wicho-dist-")));
const dist = path.join(root, "dist");
mkdirSync(dist, { recursive: true });
writeFileSync(path.join(dist, "index.html"), "<html>the app</html>");

// A raw request, so the path reaches the server as written.
function send(port: number, method: string, rawPath: string, headers: Record<string, string> = {}) {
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

// Opens an event stream over the app's own server and collects what comes.
async function listen(port: number, rawPath: string) {
  const ctl = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}${rawPath}`, { signal: ctl.signal });
  const events: { type: string; data: any }[] = [];
  let buffer = "";
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        for (let end; (end = buffer.indexOf("\n\n")) >= 0; ) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (block.startsWith(":")) continue;
          const type = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (type && data) events.push({ type, data: JSON.parse(data) });
        }
      }
    } catch {
      // aborted
    }
  })();
  const until = (pred: (events: { type: string; data: any }[]) => boolean) =>
    vi.waitFor(() => {
      if (!pred(events)) throw new Error(`not yet: ${events.map((e) => e.type).join(",")}`);
    });
  return { events, until, close: () => ctl.abort() };
}

// A session with a chat in it, through the app's own save route.
async function put(port: number, id: string, session: object = {}) {
  await ensureChat(id);
  const r = await fetch(`http://127.0.0.1:${port}/api/sessions/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, title: "Chat", messages: [], ...session }),
  });
  expect(r.status).toBeLessThan(300);
}

let server: import("../api/main.ts").AppServer;
let port: number;
beforeAll(async () => {
  server = createApp(dist);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
// Back to idle between tests, however one ended: the state is this process's.
afterEach(() => restartState.end());

describe("the restart request", () => {
  it("marks the server restart-pending, and says so on the stream the pages listen to", async () => {
    await put(port, "r-a");
    const global = await listen(port, "/api/events");
    await global.until((e) => e.length >= 2);
    // A fresh server: idle, told right after the snapshot. No ask is named,
    // so the event carries no `kind`: there is no restart to talk about.
    expect(global.events[1]).toEqual({ type: "restart", data: { id: "", state: "idle", askedAt: null, open: 0, live: 0 } });

    const r = await send(port, "POST", "/api/restart");
    expect(r.status).toBe(202);
    expect(JSON.parse(r.body)).toEqual({ restarting: true });
    expect(restartState.isAsked()).toBe(true);
    // The page hears the state go pending before the server goes down: what it
    // is, how many runs are live, and nothing about any chat.
    await global.until((e) => e.some((x) => x.type === "restart" && x.data.state === "pending"));
    for (const e of global.events.filter((x) => x.type === "restart")) {
      expect(e.data.id).toBe("");
      expect(e.data).not.toHaveProperty("messages");
      expect(JSON.stringify(e)).not.toContain("Chat");
    }
    // A second ask while already pending is said once, not again.
    await send(port, "POST", "/api/restart");
    expect(global.events.filter((x) => x.type === "restart" && x.data.state === "pending").length).toBe(1);
    global.close();
  });

  it("is refused from anywhere that isn't this computer, and marks nothing", async () => {
    // A forwarded request is never from this computer, even on a loopback socket.
    const forwarded = await send(port, "POST", "/api/restart", { "x-forwarded-for": "192.168.1.50" });
    expect(forwarded.status).toBe(403);
    expect(forwarded.body).toContain("this computer");
    expect(restartState.isAsked()).toBe(false);
    // A read of the route is refused too (the place is loopback-only first,
    // then the method).
    expect((await send(port, "GET", "/api/restart")).status).toBe(405);
    expect(restartState.isAsked()).toBe(false);
  });
});

// The drain: the manager asks the server to mark its runs cut by the restart
// and save them, before the signal. It is a separate route so the ask and the
// drain are two calls: the manager asks, waits for the answer, then signals.
describe("the drain route", () => {
  it("refuses when no restart was asked for, and is loopback and POST only", async () => {
    const r = await send(port, "POST", "/api/restart/drain");
    expect(r.status).toBe(409);
    expect((await send(port, "GET", "/api/restart/drain")).status).toBe(405);
    const forwarded = await send(port, "POST", "/api/restart/drain", { "x-forwarded-for": "192.168.1.50" });
    expect(forwarded.status).toBe(403);
    expect(restartState.isAsked()).toBe(false);
  });

  it("answers what it drained once a restart was asked for", async () => {
    restartState.begin();
    const r = await send(port, "POST", "/api/restart/drain");
    expect(r.status).toBe(200);
    // No runs are live here, so nothing was drained; the shape is the point.
    expect(JSON.parse(r.body)).toEqual({ drained: [] });
    restartState.end();
  });
});

// The state is cleared where the process ends, and a fresh start begins idle:
// the state dies with the process, so nothing of it is stored, and the server
// that comes back reads idle at start.
describe("a fresh start", () => {
  it("begins idle even after a restart was asked for", async () => {
    restartState.begin();
    expect(restartState.state()).toBe("pending");
    restartState.end(); // the shutdown path: the last word of the state
    expect(restartState.state()).toBe("idle");
    expect(restartState.isAsked()).toBe(false);
  });

  it("is never written to a session file", async () => {
    await put(port, "r-b");
    restartState.begin();
    const r = await fetch(`http://127.0.0.1:${port}/api/sessions/r-b`);
    const session = await r.json();
    expect(session.restart).toBeUndefined();
    expect(session.drain).toBeUndefined();
    expect(JSON.stringify(session)).not.toContain("pending");
  });
});

// The words the server puts on its `restart` events (the `kind`, decided in
// events.ts): "pending" while a restart of this server is going, "done" when
// the event names an ask from before this process started — the new server's
// word that the restart is over. The page only draws what the event says.
describe("the restart event's words", () => {
  // The event routes, driven over a real socket with the process start named,
  // so the test does not rest on the clock: an ask the process names as older
  // than its own start can only be the server that went down.
  let kindServer: http.Server;
  let kindBase = "";
  // A second server whose named start is NOW: an ask the test sets as older
  // than it is the server that went down, so the event says the restart is
  // done (the shape the app that comes back has, told by the manager).
  let doneServer: http.Server;
  let doneBase = "";
  beforeAll(async () => {
    kindServer = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      const r = { req, res, parts: url.pathname.split("/").filter(Boolean).slice(1), method: req.method ?? "GET", search: url.search };
      // The start is named far in the past: every ask this test makes is newer
      // than the process, so the state decides the kind (the "done" case is
      // checked with numbers of its own below).
      void eventRoutes(r, 40, undefined, Date.now() - 60_000).catch(() => {});
    });
    await new Promise<void>((ok) => kindServer.listen(0, "127.0.0.1", ok));
    kindBase = `http://127.0.0.1:${(kindServer.address() as AddressInfo).port}/api`;

    doneServer = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      const r = { req, res, parts: url.pathname.split("/").filter(Boolean).slice(1), method: req.method ?? "GET", search: url.search };
      // The start is named now, so an ask set before the stream opens is older
      // than it: the event is the new server's word that the restart is done.
      void eventRoutes(r, 40, undefined, Date.now()).catch(() => {});
    });
    await new Promise<void>((ok) => doneServer.listen(0, "127.0.0.1", ok));
    doneBase = `http://127.0.0.1:${(doneServer.address() as AddressInfo).port}/api`;
  });
  afterAll(() => {
    kindServer.closeAllConnections();
    kindServer.close();
    doneServer.closeAllConnections();
    doneServer.close();
  });

  // Opens a stream on the named-start server and collects what comes.
  async function listenKinds(base: string) {
    const ctl = new AbortController();
    const res = await fetch(`${base}/events`, { signal: ctl.signal });
    const events: { type: string; data: any }[] = [];
    let buffer = "";
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          buffer += decoder.decode(value, { stream: true });
          for (let end; (end = buffer.indexOf("\n\n")) >= 0; ) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (block.startsWith(":")) continue;
            const type = /^event: (.*)$/m.exec(block)?.[1];
            const data = /^data: (.*)$/m.exec(block)?.[1];
            if (type && data) events.push({ type, data: JSON.parse(data) });
          }
        }
      } catch {
        // aborted
      }
    })();
    const until = (pred: (events: { type: string; data: any }[]) => boolean) =>
      vi.waitFor(() => {
        if (!pred(events)) throw new Error(`not yet: ${events.map((e) => e.type).join(",")}`);
      });
    return { events, until, close: () => ctl.abort() };
  }

  it("says pending while the restart is this server's own, and nothing when there is no restart", async () => {
    const stream = await listenKinds(kindBase);
    await stream.until((e) => e.some((x) => x.type === "restart"));
    // A fresh server: idle, no ask named, so no `kind` (nothing to talk about).
    const first = stream.events.find((x) => x.type === "restart")!;
    expect(first.data).toMatchObject({ state: "idle", askedAt: null });
    expect(first.data.kind).toBeUndefined();

    // A restart asked for now: newer than the named process start, so it is
    // this server's own, and the event says "pending".
    restartState.begin();
    await stream.until((e) => e.some((x) => x.type === "restart" && x.data.state === "pending"));
    const pending = stream.events.find((x) => x.type === "restart" && x.data.state === "pending")!;
    expect(pending.data.kind).toBe("pending");
    expect(typeof pending.data.askedAt).toBe("number");

    // The shutdown's last word: idle, the ask gone, and no kind — this
    // server's own end is not a "done" (the new server says that, below).
    restartState.end();
    await stream.until((e) => e.some((x) => x.type === "restart" && x.data.state === "idle" && x.data.askedAt === null));
    const ended = stream.events.filter((x) => x.type === "restart" && x.data.state === "idle").pop()!;
    expect(ended.data.kind).toBeUndefined();
    stream.close();
  });

  it("the server that comes back says the restart is done with its first event", async () => {
    // The decision is one comparison: an event that names an ask from before
    // this process started is the new server's word that the restart is done.
    // Checked with numbers of its own, so it does not rest on a clock:
    expect(restartKind({ state: "idle", askedAt: 100 }, 200)).toBe("done"); // the ask is older: the server that came back
    expect(restartKind({ state: "pending", askedAt: 300 }, 200)).toBe("pending"); // the ask is newer: this server's own
    expect(restartKind({ state: "idle", askedAt: null }, 200)).toBeUndefined(); // no ask: nothing to talk about
    expect(restartKind({ state: "idle" }, 200)).toBeUndefined(); // a plain stop: no restart was done

    // The live check, the way the app that comes back has it: the manager
    // told it the ask's time (the environment tell, see main.ts), so its
    // first event names an ask older than its own start — the server's word
    // that the restart is done.
    const told = Date.now() - 10_000; // the ask that began the restart, before this server's start
    restartState.setAskedAt(told);
    try {
      const stream = await listenKinds(doneBase);
      await stream.until((e) => e.some((x) => x.type === "restart"));
      const first = stream.events.find((x) => x.type === "restart")!;
      // The state is this server's own: idle, no restart of its own going.
      // The kind is the routes' word on the event: the ask it names is older
      // than the process start, so the event says the restart is done.
      expect(first.data).toMatchObject({ state: "idle", askedAt: told });
      expect(first.data.kind).toBe("done");
      stream.close();
    } finally {
      restartState.end(); // forgets the tell, as a plain stop does
      expect(restartState.askedAtTime()).toBeNull();
    }
  });
});