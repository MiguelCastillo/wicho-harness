// The update check: which build is on disk, and telling the pages when it
// changes. The server decides (AGENTS.md: the server decides); the page is
// only told. The answers tested here:
//
//  - statusOf: the answer names the bundle on disk — the built page's main
//    script filename, only for a server that serves the built page (the dev
//    and preview servers answer null, even when the folder holds a build) —
//    and the version label the build stamped into the folder (version.json),
//    with the same gate and the same "unknown, never invented" for a folder
//    that cannot be read or holds no stamp (never an error, never a guess);
//  - serverVersion: the running server's own label, computed once when the
//    process starts (platform/serverVersion.ts) and answered beside the
//    folder's — null when nothing started one;
//  - the watch: the version identity is the set of file names under the
//    build folder (assets included). A change of the set goes out once on
//    the hub as an `update` event carrying the new main script name; the
//    same set (a rewrite that keeps the names) is not said again; no build
//    is never announced; and a burst of changes is coalesced by the debounce
//    into one look and one announce.
//  - GET /api/update-check answers the same thing over an ordinary request,
//    and only with GET.
//
// The freshness module is re-imported per test (vi.resetModules) so its
// per-process state (the watched folder, the last announced set) starts
// clean; the hub is the real one, so an event published here is the event
// the stream sends.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

// A build folder in a temp place: files the test writes with chosen names.
const root = realpathSync(mkdtempSync(path.join(tmpdir(), "wicho-update-")));

// The freshness module, fresh per test: its state is per-process.
async function freshModule() {
  vi.resetModules();
  return import("../sessions/buildFreshness.ts");
}

