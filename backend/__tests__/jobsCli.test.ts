import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobRegistryEntry } from "../../shared/types/index.ts";

// jobs.json lives under the home folder: point it at a temp one, never the real one.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { jobRegistryFile } = await import("../work/jobRegistry.ts");
const { main, clip, serverLabel, localTime, setGroupSignals, resetGroupSignals, setStopSettings, DEFAULT_STOP_SETTINGS } = await import("../work/jobsCli.ts");
const { setJobSettings, DEFAULT_JOB_SETTINGS } = await import("../work/jobs.ts");
const { setProcessInfoReader, resetProcessInfoReader } = await import("../io/processInfo.ts");

const START = "Mon Jan 6 10:00:00 2025";

const entry = (id: string, over: Partial<JobRegistryEntry> = {}): JobRegistryEntry => ({
  id,
  sessionId: "chat-a",
  command: "npm test",
  cwd: "/repo",
  status: "running",
  exitCode: null,
  signal: null,
  startedAt: 1_000,
  endedAt: null,
  owner: { serverId: "server-a", pid: 100 },
  process: { pid: 200, pgid: 200, osStartTime: START },
  startedBy: { serverId: "server-a", pid: 100, port: 5175, hostname: "mac", version: "1.0.0", commit: "abc1234", checkout: "/wicho" },
  origin: { sessionId: "chat-a" },
  updatedAt: 1_000,
  ...over,
});

const saveJobs = async (jobs: JobRegistryEntry[]) => {
  await mkdir(path.dirname(jobRegistryFile()), { recursive: true });
  await writeFile(jobRegistryFile(), JSON.stringify({ version: 1, jobs }));
};

// The OS as the test says: pid -> start time; a pid not listed has no process.
const processes = (byPid: Record<number, string>) => setProcessInfoReader(async (pid) => byPid[pid] ?? null);

// Process groups as the test says, each led by the process with the same id:
// which signal ends it ("never" for one nothing ends). A group that ends takes
// its leader out of `byPid` too. Records every signal sent.
const fakeGroups = (byPid: Record<number, string>, ends: Record<number, "SIGTERM" | "SIGKILL" | "never">) => {
  const sent: [number, NodeJS.Signals][] = [];
  const alive = new Set(Object.keys(ends).map(Number));
  setGroupSignals({
    send(pgid, signal) {
      if (!alive.has(pgid)) return false;
      sent.push([pgid, signal]);
      if (ends[pgid] === signal || (signal === "SIGKILL" && ends[pgid] === "SIGTERM")) {
        alive.delete(pgid);
        delete byPid[pgid];
      }
      return true;
    },
    alive: (pgid) => alive.has(pgid),
  });
  return sent;
};

// A job led by process `pid` in its own group, recorded with START.
const at = (pid: number) => ({ process: { pid, pgid: pid, osStartTime: START } });

const run = async (...args: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, (s) => out.push(s), (s) => err.push(s));
  return { code, out: out.join("\n"), err: err.join("\n") };
};

// The row of the table that starts with the job id, split on its column gaps.
const rowOf = (text: string, id: string) => text.split("\n").find((l) => l.startsWith(id))?.split(/ {2,}/);

beforeEach(async () => {
  await rm(jobRegistryFile(), { force: true });
});
afterEach(() => {
  resetProcessInfoReader();
  resetGroupSignals();
  setJobSettings(DEFAULT_JOB_SETTINGS);
  setStopSettings(DEFAULT_STOP_SETTINGS);
});

