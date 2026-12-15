import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackgroundJob } from "../../shared/types/index.ts";

// The file lives under the home folder: point it at a temp one, never the real one.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { entryOf, jobRegistryFile, pruneJobRegistry, readJobRegistry, recordJobs, withJobs, withoutOldSuccesses, REGISTRY_VERSION } = await import("../work/jobRegistry.ts");
const { locksDir, resetLockSettings, setLockSettings } = await import("../platform/fileLock.ts");

// A made-up pid the fake liveness check says is running, for a lock another server holds.
const OTHER_SERVER_PID = 900_001;

const job = (id: string, over: Partial<BackgroundJob> = {}): BackgroundJob => ({
  id,
  command: "npm test",
  cwd: "/repo",
  status: "running",
  exitCode: null,
  signal: null,
  startedAt: 1,
  endedAt: null,
  owner: { serverId: "server-a", pid: 100 },
  process: { pid: 200, pgid: 200, osStartTime: "Mon Jan 6 10:00:00 2025" },
  startedBy: { serverId: "server-a", pid: 100, port: 5175, hostname: "mac", version: "1.0.0", commit: "abc1234", checkout: "/wicho" },
  origin: { sessionId: "chat-a" },
  ...over,
});

const saved = async () => JSON.parse(await readFile(jobRegistryFile(), "utf8"));

// Each test starts with no file (and nothing moved aside).
beforeEach(async () => {
  const dir = path.dirname(jobRegistryFile());
  await mkdir(dir, { recursive: true });
  for (const f of await readdir(dir)) if (f.startsWith("jobs.json")) await rm(path.join(dir, f));
  setLockSettings({ waitMs: 20, retryMs: 2, isAlive: (pid) => pid === OTHER_SERVER_PID });
});
afterEach(() => resetLockSettings());

describe("entries", () => {
  it("carry the job without its chat-only parts, with its session", () => {
    const entry = entryOf("chat-a", job("job-1", { tail: "ok", anchor: "at:2" }), 7);
    expect(entry).toMatchObject({ id: "job-1", sessionId: "chat-a", status: "running", owner: { serverId: "server-a", pid: 100 }, updatedAt: 7 });
    expect(entry).not.toHaveProperty("tail");
    expect(entry).not.toHaveProperty("anchor");
  });

  it("leave out a job recorded before the start details", () => {
    const { process: _p, startedBy: _s, origin: _o, ...old } = job("job-old");
    expect(entryOf("chat-a", old, 7)).toBeNull();
    expect(withJobs([], "chat-a", [old], 7)).toEqual([]);
  });

  it("change only when a job did, keeping fields this server doesn't know", () => {
    const first = withJobs([], "chat-a", [job("job-1")], 1);
    expect(withJobs(first, "chat-a", [job("job-1")], 2)).toBe(first);
    const known = [{ ...first[0], later: "kept" }];
    const ended = withJobs(known, "chat-a", [job("job-1", { status: "done", exitCode: 0, endedAt: 3 })], 3);
    expect(ended).toEqual([{ ...first[0], later: "kept", status: "done", exitCode: 0, endedAt: 3, updatedAt: 3 }]);
  });

  it("are keyed by session and job id", () => {
    const list = withJobs(withJobs([], "chat-a", [job("job-1")], 1), "chat-b", [job("job-1", { origin: { sessionId: "chat-b" } })], 2);
    expect(list.map((e) => [e.sessionId, e.id])).toEqual([
      ["chat-a", "job-1"],
      ["chat-b", "job-1"],
    ]);
  });
});

