import { request as httpRequest } from "node:http";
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
    // A fresh server: idle, told right after the snapshot.
    expect(global.events[1]).toEqual({ type: "restart", data: { id: "", state: "idle", open: 0, live: 0 } });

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