describe("jobs list", () => {
  it("shows the jobs not recorded as ended, newest first, with what the OS says of each", async () => {
    await saveJobs([
      entry("job-old", { startedAt: 1_000, process: { pid: 201, pgid: 201, osStartTime: START } }),
      entry("job-new", { startedAt: 3_000, sessionId: "chat-b", process: { pid: 202, pgid: 202, osStartTime: START } }),
      entry("job-mid", { startedAt: 2_000, process: { pid: 203, pgid: 203, osStartTime: START } }),
      entry("job-done", { status: "done", exitCode: 0, endedAt: 4_000, startedAt: 4_000 }),
    ]);
    processes({ 202: START, 203: "Tue Jan 7 11:00:00 2025" });
    const { code, out } = await run("list");
    expect(code).toBe(0);
    const lines = out.split("\n");
    expect(lines[0].split(/ {2,}/)).toEqual(["JOB", "STATUS", "PROCESS", "STARTED", "CHAT", "STARTED BY", "COMMAND"]);
    expect(lines.slice(1).map((l) => l.split(" ")[0])).toEqual(["job-new", "job-mid", "job-old"]);
    expect(rowOf(out, "job-new")).toEqual(["job-new", "running", "live (pid 202)", localTime(3_000), "chat-b", "mac:5175 v1.0.0 abc1234", "npm test"]);
    expect(rowOf(out, "job-mid")?.[2]).toBe("pid reused (pid 203)");
    expect(rowOf(out, "job-old")?.[2]).toBe("gone (pid 201)");
  });

  it("with --all, shows ended jobs too, still asking the OS about each", async () => {
    await saveJobs([entry("job-run"), entry("job-stopped", { status: "stopped", endedAt: 2_000, startedAt: 2_000 })]);
    processes({ 200: START });
    const { code, out } = await run("list", "--all");
    expect(code).toBe(0);
    expect(rowOf(out, "job-stopped")?.slice(1, 3)).toEqual(["stopped", "live (pid 200)"]);
    expect(rowOf(out, "job-run")?.slice(1, 3)).toEqual(["running", "live (pid 200)"]);
  });

  it("says when a live pid can't be matched because no start time was recorded", async () => {
    await saveJobs([entry("job-1", { process: { pid: 200, pgid: 200, osStartTime: null } })]);
    processes({ 200: START });
    expect(rowOf((await run("list")).out, "job-1")?.[2]).toBe("unknown (pid 200)");
  });

  it("shows lost jobs too, since how they ended is unknown, but not other ended ones", async () => {
    await saveJobs([
      entry("job-lost", { status: "lost", endedAt: 2_000, startedAt: 2_000 }),
      entry("job-ok", { status: "done", exitCode: 0, endedAt: 3_000, startedAt: 3_000 }),
      entry("job-failed", { status: "done", exitCode: 1, endedAt: 3_000, startedAt: 3_000 }),
      entry("job-stopped", { status: "stopped", endedAt: 3_000, startedAt: 3_000 }),
      entry("job-run", { startedAt: 1_000 }),
    ]);
    processes({});
    const { code, out } = await run("list");
    expect(code).toBe(0);
    expect(out.split("\n").slice(1).map((l) => l.split(" ")[0])).toEqual(["job-lost", "job-run"]);
    expect(rowOf(out, "job-lost")?.slice(1, 3)).toEqual(["lost", "gone (pid 200)"]);
  });

  it("says so when nothing is running or lost, and points at --all", async () => {
    await saveJobs([entry("job-done", { status: "stopped", endedAt: 2_000 })]);
    const { code, out } = await run("list");
    expect(code).toBe(0);
    expect(out).toBe(`No jobs recorded as running or lost in ${jobRegistryFile()}. Add --all to see ended ones.`);
  });

  it("treats a missing file as no jobs", async () => {
    expect(await run("list", "--all")).toEqual({ code: 0, out: `No jobs recorded in ${jobRegistryFile()}.`, err: "" });
  });

  it("fails plainly on a file it can't read, and changes nothing", async () => {
    await mkdir(path.dirname(jobRegistryFile()), { recursive: true });
    await writeFile(jobRegistryFile(), "not json");
    const { code, err } = await run("list");
    expect(code).toBe(1);
    expect(err).toContain(`Can't read ${jobRegistryFile()}`);
    expect(await readFile(jobRegistryFile(), "utf8")).toBe("not json");
  });

  it("never writes jobs.json", async () => {
    await saveJobs([entry("job-1")]);
    const before = await readFile(jobRegistryFile(), "utf8");
    processes({});
    await run("list", "--all");
    expect(await readFile(jobRegistryFile(), "utf8")).toBe(before);
  });
});