describe("the file", () => {
  it("is written on each change and reads back the same", async () => {
    await recordJobs("chat-a", [job("job-1")]);
    await recordJobs("chat-b", [job("job-2", { origin: { sessionId: "chat-b" } })]);
    await recordJobs("chat-a", [job("job-1", { status: "stopped", signal: "SIGTERM", endedAt: 5 })]);
    const file = await saved();
    expect(file.version).toBe(REGISTRY_VERSION);
    expect(file.jobs.map((e: any) => [e.sessionId, e.id, e.status])).toEqual([
      ["chat-a", "job-1", "stopped"],
      ["chat-b", "job-2", "running"],
    ]);
    expect(await readJobRegistry()).toEqual(file.jobs);
    expect((await readJobRegistry())[0].startedBy).toEqual(job("x").startedBy);
  });

  it("keeps updates from this server that run at once", async () => {
    await Promise.all(["a", "b", "c", "d"].map((s) => recordJobs(`chat-${s}`, [job(`job-${s}`, { origin: { sessionId: `chat-${s}` } })])));
    expect((await readJobRegistry()).map((e) => e.sessionId).sort()).toEqual(["chat-a", "chat-b", "chat-c", "chat-d"]);
  });

  it("keeps unknown fields another server wrote", async () => {
    await writeFile(jobRegistryFile(), JSON.stringify({ version: 2, newer: { x: 1 }, jobs: [{ ...entryOf("chat-z", job("job-z"), 1), extra: true }] }));
    await recordJobs("chat-a", [job("job-1")]);
    const file = await saved();
    expect(file.newer).toEqual({ x: 1 });
    expect(file.jobs.map((e: any) => [e.id, e.extra])).toEqual([
      ["job-z", true],
      ["job-1", undefined],
    ]);
  });

  it("waits for another server's lock and writes nothing while it holds it", async () => {
    await mkdir(locksDir(), { recursive: true });
    const lock = path.join(locksDir(), "job-registry.lock");
    await writeFile(lock, JSON.stringify({ pid: OTHER_SERVER_PID, token: "t", at: Date.now() }));
    await recordJobs("chat-a", [job("job-1")]);
    expect(await readJobRegistry()).toEqual([]);
    await rm(lock);
    await recordJobs("chat-a", [job("job-1")]);
    expect((await readJobRegistry()).map((e) => e.id)).toEqual(["job-1"]);
  });

  it("moves an unreadable file aside instead of writing over it", async () => {
    await writeFile(jobRegistryFile(), "{ not json");
    expect(await readJobRegistry()).toEqual([]);
    await recordJobs("chat-a", [job("job-1")]);
    const dir = await readdir(path.dirname(jobRegistryFile()));
    const aside = dir.filter((f) => f.startsWith("jobs.json.unreadable-"));
    expect(aside).toHaveLength(1);
    expect(await readFile(path.join(path.dirname(jobRegistryFile()), aside[0]), "utf8")).toBe("{ not json");
    expect((await readJobRegistry()).map((e) => e.id)).toEqual(["job-1"]);
  });
});

describe("old successes", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = 10 * DAY;
  const ago = (ms: number) => now - ms;
  const entries = () =>
    [
      job("old-ok", { status: "done", exitCode: 0, endedAt: ago(DAY + 1) }),
      job("new-ok", { status: "done", exitCode: 0, endedAt: ago(DAY - 60_000) }),
      job("old-failed", { status: "done", exitCode: 1, endedAt: ago(5 * DAY) }),
      job("old-signal", { status: "done", exitCode: null, signal: "SIGTERM", endedAt: ago(5 * DAY) }),
      job("old-stopped", { status: "stopped", signal: "SIGTERM", endedAt: ago(5 * DAY) }),
      job("old-lost", { status: "lost", endedAt: ago(5 * DAY) }),
      job("old-running", { startedAt: ago(5 * DAY) }),
      job("ok-no-end", { status: "done", exitCode: 0, endedAt: null }),
    ].map((j) => entryOf("chat-a", j, 1)!);

  it("drop only the jobs that ended with exit code 0 longer ago than the setting", () => {
    expect(withoutOldSuccesses(entries(), DAY, now).map((e) => e.id)).toEqual(["new-ok", "old-failed", "old-signal", "old-stopped", "old-lost", "old-running", "ok-no-end"]);
  });

  it("leave the list as it is when none is old", () => {
    const list = entries().slice(1);
    expect(withoutOldSuccesses(list, DAY, now)).toBe(list);
  });

  it("leave the file as a server starts, under the lock, keeping unknown fields", async () => {
    const real = entries().map((e) => ({ ...e, endedAt: e.endedAt === null ? null : Date.now() - (now - e.endedAt) }));
    await writeFile(jobRegistryFile(), JSON.stringify({ version: 1, newer: true, jobs: real }));
    expect(await pruneJobRegistry(DAY)).toBe(1);
    const file = await saved();
    expect(file.newer).toBe(true);
    expect(file.jobs.map((e: any) => e.id)).not.toContain("old-ok");
    expect(file.jobs).toHaveLength(7);
    expect(await pruneJobRegistry(DAY)).toBe(0);
  });

  it("leave the file on a write given the setting, also when the chat hands them over again", async () => {
    const old = job("old-ok", { status: "done", exitCode: 0, endedAt: Date.now() - DAY - 1 });
    await recordJobs("chat-a", [old]);
    expect((await readJobRegistry()).map((e) => e.id)).toEqual(["old-ok"]);
    await recordJobs("chat-a", [old, job("job-2")], DAY);
    expect((await readJobRegistry()).map((e) => e.id)).toEqual(["job-2"]);
    const before = await readFile(jobRegistryFile(), "utf8");
    await recordJobs("chat-a", [old, job("job-2")], DAY);
    expect(await readFile(jobRegistryFile(), "utf8")).toBe(before);
  });

  it("aren't dropped while the lock is held by another server", async () => {
    await recordJobs("chat-a", [job("old-ok", { status: "done", exitCode: 0, endedAt: 1 })]);
    await mkdir(locksDir(), { recursive: true });
    const lock = path.join(locksDir(), "job-registry.lock");
    await writeFile(lock, JSON.stringify({ pid: OTHER_SERVER_PID, token: "t", at: Date.now() }));
    expect(await pruneJobRegistry(DAY)).toBe(0);
    expect((await readJobRegistry()).map((e) => e.id)).toEqual(["old-ok"]);
    await rm(lock);
  });
});