describe("the freshness check", () => {
  it("names the bundle on disk only for a server that serves the built page", async () => {
    const m = await freshModule();
    const dist = path.join(root, "e");
    mkdirSync(dist, { recursive: true });
    // What the page build writes: a hashed main script named in index.html,
    // and the version stamp beside it (version.json, see buildStamp.ts).
    writeFileSync(path.join(dist, "index.html"), '<!doctype html>\n<html><head><script type="module" crossorigin src="/assets/index-R7mtX99_.js"></script></head><body><div id="root"></div></body></html>');
    writeFileSync(path.join(dist, "version.json"), '{"version":"20261213-a1b2c3d4"}\n');

    // A server that serves the built page: the main script's filename, and
    // the stamp the build left in the folder.
    m.setServesBuiltPage(true);
    expect(await m.statusOf(dist)).toEqual({ bundle: "index-R7mtX99_.js", version: "20261213-a1b2c3d4" });

    // A server that serves source (the dev and preview servers) answers null
    // even when the folder holds a build: its page never loads it, so it
    // names neither the bundle nor its stamp.
    m.setServesBuiltPage(false);
    expect(await m.statusOf(dist)).toEqual({ bundle: null, version: null });
  });

  it("says no bundle for a folder that cannot be read, never an error", async () => {
    const m = await freshModule();
    m.setServesBuiltPage(true);
    // No folder at all: no build, and no error.
    expect(await m.statusOf(path.join(root, "no-build"))).toEqual({ bundle: null, version: null });
    // A folder whose index.html names no script: no bundle, and no error.
    const bare = path.join(root, "f");
    mkdirSync(bare, { recursive: true });
    writeFileSync(path.join(bare, "index.html"), "<html/>");
    expect(await m.statusOf(bare)).toEqual({ bundle: null, version: null });
  });

  it("announces once when the set of file names changes, and stays silent for the same set", async () => {
    // The freshness module is loaded first (it resets the module graph), then
    // the hub from the same graph, so the event published here is the event
    // the subscription below sees.
    const m = await freshModule();
    const hub = await import("../sessions/runHub.ts");
    const dist = path.join(root, "c");
    mkdirSync(path.join(dist, "assets"), { recursive: true });
    const page = (main: string) => `<!doctype html>\n<html><head><script type="module" crossorigin src="/assets/${main}"></script></head><body><div id="root"></div></body></html>`;
    writeFileSync(path.join(dist, "index.html"), page("index-1.js"));
    writeFileSync(path.join(dist, "assets", "index-1.js"), "console.log(1)");
    // The stamp the build leaves beside the bundles: the announce carries it
    // as the version label of the build that lands.
    writeFileSync(path.join(dist, "version.json"), '{"version":"20261213-abcdef12"}\n');
    m.setServesBuiltPage(true);

    const seen: any[] = [];
    const stop = hub.subscribe((e) => {
      if (e.type === "update") seen.push(e.data);
    });
    try {
      m.startUpdateWatch(dist);
      // The first look only records the set: a build that was already there
      // is not news, so nothing goes out.
      await sleep(m.DEBOUNCE_MS + 500);
      expect(seen).toHaveLength(0);

      // A rewrite that keeps every file name (content changed, set did not):
      // the watch fires, the look happens, and the silence is the answer.
      writeFileSync(path.join(dist, "assets", "index-1.js"), "console.log(2)");
      writeFileSync(path.join(dist, "index.html"), page("index-1.js"));
      await sleep(m.DEBOUNCE_MS + 800);
      expect(seen).toHaveLength(0);

      // A new build lands: the hashed names change, so the set changes —
      // announced once, carrying the new main script name.
      writeFileSync(path.join(dist, "assets", "index-2.js"), "console.log(2)");
      rmSync(path.join(dist, "assets", "index-1.js"));
      writeFileSync(path.join(dist, "index.html"), page("index-2.js"));
      await sleep(m.DEBOUNCE_MS + 800);
      expect(seen).toHaveLength(1);
      expect(seen[0].bundle).toBe("index-2.js");
      // And the version label the landing build stamped, beside the name.
      expect(seen[0].version).toBe("20261213-abcdef12");

      // A check that finds the same set says nothing again.
      await m.recheck();
      expect(seen).toHaveLength(1);
    } finally {
      stop();
      m.stopUpdateWatch();
    }
  }, 20_000);

  it("stays silent with no build, and announces when the first build lands", async () => {
    const m = await freshModule();
    const hub = await import("../sessions/runHub.ts");
    const dist = path.join(root, "no-build-watch");
    m.setServesBuiltPage(true);

    const seen: any[] = [];
    const stop = hub.subscribe((e) => {
      if (e.type === "update") seen.push(e.data);
    });
    try {
      // The folder does not exist: the watch finds nothing to watch (no
      // error), and the check has no build to announce.
      m.startUpdateWatch(dist);
      await m.recheck();
      await sleep(100);
      expect(seen).toHaveLength(0);

      // The first build lands (the poll is the safety net that would find
      // it; here the check stands in for it): a set from nothing is news.
      mkdirSync(path.join(dist, "assets"), { recursive: true });
      writeFileSync(path.join(dist, "index.html"), '<html><head><script type="module" crossorigin src="/assets/index-9.js"></script></head><body></body></html>');
      writeFileSync(path.join(dist, "assets", "index-9.js"), "");
      await m.recheck();
      expect(seen).toHaveLength(1);
      expect(seen[0].bundle).toBe("index-9.js");
    } finally {
      stop();
      m.stopUpdateWatch();
    }
  });

  it("coalesces a burst of changes into one announce", async () => {
    const m = await freshModule();
    const hub = await import("../sessions/runHub.ts");
    const dist = path.join(root, "burst");
    mkdirSync(path.join(dist, "assets"), { recursive: true });
    writeFileSync(path.join(dist, "index.html"), "<html/>");
    m.setServesBuiltPage(true);

    const seen: any[] = [];
    const stop = hub.subscribe((e) => {
      if (e.type === "update") seen.push(e.data);
    });
    try {
      m.startUpdateWatch(dist);
      await sleep(m.DEBOUNCE_MS + 300); // the first look records the set
      expect(seen).toHaveLength(0);

      // A burst, the way one build writes: many files in quick succession,
      // each firing a watch event. The debounce waits for quiet, then looks
      // once: the burst is one news, not many.
      for (let i = 0; i < 5; i++) writeFileSync(path.join(dist, "assets", `chunk-${i}.js`), `console.log(${i})`);
      await sleep(m.DEBOUNCE_MS + 800);
      expect(seen).toHaveLength(1);
      // And the quiet after it stays quiet: one burst, one announce.
      await sleep(m.DEBOUNCE_MS + 400);
      expect(seen).toHaveLength(1);
    } finally {
      stop();
      m.stopUpdateWatch();
    }
  }, 20_000);
});