describe("jobs stop", () => {
  beforeEach(() => {
    setJobSettings({ stopGraceMs: 30 });
    setStopSettings({ pollMs: 5, killWaitMs: 30 });
  });

  it("stops a live job with SIGTERM to its group", async () => {
    await saveJobs([entry("job-1", at(300))]);
    const byPid = { 300: START };
    processes(byPid);
    const sent = fakeGroups(byPid, { 300: "SIGTERM" });
    const { code, out } = await run("stop", "job-1");
    expect(code).toBe(0);
    expect(sent).toEqual([[300, "SIGTERM"]]);
    expect(out).toBe("job-1 (chat chat-a, pid 300): stopped\n1 job: 1 stopped");
  });

  it("sends SIGKILL to a group still there after the grace time", async () => {
    await saveJobs([entry("job-1", at(300))]);
    const byPid = { 300: START };
    processes(byPid);
    const sent = fakeGroups(byPid, { 300: "SIGKILL" });
    const { code, out } = await run("stop", "job-1");
    expect(code).toBe(0);
    expect(sent).toEqual([[300, "SIGTERM"], [300, "SIGKILL"]]);
    expect(out).toContain("job-1 (chat chat-a, pid 300): killed");
  });

  it("kills the rest of the group when the job's own process ended but others in it didn't", async () => {
    await saveJobs([entry("job-1", at(300))]);
    const byPid: Record<number, string> = { 300: START };
    processes(byPid);
    const sent = fakeGroups(byPid, { 300: "SIGKILL" });
    setProcessInfoReader(async (pid) => (sent.length ? null : (byPid[pid] ?? null)));
    expect((await run("stop", "job-1")).out).toContain(": killed");
    expect(sent).toEqual([[300, "SIGTERM"], [300, "SIGKILL"]]);
  });

  it("fails when the group outlives SIGKILL", async () => {
    await saveJobs([entry("job-1", at(300))]);
    const byPid = { 300: START };
    processes(byPid);
    fakeGroups(byPid, { 300: "never" });
    const { code, out } = await run("stop", "job-1");
    expect(code).toBe(1);
    expect(out).toBe("job-1 (chat chat-a, pid 300): still alive\n1 job: 1 still alive");
  });

  it("signals nothing for a job that is gone, whose pid was reused, or that has no start time", async () => {
    await saveJobs([
      entry("job-gone", at(301)),
      entry("job-reused", at(302)),
      entry("job-unknown", { process: { pid: 303, pgid: 303, osStartTime: null } }),
    ]);
    const byPid = { 302: "Tue Jan 7 11:00:00 2025", 303: START };
    processes(byPid);
    const sent = fakeGroups(byPid, { 302: "SIGTERM", 303: "SIGTERM" });
    expect(await run("stop", "job-gone")).toMatchObject({ code: 0, out: "job-gone (chat chat-a, pid 301): already gone\n1 job: 1 already gone" });
    expect(await run("stop", "job-reused")).toMatchObject({ code: 0, out: expect.stringContaining(": skipped: pid reused") });
    // It may be the job's: left alone, and counted as not stopped.
    expect(await run("stop", "job-unknown")).toMatchObject({ code: 1, out: expect.stringContaining(": skipped: no start time recorded") });
    expect(sent).toEqual([]);
  });

  it("reports a group it isn't allowed to signal", async () => {
    await saveJobs([entry("job-1", at(300))]);
    processes({ 300: START });
    setGroupSignals({
      send: () => {
        throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
      },
      alive: () => true,
    });
    const { code, out } = await run("stop", "job-1");
    expect(code).toBe(1);
    expect(out).toContain("job-1 (chat chat-a, pid 300): failed: kill EPERM");
  });

  it("refuses an id found in more than one chat, listing them, and takes <chat-id>:<job-id>", async () => {
    await saveJobs([entry("job-1", { ...at(300), command: "npm run a" }), entry("job-1", { ...at(301), sessionId: "chat-b", command: "npm run b" })]);
    const byPid = { 300: START, 301: START };
    processes(byPid);
    const sent = fakeGroups(byPid, { 300: "SIGTERM", 301: "SIGTERM" });
    const refused = await run("stop", "job-1");
    expect(refused.code).toBe(1);
    expect(refused.err).toBe(
      ["Job job-1 is in more than one chat; name one as <chat-id>:<job-id>:", "  chat-a:job-1  running  npm run a", "  chat-b:job-1  running  npm run b"].join("\n"),
    );
    expect(sent).toEqual([]);
    expect((await run("stop", "chat-b:job-1")).out).toContain("job-1 (chat chat-b, pid 301): stopped");
    expect(sent).toEqual([[301, "SIGTERM"]]);
  });

  it("fails on an unknown id", async () => {
    await saveJobs([entry("job-1")]);
    expect(await run("stop", "job-2")).toEqual({ code: 1, out: "", err: `No job job-2 in ${jobRegistryFile()}.` });
    expect(await run("stop", "chat-b:job-1")).toMatchObject({ code: 1, err: `No job chat-b:job-1 in ${jobRegistryFile()}.` });
  });

  it("with --all, stops every job not recorded as ended and any ended one still alive, newest first", async () => {
    await saveJobs([
      entry("job-run", { ...at(300), startedAt: 1_000 }),
      entry("job-gone", { ...at(301), startedAt: 2_000 }),
      entry("job-done-alive", { ...at(302), status: "done", endedAt: 5_000, startedAt: 3_000 }),
      entry("job-done", { ...at(303), status: "done", endedAt: 5_000, startedAt: 4_000 }),
    ]);
    const byPid = { 300: START, 302: START };
    processes(byPid);
    const sent = fakeGroups(byPid, { 300: "SIGTERM", 302: "SIGKILL" });
    const { code, out } = await run("stop", "--all");
    expect(code).toBe(0);
    expect(out.split("\n")).toEqual([
      "job-done-alive (chat chat-a, pid 302): killed",
      "job-gone (chat chat-a, pid 301): already gone",
      "job-run (chat chat-a, pid 300): stopped",
      "3 jobs: 1 killed, 1 already gone, 1 stopped",
    ]);
    expect(sent).toContainEqual([300, "SIGTERM"]);
    expect(sent).toContainEqual([302, "SIGKILL"]);
  });

  it("says so when --all finds nothing to stop", async () => {
    await saveJobs([entry("job-done", { status: "done", endedAt: 2_000 })]);
    processes({});
    expect(await run("stop", "--all")).toEqual({ code: 0, out: `No jobs to stop in ${jobRegistryFile()}.`, err: "" });
  });

  it("with --dry-run, says what would be stopped and signals nothing", async () => {
    await saveJobs([entry("job-live", at(300)), entry("job-gone", at(301)), entry("job-unknown", { process: { pid: 302, pgid: 302, osStartTime: null } })]);
    const byPid = { 300: START, 302: START };
    processes(byPid);
    const sent = fakeGroups(byPid, { 300: "SIGTERM", 302: "SIGTERM" });
    const { code, out } = await run("stop", "--all", "--dry-run");
    expect(code).toBe(0);
    expect(out).toContain("job-live (chat chat-a, pid 300): would stop");
    expect(out).toContain("job-gone (chat chat-a, pid 301): already gone");
    expect(out).toContain("job-unknown (chat chat-a, pid 302): skipped: no start time recorded");
    expect(out.split("\n").at(-1)).toBe("3 jobs: 1 would stop, 1 already gone, 1 skipped: no start time recorded (dry run: nothing was signalled)");
    expect(sent).toEqual([]);
  });

  it("never writes jobs.json", async () => {
    await saveJobs([entry("job-1", at(300))]);
    const before = await readFile(jobRegistryFile(), "utf8");
    const byPid = { 300: START };
    processes(byPid);
    fakeGroups(byPid, { 300: "SIGTERM" });
    await run("stop", "job-1");
    expect(await readFile(jobRegistryFile(), "utf8")).toBe(before);
  });
});

describe("the command line", () => {
  it("prints usage and fails with no command, an unknown one, or an unknown option", async () => {
    for (const args of [[], ["show"], ["list", "--everything"], ["stop"], ["stop", "a", "b"], ["stop", "--all", "job-1"], ["stop", "job-1", "--force"]]) {
      const { code, out, err } = await run(...args);
      expect(code).toBe(2);
      expect(out).toBe("");
      expect(err).toContain("Usage: npm run jobs -- <command>");
    }
  });
});

describe("row parts", () => {
  it("cut a long command to one short line", () => {
    expect(clip("a\n  b")).toBe("a b");
    expect(clip("x".repeat(80), 10)).toBe(`${"x".repeat(9)}…`);
  });

  it("name the server by host and port, with what is known of its build", () => {
    const s = entry("j").startedBy;
    expect(serverLabel({ ...s, port: 0, version: null, commit: null })).toBe("mac:?");
    expect(serverLabel({ ...s, commit: null })).toBe("mac:5175 v1.0.0");
  });
});
