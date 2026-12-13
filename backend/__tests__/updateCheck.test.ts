// The update check: whether the built client on disk is newer than this
// server process. The server decides (AGENTS.md: the server decides); the
// page is only told. The answers tested here:
//
//  - statusOf: a file written after the start says "update available", and a
//    folder that cannot be read says "no update" (never an error, never a guess).
//  - the answer also names the bundle on disk: the built page's main script
//    filename, only for a server that serves the built page (the dev and
//    preview servers answer null, even when the folder holds a build).
//  - the watch: a change of the answer goes out once on the hub as an `update`
//    event, and a state that has not moved is not said again.
//  - GET /api/update-check answers the same thing over an ordinary request,
//    and only with GET.
//
// The freshness module is re-imported per test (vi.resetModules) so its
// per-process state (the start time, the watched folder, the last announced
// answer) starts clean; the hub is the real one, so an event published here
// is the event the stream sends.
import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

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

// A build folder in a temp place: files the test writes with chosen times.
const root = realpathSync(mkdtempSync(path.join(tmpdir(), "wicho-update-")));

// The freshness module, fresh per test: its state is per-process.
async function freshModule() {
  vi.resetModules();
  return import("../sessions/buildFreshness.ts");
}

describe("the freshness check", () => {
  it("says no update before the server says when it started", async () => {
    const m = await freshModule();
    const dist = path.join(root, "a");
    mkdirSync(dist, { recursive: true });
    writeFileSync(path.join(dist, "index.html"), "<html/>");
    // No start time named: there is nothing to compare against.
    expect(await m.statusOf(dist)).toEqual({ updateAvailable: false, builtAt: expect.any(Number), bundle: null });
  });

  it("says an update when a build file is newer than the start, and none when it is older", async () => {
    const m = await freshModule();
    const dist = path.join(root, "b");
    mkdirSync(path.join(dist, "assets"), { recursive: true });
    writeFileSync(path.join(dist, "index.html"), "<html/>");
    writeFileSync(path.join(dist, "assets", "app-1.js"), "console.log(1)");
    const start = Date.now();
    m.setStartedAt(start);

    // Everything written before the start: no update.
    const old = new Date(start - 60_000);
    utimesSync(path.join(dist, "index.html"), old, old);
    utimesSync(path.join(dist, "assets", "app-1.js"), old, old);
    expect(await m.statusOf(dist)).toEqual({ updateAvailable: false, builtAt: expect.any(Number), bundle: null });

    // A new file in the assets folder, after the start: an update.
    writeFileSync(path.join(dist, "assets", "app-2.js"), "console.log(2)");
    const newer = await m.statusOf(dist);
    expect(newer.updateAvailable).toBe(true);
    expect(newer.builtAt).toBeGreaterThan(start);
  });

  it("says no update for a folder that cannot be read, never an error", async () => {
    const m = await freshModule();
    m.setStartedAt(Date.now() - 60_000);
    expect(await m.statusOf(path.join(root, "does-not-exist"))).toEqual({ updateAvailable: false, builtAt: 0, bundle: null });
  });

  it("names the bundle on disk only for a server that serves the built page", async () => {
    const m = await freshModule();
    const dist = path.join(root, "e");
    mkdirSync(dist, { recursive: true });
    // What the page build writes: a hashed main script named in index.html.
    writeFileSync(path.join(dist, "index.html"), '<!doctype html>\n<html><head><script type="module" crossorigin src="/assets/index-R7mtX99_.js"></script></head><body><div id="root"></div></body></html>');
    // The start is named a second in the future, so every file written so far
    // is older than it: only the bundle answer is under test here.
    m.setStartedAt(Date.now() + 1000);

    // A server that serves the built page: the main script's filename.
    m.setServesBuiltPage(true);
    expect(await m.statusOf(dist)).toEqual({ updateAvailable: false, builtAt: expect.any(Number), bundle: "index-R7mtX99_.js" });

    // A server that serves source (the dev and preview servers) answers null
    // even when the folder holds a build: its page never loads it.
    m.setServesBuiltPage(false);
    const fromSource = await m.statusOf(dist);
    expect(fromSource.bundle).toBeNull();
    expect(fromSource.updateAvailable).toBe(false);
  });

  it("says no bundle for a folder with no built page, never an error", async () => {
    const m = await freshModule();
    m.setServesBuiltPage(true);
    m.setStartedAt(Date.now() + 1000);
    // No folder at all: no build, and no error.
    expect(await m.statusOf(path.join(root, "no-build"))).toEqual({ updateAvailable: false, builtAt: 0, bundle: null });
    // A folder whose index.html names no script: no bundle, and no error.
    const bare = path.join(root, "f");
    mkdirSync(bare, { recursive: true });
    writeFileSync(path.join(bare, "index.html"), "<html/>");
    expect((await m.statusOf(bare)).bundle).toBeNull();
  });

  it("announces a move of the answer once, and not a state that has not moved", async () => {
    // The freshness module is loaded first (it resets the module graph), then
    // the hub from the same graph, so the event published here is the event
    // the subscription below sees.
    const m = await freshModule();
    const hub = await import("../sessions/runHub.ts");
    const dist = path.join(root, "c");
    mkdirSync(dist, { recursive: true });
    writeFileSync(path.join(dist, "index.html"), "<html/>");
    // The start is named a second in the future, so every file written so far
    // is older than it: the first check must say "no update".
    m.setStartedAt(Date.now() + 1000);

    const seen: unknown[] = [];
    const stop = hub.subscribe((e) => {
      if (e.type === "update") seen.push(e.data);
    });
    try {
      m.startUpdateWatch(dist);
      // The first check goes out right away (no update yet): said once.
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(seen[0]).toEqual({ updateAvailable: false, builtAt: expect.any(Number) });
      // A check that finds the same answer says nothing again.
      await m.recheck();
      expect(seen).toHaveLength(1);
      // A build lands: the answer moves, and the move is said. The file gets
      // a time in the future, past the start named above, so the check's
      // answer does not rest on the clock's resolution.
      const newer = new Date(Date.now() + 2000);
      writeFileSync(path.join(dist, "index.html"), "<html>new</html>");
      utimesSync(path.join(dist, "index.html"), newer, newer);
      await m.recheck();
      await vi.waitFor(() => expect(seen).toHaveLength(2));
      expect((seen[1] as any).updateAvailable).toBe(true);
      await m.recheck();
      expect(seen).toHaveLength(2);
    } finally {
      stop();
    }
  });
});