// Long enough for a watch event to arrive and the debounce to pass.
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the update-check route", () => {
  it("answers the bundle and version on disk, and only with GET", async () => {
    // The modules reset first, so the route and the freshness module share
    // one copy of the state (a reset after the import would split them).
    await freshModule();
    const { updateRoutes } = await import("../api/updateRoutes.ts");
    const m = await import("../sessions/buildFreshness.ts");
    const dist = path.join(root, "d");
    mkdirSync(dist, { recursive: true });
    writeFileSync(path.join(dist, "index.html"), '<html><head><script type="module" crossorigin src="/assets/index-abc123_.js"></script></head></html>');
    writeFileSync(path.join(dist, "version.json"), '{"version":"20261213-a1b2c3d4"}\n');
    m.setDistFolder(dist);
    m.setServesBuiltPage(true);

    const answer = await callRoute(updateRoutes, "GET", ["update-check"]);
    expect(answer.status).toBe(200);
    // No server version started in this process: unknown (null), never a
    // fallback to the folder's.
    expect(JSON.parse(answer.body)).toEqual({ bundle: "index-abc123_.js", version: "20261213-a1b2c3d4", serverVersion: null });
    expect((await callRoute(updateRoutes, "POST", ["update-check"])).status).toBe(405);
  });

  it("says no bundle when the server named no folder", async () => {
    await freshModule();
    const { updateRoutes } = await import("../api/updateRoutes.ts");
    const answer = await callRoute(updateRoutes, "GET", ["update-check"]);
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({ bundle: null, version: null, serverVersion: null });
  });

  it("names the running server's version beside the build's, once started", async () => {
    await freshModule();
    const { updateRoutes } = await import("../api/updateRoutes.ts");
    const { startServerVersion } = await import("../platform/serverVersion.ts");
    const m = await import("../sessions/buildFreshness.ts");
    const dist = path.join(root, "sv");
    mkdirSync(dist, { recursive: true });
    writeFileSync(path.join(dist, "index.html"), '<html><head><script type="module" crossorigin src="/assets/index-abc123_.js"></script></head></html>');
    writeFileSync(path.join(dist, "version.json"), '{"version":"20261213-a1b2c3d4"}\n');
    m.setDistFolder(dist);
    m.setServesBuiltPage(true);
    // What a serving process does at start (plugin.ts whenServing): the
    // running server's own label, computed once, answered beside the folder's.
    startServerVersion(async () => "20261213-bbbbbbbb");

    const answer = await callRoute(updateRoutes, "GET", ["update-check"]);
    expect(JSON.parse(answer.body)).toEqual({ bundle: "index-abc123_.js", version: "20261213-a1b2c3d4", serverVersion: "20261213-bbbbbbbb" });
  });
});

describe("the running server's version", () => {
  it("starts once and keeps the first computation", async () => {
    await freshModule();
    const { startServerVersion, serverVersion, resetServerVersion } = await import("../platform/serverVersion.ts");
    let calls = 0;
    const first = await startServerVersion(async () => (calls++, "20261213-a1b2c3d4"));
    // A second start (another server passing through the same process) keeps
    // the first promise: the label names this process's start, not the latest.
    const second = await startServerVersion(async () => (calls++, "20261213-bbbbbbbb"));
    expect(first).toBe("20261213-a1b2c3d4");
    expect(second).toBe(first);
    expect(calls).toBe(1);
    // Before anything starts one: unknown, and a failed read stays unknown.
    resetServerVersion();
    expect(await serverVersion()).toBeNull();
    expect(await startServerVersion(async () => {
      throw new Error("no git");
    })).toBeNull();
    resetServerVersion();
  });

  it("computes through the build stamp when nothing stands in", async () => {
    await freshModule();
    const { fakeGit } = await import("./support/fakeGit.ts");
    const { HEAD_HASH_ARGS } = await import("../../shared/lib/buildVersion.ts");
    // The default computation asks git exactly HEAD_HASH_ARGS (buildStamp);
    // the fake answers, so no program starts (project rule).
    const fake = fakeGit([{ args: [...HEAD_HASH_ARGS], stdout: "a1b2c3d4\n" }]);
    try {
      const { startServerVersion } = await import("../platform/serverVersion.ts");
      const version = await startServerVersion();
      expect(version).toMatch(/^\d{8}-a1b2c3d4$/);
      expect(fake.calls.map((c) => c.args)).toEqual([[...HEAD_HASH_ARGS]]);
    } finally {
      fake.restore();
    }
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