describe("the update-check route", () => {
  it("answers the same thing the event says, and only with GET", async () => {
    // The modules reset first, so the route and the freshness module share
    // one copy of the state (a reset after the import would split them).
    await freshModule();
    const { updateRoutes } = await import("../api/updateRoutes.ts");
    const m = await import("../sessions/buildFreshness.ts");
    const dist = path.join(root, "d");
    mkdirSync(dist, { recursive: true });
    writeFileSync(path.join(dist, "index.html"), "<html/>");
    m.setStartedAt(Date.now());
    m.setDistFolder(dist);
    writeFileSync(path.join(dist, "index.html"), "<html>new</html>"); // newer than the start

    const answer = await callRoute(updateRoutes, "GET", ["update-check"]);
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({ updateAvailable: true, builtAt: expect.any(Number), bundle: null });
    expect((await callRoute(updateRoutes, "POST", ["update-check"])).status).toBe(405);
  });

  it("names the bundle on disk when the server serves the built page", async () => {
    // The modules reset first, so the route and the freshness module share
    // one copy of the state (a reset after the import would split them).
    await freshModule();
    const { updateRoutes } = await import("../api/updateRoutes.ts");
    const m = await import("../sessions/buildFreshness.ts");
    const dist = path.join(root, "g");
    mkdirSync(dist, { recursive: true });
    writeFileSync(path.join(dist, "index.html"), '<html><head><script type="module" crossorigin src="/assets/index-abc123_.js"></script></head></html>');
    // The start is named a second in the future, so nothing is newer: the
    // answer is "no update" plus the bundle's name.
    m.setStartedAt(Date.now() + 1000);
    m.setDistFolder(dist);
    m.setServesBuiltPage(true);

    const answer = await callRoute(updateRoutes, "GET", ["update-check"]);
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({ updateAvailable: false, builtAt: expect.any(Number), bundle: "index-abc123_.js" });
  });

  it("says no update when the server named no folder", async () => {
    await freshModule();
    const { updateRoutes } = await import("../api/updateRoutes.ts");
    const answer = await callRoute(updateRoutes, "GET", ["update-check"]);
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({ updateAvailable: false, builtAt: 0, bundle: null });
  });
});

// A route call against a fake response: what the module wrote, and its status.
// A refused method throws its HttpError, the way it does behind the router;
// the status the caller gets is the error's.
async function callRoute(routes: (r: any) => Promise<boolean>, method: string, parts: string[]) {
  let body = "";
  const res = {
    statusCode: 200,
    setHeader() {},
    end: (t?: string) => void (body = t ?? ""),
  } as any;
  try {
    const handled = await routes({ req: {}, res, parts, method, search: "" });
    expect(handled).toBe(true);
  } catch (e: any) {
    return { status: e?.status ?? 500, body: e?.message ?? "" };
  }
  // The status the module set (sendJson writes it before end).
  return { status: res.statusCode, body };
}