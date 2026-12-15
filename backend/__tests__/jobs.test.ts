import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackgroundJob } from "../../shared/types/index.ts";
import { fakeShell, type FakeShell, type ShellCommandHandler } from "./support/fakeShell.ts";
import { fileOf, files, putFile } from "./memorySessions.ts";

// The shell is faked (fakeShell) and session files are held in memory; the
// jobs' output files are real, in a temp home folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});
vi.mock("../sessions/sessionFile.ts", async (original) => (await import("./memorySessions.ts")).withMemory(await original<object>()));

process.env.SHELL = "/bin/test-shell";
const jobs = await import("../work/jobs.ts");
const { serverId } = await import("../sessions/runRecord.ts");
const hub = await import("../sessions/runHub.ts");
const { setProcessInfoReader, resetProcessInfoReader } = await import("../io/processInfo.ts");
const { CHECKOUT_DIR, startServerVersion, resetServerVersion } = await import("../platform/serverVersion.ts");
const { jobRegistryFile, readJobRegistry } = await import("../work/jobRegistry.ts");
const { recordJobs } = await import("../work/jobRegistry.ts");
const { jobsUpdate } = await import("../../shared/harness/index.ts");
const {
  listJobs,
  readJob,
  startJob,
  stopJob,
  settleLeft,
  handOverJobs,
  recoverJobs,
  setJobSettings,
  DEFAULT_JOB_SETTINGS,
  jobOutputFile,
  jobEndFile,
  onJobEnd,
  originOf,
  wholeChars,
} = jobs;

const ID = "chat-jobs";
let shell: FakeShell | null = null;
const withShell = (...commands: ShellCommandHandler[]) => {
  shell = fakeShell([{ loginEnv: { ok: true, env: { PATH: "/from/profile" } } }, ...commands]);
  return shell;
};
// Lets a fake job that ends on the next tick end, and its end be written.
const settle = () => new Promise((r) => setTimeout(r, 5));

// The OS start time the fake process reader gives each pid.
const osStartOf = (pid: number) => `Mon Jan 6 10:00:00 2025 #${pid}`;

beforeEach(() => {
  files.clear();
  putFile(ID, { id: ID, title: "t", messages: [], revision: 0 });
  setProcessInfoReader(async (pid) => osStartOf(pid));
});
afterEach(() => {
  shell?.restore();
  shell = null;
  setJobSettings(DEFAULT_JOB_SETTINGS);
  resetProcessInfoReader();
  hub.setOwnerPort(0);
  resetServerVersion();
});

const savedJobs = (): BackgroundJob[] => fileOf(ID).jobs ?? [];

describe("starting a job", () => {
  it("starts the command through the shell wrapper and records it as running", async () => {
    const fake = withShell({ command: "npm test", untilKilled: true, output: "starting\n" });
    const job = await startJob(ID, "npm test", "/repo");
    expect(job).toMatchObject({ command: "npm test", cwd: "/repo", status: "running", exitCode: null, signal: null, endedAt: null });
    expect(job.owner).toEqual({ serverId, pid: process.pid });
    expect(savedJobs()).toEqual([job]);
    const call = fake.calls.find((c) => c.kind === "start")!;
    expect(call).toMatchObject({ shell: "/bin/test-shell", command: "npm test", cwd: "/repo", why: "jobs.start" });
    expect(call.kind === "start" && call.outputFile).toBe(jobOutputFile(ID, job.id));
    expect(call.kind === "start" && call.endFile).toBe(jobEndFile(ID, job.id));
    expect(call.kind === "start" && call.env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(fs.readFileSync(jobOutputFile(ID, job.id), "utf8")).toBe("starting\n");
    await stopJob(ID, job.id);
  });

  it("records the job's process, the server that started it and where it came from", async () => {
    putFile(ID, {
      id: ID,
      title: "t",
      messages: [],
      revision: 0,
      parentId: "chat-parent",
      planId: "plan-1",
      plan: [
        { id: "s1", text: "One", status: "done" },
        { id: "s2", text: "Two", status: "running" },
      ],
    });
    hub.setOwnerPort(5175);
    await startServerVersion(async () => "20261213-a1b2c3d4");
    const fake = withShell({ command: "npm test", untilKilled: true });
    const job = await startJob(ID, "npm test", "/repo");
    const pid = fake.started[0].pid;
    expect(job.process).toEqual({ pid, pgid: pid, osStartTime: osStartOf(pid) });
    expect(job.startedBy).toEqual({
      serverId,
      pid: process.pid,
      port: 5175,
      hostname: (await import("node:os")).hostname(),
      version: JSON.parse(fs.readFileSync(path.join(CHECKOUT_DIR, "package.json"), "utf8")).version,
      commit: "a1b2c3d4",
      checkout: CHECKOUT_DIR,
    });
    expect(job.origin).toEqual({ sessionId: ID, parentId: "chat-parent", planId: "plan-1", stepId: "s2", stepNumber: 2 });
    expect(savedJobs()).toEqual([job]);
    await stopJob(ID, job.id);
  });

  it("records an unknown OS start time and commit as null", async () => {
    setProcessInfoReader(async () => null);
    withShell({ command: "npm test", untilKilled: true });
    const job = await startJob(ID, "npm test", "/repo");
    expect(job.process?.osStartTime).toBeNull();
    expect(job.startedBy).toMatchObject({ port: 0, commit: null });
    expect(job.origin).toEqual({ sessionId: ID });
    await stopJob(ID, job.id);
  });

  it("records how a job ended by itself, and tells the listeners", async () => {
    withShell({ command: "make", output: "ok\n" }, { command: "false", fail: { code: 2 } });
    const heard: BackgroundJob[] = [];
    const stop = onJobEnd((session, job) => session === ID && heard.push(job));
    const ok = await startJob(ID, "make", "/repo");
    const bad = await startJob(ID, "false", "/repo");
    // Listeners hear an end after jobs.json is written, which can take longer than settle under load.
    await vi.waitFor(() => expect(heard).toHaveLength(2));
    stop();
    expect(savedJobs().map((j) => [j.id, j.status, j.exitCode, j.signal])).toEqual([
      [ok.id, "done", 0, null],
      [bad.id, "done", 2, null],
    ]);
    expect(savedJobs().every((j) => typeof j.endedAt === "number")).toBe(true);
    expect(heard.map((j) => j.id).sort()).toEqual([ok.id, bad.id].sort());
  });

  it("tells pages each change to the jobs, with the revision written, and places an ended job's note", async () => {
    putFile(ID, { id: ID, title: "t", messages: [{ role: "user", content: "go" }, { role: "assistant", content: "started" }], revision: 0 });
    withShell({ command: "make", output: "ok\n" });
    const events: any[] = [];
    const unsubscribe = hub.subscribe((e) => e.type === "jobs" && events.push(e));
    const job = await startJob(ID, "make", "/repo");
    await vi.waitFor(() => expect(events).toHaveLength(2));
    unsubscribe();
    expect(events.map((e) => [e.id, e.data.revision, e.data.jobs.map((j: BackgroundJob) => j.status)])).toEqual([
      [ID, 1, ["running"]],
      [ID, 2, ["done"]],
    ]);
    expect(events[0].data.jobs[0].anchor).toBeUndefined();
    expect(savedJobs()[0]).toMatchObject({ id: job.id, anchor: "at:2" });
    expect(events[1].data.jobs).toEqual(savedJobs());
  });

  it("keeps the last lines of an ended job's output, from its last bytes, without a cut line", async () => {
    setJobSettings({ tailLines: 2, tailBytes: 12 });
    withShell({ command: "suite", output: "aaaaaaaaaa\nbb\ncc\ndd\n" }, { command: "quiet" });
    const loud = await startJob(ID, "suite", "/repo");
    const quiet = await startJob(ID, "quiet", "/repo");
    await vi.waitFor(() => expect(savedJobs().every((j) => j.status === "done")).toBe(true));
    const [a, b] = savedJobs();
    expect(a).toMatchObject({ id: loud.id, tail: "cc\ndd" });
    expect(b.id).toBe(quiet.id);
    expect(b.tail).toBeUndefined();
    setJobSettings({ tailLines: 5 });
    withShell({ command: "suite", output: "aaaaaaaaaa\nbb\ncc\ndd\n" });
    const again = await startJob(ID, "suite", "/repo");
    await vi.waitFor(() => expect(savedJobs().find((j) => j.id === again.id)!.tail).toBe("bb\ncc\ndd"));
  });

  it("refuses a start past the running-job limit, starting nothing", async () => {
    setJobSettings({ maxRunning: 2 });
    const fake = withShell({ command: /^sleep/, untilKilled: true });
    const a = await startJob(ID, "sleep 1", "/repo");
    const b = await startJob(ID, "sleep 2", "/repo");
    await expect(startJob(ID, "sleep 3", "/repo")).rejects.toThrow(/already has 2 jobs running, the most it may have \(2\)/);
    expect(fake.started).toHaveLength(2);
    await stopJob(ID, a.id);
    const c = await startJob(ID, "sleep 3", "/repo");
    expect(fake.started).toHaveLength(3);
    await stopJob(ID, b.id);
    await stopJob(ID, c.id);
  });

  it("counts starts still under way against the limit", async () => {
    setJobSettings({ maxRunning: 1 });
    withShell({ command: /^sleep/, untilKilled: true });
    const results = await Promise.allSettled([startJob(ID, "sleep 1", "/repo"), startJob(ID, "sleep 2", "/repo")]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    for (const r of results) if (r.status === "fulfilled") await stopJob(ID, r.value.id);
  });

  it("refuses a chat the server doesn't have", async () => {
    withShell({ command: "ls" });
    await expect(startJob("no-such-chat", "ls", "/repo")).rejects.toThrow(/isn't saved on the server/);
  });
});

describe("reading a job's output", () => {
  it("returns what was printed since the last read", async () => {
    const fake = withShell({ command: "replay", untilKilled: true, output: "one\n" });
    const job = await startJob(ID, "replay", "/repo");
    expect(await readJob(ID, job.id)).toMatchObject({ output: "one\n", more: 0, job: { status: "running" } });
    expect((await readJob(ID, job.id)).output).toBe("");
    fake.started[0].write("two\n");
    expect((await readJob(ID, job.id)).output).toBe("two\n");
    await stopJob(ID, job.id);
  });

  it("returns at most the read cap, leaving the rest for the next read", async () => {
    setJobSettings({ readBytes: 4 });
    withShell({ command: "big", output: "abcdefghij" });
    const job = await startJob(ID, "big", "/repo");
    await settle();
    expect(await readJob(ID, job.id)).toMatchObject({ output: "abcd", more: 6, job: { status: "done", exitCode: 0 } });
    expect(await readJob(ID, job.id)).toMatchObject({ output: "efgh", more: 2 });
    expect(await readJob(ID, job.id)).toMatchObject({ output: "ij", more: 0 });
  });

  it("never splits a character at the cap", async () => {
    setJobSettings({ readBytes: 4 });
    withShell({ command: "accents", output: "abcé!" });
    const job = await startJob(ID, "accents", "/repo");
    expect(await readJob(ID, job.id)).toMatchObject({ output: "abc", more: 3 });
    expect(await readJob(ID, job.id)).toMatchObject({ output: "é!", more: 0 });
  });

  it("names the chat's jobs when asked for one it doesn't have", async () => {
    withShell({ command: "ls" });
    await expect(readJob(ID, "job-x")).rejects.toThrow("This chat has no jobs");
    const job = await startJob(ID, "ls", "/repo");
    await expect(readJob(ID, "job-x")).rejects.toThrow(`its jobs are ${job.id}`);
  });
});

describe("stopping a job", () => {
  it("ends its process group with SIGTERM and records it as stopped", async () => {
    const fake = withShell({ command: "serve", untilKilled: true });
    const job = await startJob(ID, "serve", "/repo");
    const stopped = await stopJob(ID, job.id);
    expect(fake.started[0].signals).toEqual(["SIGTERM"]);
    expect(stopped).toMatchObject({ id: job.id, status: "stopped", signal: "SIGTERM", exitCode: null });
    expect(savedJobs()[0]).toEqual(stopped);
  });

  it("sends SIGKILL when SIGTERM doesn't end it in time", async () => {
    setJobSettings({ stopGraceMs: 10 });
    const fake = withShell({ command: "stubborn", untilKilled: true, ignores: ["SIGTERM"] });
    const job = await startJob(ID, "stubborn", "/repo");
    const stopped = await stopJob(ID, job.id);
    expect(fake.started[0].signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(stopped).toMatchObject({ status: "stopped", signal: "SIGKILL" });
  });

  it("answers a job that already ended as it is", async () => {
    const fake = withShell({ command: "make" });
    const job = await startJob(ID, "make", "/repo");
    await settle();
    expect(await stopJob(ID, job.id)).toMatchObject({ status: "done", exitCode: 0 });
    expect(fake.started[0].signals).toEqual([]);
  });
});

describe("jobs left behind", () => {
  const running = (id: string, owner: BackgroundJob["owner"]): BackgroundJob => ({
    id,
    command: "npm test",
    cwd: "/repo",
    status: "running",
    exitCode: null,
    signal: null,
    startedAt: 1,
    endedAt: null,
    owner,
  });
  // A process id no process has (beyond the usual pid limits).
  const DEAD_PID = 2 ** 30;

  it("marks a running job lost when the server that started it is gone", async () => {
    putFile(ID, {
      id: ID,
      title: "t",
      messages: [],
      jobs: [running("job-old", { serverId: "earlier-server", pid: DEAD_PID }), running("job-mine", { serverId, pid: process.pid })],
    });
    const listed = await listJobs(ID);
    expect(listed.map((j) => [j.id, j.status])).toEqual([
      ["job-old", "lost"],
      ["job-mine", "lost"],
    ]);
    expect(listed.every((j) => typeof j.endedAt === "number")).toBe(true);
    expect(listed.every((j) => j.anchor === "at:0")).toBe(true);
    expect(savedJobs()).toEqual(listed);
  });

  it("keeps a lost job's last lines, when it printed any", async () => {
    fs.mkdirSync(path.dirname(jobOutputFile(ID, "job-old")), { recursive: true });
    fs.writeFileSync(jobOutputFile(ID, "job-old"), "step 1\nstep 2\n");
    putFile(ID, {
      id: ID,
      title: "t",
      messages: [],
      jobs: [running("job-old", { serverId: "earlier-server", pid: DEAD_PID }), running("job-blank", { serverId: "earlier-server", pid: DEAD_PID })],
    });
    const [old, blank] = await listJobs(ID);
    expect(old).toMatchObject({ status: "lost", tail: "step 1\nstep 2" });
    expect(blank.status).toBe("lost");
    expect(blank.tail).toBeUndefined();
  });

  it("leaves a job alone while another live server runs it, and won't stop it from here", async () => {
    putFile(ID, { id: ID, title: "t", messages: [], jobs: [running("job-there", { serverId: "other-server", pid: process.pid })] });
    expect((await listJobs(ID))[0].status).toBe("running");
    await expect(stopJob(ID, "job-there")).rejects.toThrow(/runs on another wicho server/);
  });

  it("lists a job recorded before the start details as it is", async () => {
    putFile(ID, { id: ID, title: "t", messages: [], jobs: [{ ...running("job-old", { serverId: "s", pid: DEAD_PID }), status: "done", exitCode: 0, endedAt: 2 }] });
    const [old] = await listJobs(ID);
    expect(old).toMatchObject({ id: "job-old", status: "done" });
    expect(old.process).toBeUndefined();
    expect(old.startedBy).toBeUndefined();
  });

  it("settleLeft settles only jobs still running under the owner they were judged by", () => {
    const me = { serverId: "me", pid: 7 };
    const list = [running("a", { serverId: "s", pid: 1 }), running("b", { serverId: "s", pid: 1 }), running("c", { serverId: "s", pid: 1 })];
    const left = new Map<string, import("../work/jobs.ts").LeftJob>([
      ["a", { from: "s", kind: "take" }],
      ["b", { from: "s", kind: "ended", end: { code: 0, killedBy: null }, tail: "ok" }],
      ["c", { from: "s", kind: "ended", end: null, tail: "" }],
    ]);
    expect(settleLeft(list, new Map(), me, 5, "at:0")).toBe(list);
    expect(settleLeft(list, new Map([["a", { from: "other", kind: "take" }]]), me, 5, "at:0")).toBe(list);
    expect(settleLeft(list, left, me, 5, "at:3")).toEqual([
      { ...list[0], owner: me, takenOver: { from: "s", at: 5 } },
      { ...list[1], status: "done", exitCode: 0, signal: null, endedAt: 5, anchor: "at:3", tail: "ok" },
      { ...list[2], status: "lost", endedAt: 5, anchor: "at:3" },
    ]);
  });
});

describe("handing jobs over on restart", () => {
  const OLD = "server-before-restart";
  // A process id no process has (beyond the usual pid limits).
  const DEAD_PID = 2 ** 30;
  // A job the server before the restart started, as it left it.
  const leftJob = (id: string, pid: number, extra: Partial<BackgroundJob> = {}): BackgroundJob => ({
    id,
    command: "npm run soak",
    cwd: "/repo",
    status: "running",
    exitCode: null,
    signal: null,
    startedAt: 1,
    endedAt: null,
    owner: { serverId: OLD, pid: DEAD_PID },
    handedOver: { serverId: OLD, at: 2 },
    process: { pid, pgid: pid, osStartTime: osStartOf(pid) },
    startedBy: { serverId: OLD, pid: DEAD_PID, port: 5173, hostname: "h", version: "1.0.0", commit: null, checkout: "/c" },
    origin: { sessionId: ID },
    ...extra,
  });
  const putLeft = async (...list: BackgroundJob[]) => {
    putFile(ID, { id: ID, title: "t", messages: [{ role: "user", content: "go" }], jobs: list });
    await recordJobs(ID, list);
  };
  const listed = async (id: string) => (await readJobRegistry()).find((e) => e.sessionId === ID && e.id === id);
  beforeEach(() => fs.rmSync(jobRegistryFile(), { force: true }));

  it("marks the jobs it watches as handed over as it shuts down, and leaves them running", async () => {
    const fake = withShell({ command: "serve", untilKilled: true }, { command: "make" });
    const served = await startJob(ID, "serve", "/repo");
    const made = await startJob(ID, "make", "/repo");
    await vi.waitFor(() => expect(savedJobs().find((j) => j.id === made.id)?.status).toBe("done"));
    const before = Date.now();
    expect(await handOverJobs()).toBe(1);
    const [handed, ended] = savedJobs();
    expect(handed).toMatchObject({ id: served.id, status: "running", owner: { serverId }, handedOver: { serverId } });
    expect(handed.handedOver!.at).toBeGreaterThanOrEqual(before);
    expect(ended.handedOver).toBeUndefined();
    expect(fake.started[0].signals).toEqual([]);
    expect(await listed(served.id)).toMatchObject({ status: "running", handedOver: handed.handedOver });
    await stopJob(ID, served.id);
  });

  it("takes over a handed-over job whose process is still the one it started", async () => {
    const fake = withShell();
    await putLeft(leftJob("job-soak", 4242));
    expect(await recoverJobs()).toEqual([ID]);
    const before = savedJobs()[0];
    expect(before).toMatchObject({ status: "running", owner: { serverId, pid: process.pid }, takenOver: { from: OLD }, handedOver: { serverId: OLD } });
    expect(before.startedBy?.serverId).toBe(OLD);
    expect(await listed("job-soak")).toMatchObject({ status: "running", owner: { serverId }, takenOver: { from: OLD } });
    expect(fake.adopted.map((a) => [a.call.pid, a.call.endFile, a.call.pollMs])).toEqual([[4242, jobEndFile(ID, "job-soak"), DEFAULT_JOB_SETTINGS.watchMs]]);
    // Looked at again: already this server's, not taken over twice.
    await listJobs(ID);
    expect(fake.adopted).toHaveLength(1);
    // It ends: the new server writes how, with the note's place and the last lines.
    fs.mkdirSync(path.dirname(jobOutputFile(ID, "job-soak")), { recursive: true });
    fs.writeFileSync(jobOutputFile(ID, "job-soak"), "soaked\n");
    fake.adopted[0].end({ code: 3, killedBy: null });
    await vi.waitFor(() => expect(savedJobs()[0].status).toBe("done"));
    expect(savedJobs()[0]).toMatchObject({ exitCode: 3, signal: null, anchor: "at:1", tail: "soaked" });
    expect(await listed("job-soak")).toMatchObject({ status: "done", exitCode: 3 });
  });

  it("stops a job it took over by signalling its process group", async () => {
    const fake = withShell();
    await putLeft(leftJob("job-soak", 4242));
    await recoverJobs();
    const stopped = await stopJob(ID, "job-soak");
    expect(fake.adopted[0].signals).toEqual(["SIGTERM"]);
    expect(stopped).toMatchObject({ status: "stopped", signal: "SIGTERM" });
  });

  it("marks a job it took over lost when it leaves no word of how it ended", async () => {
    const fake = withShell();
    await putLeft(leftJob("job-soak", 4242));
    await recoverJobs();
    fake.adopted[0].end(null);
    await vi.waitFor(() => expect(savedJobs()[0].status).toBe("lost"));
  });

  it("settles a job whose process is gone with its end file, or as lost without one", async () => {
    const fake = withShell();
    // 4243's pid is alive under another start time: a newer process reused it.
    setProcessInfoReader(async (pid) => (pid === 4243 ? "Tue Jan 7 09:00:00 2025" : null));
    fs.mkdirSync(path.dirname(jobEndFile(ID, "job-ok")), { recursive: true });
    fs.writeFileSync(jobEndFile(ID, "job-ok"), "exit 0\n");
    fs.writeFileSync(jobEndFile(ID, "job-term"), "signal SIGTERM\n");
    await putLeft(leftJob("job-ok", 4241), leftJob("job-term", 4242), leftJob("job-reused", 4243));
    await recoverJobs();
    expect(savedJobs().map((j) => [j.id, j.status, j.exitCode, j.signal, j.anchor])).toEqual([
      ["job-ok", "done", 0, null, "at:1"],
      ["job-term", "done", null, "SIGTERM", "at:1"],
      ["job-reused", "lost", null, null, "at:1"],
    ]);
    expect(fake.adopted).toEqual([]);
    expect((await readJobRegistry()).map((e) => e.status)).toEqual(["done", "done", "lost"]);
  });

  it("takes over a job whose owner crashed without handing it over", async () => {
    const fake = withShell();
    const { handedOver: _handedOver, ...crashed } = leftJob("job-soak", 4242);
    await putLeft(crashed);
    await recoverJobs();
    expect(savedJobs()[0]).toMatchObject({ status: "running", owner: { serverId }, takenOver: { from: OLD } });
    expect(fake.adopted).toHaveLength(1);
    fake.adopted[0].end({ code: 0, killedBy: null });
    await vi.waitFor(() => expect(savedJobs()[0].status).toBe("done"));
  });

  it("takes over a handed-over job even while the server that handed it over is still up", async () => {
    withShell();
    await putLeft(leftJob("job-soak", 4242, { owner: { serverId: OLD, pid: process.pid } }));
    await recoverJobs();
    expect(savedJobs()[0].owner.serverId).toBe(serverId);
    await stopJob(ID, "job-soak");
  });

  it("finishes a job it took over like one it started: listeners, last lines and the chat update", async () => {
    const fake = withShell();
    await putLeft(leftJob("job-soak", 4242));
    await recoverJobs();
    const heard: BackgroundJob[] = [];
    const stop = onJobEnd((session, job) => session === ID && heard.push(job));
    fs.mkdirSync(path.dirname(jobOutputFile(ID, "job-soak")), { recursive: true });
    fs.writeFileSync(jobOutputFile(ID, "job-soak"), "1 failed\n");
    fake.adopted[0].end({ code: 1, killedBy: null });
    await vi.waitFor(() => expect(heard).toHaveLength(1));
    stop();
    expect(heard[0]).toEqual(savedJobs()[0]);
    expect(heard[0]).toMatchObject({ status: "done", exitCode: 1, tail: "1 failed", anchor: "at:1", takenOver: { from: OLD } });
    expect(jobsUpdate(savedJobs(), [])).toContain("- job-soak ($ npm run soak): ended, exit code 1\n  Last lines:\n    1 failed");
  });

  it("reads a job it took over, from the start of its output", async () => {
    withShell();
    fs.mkdirSync(path.dirname(jobOutputFile(ID, "job-soak")), { recursive: true });
    fs.writeFileSync(jobOutputFile(ID, "job-soak"), "before the restart\n");
    await putLeft(leftJob("job-soak", 4242));
    await recoverJobs();
    expect(await readJob(ID, "job-soak")).toMatchObject({ output: "before the restart\n", more: 0, orphaned: false, job: { status: "running", owner: { serverId } } });
    fs.appendFileSync(jobOutputFile(ID, "job-soak"), "after\n");
    expect((await readJob(ID, "job-soak")).output).toBe("after\n");
    await stopJob(ID, "job-soak");
  });

  it("won't signal a job it took over once its pid belongs to another process", async () => {
    const fake = withShell();
    await putLeft(leftJob("job-soak", 4242));
    await recoverJobs();
    // The job ended and a newer process got its pid before the watcher noticed.
    setProcessInfoReader(async () => "Tue Jan 7 09:00:00 2025");
    const stopping = stopJob(ID, "job-soak");
    await settle();
    expect(fake.adopted[0].signals).toEqual([]);
    fake.adopted[0].end({ code: 0, killedBy: null });
    expect(await stopping).toMatchObject({ status: "done", exitCode: 0 });
  });

  it("shows a job orphaned when taking it over can't be written, and still stops it", async () => {
    const fake = withShell();
    await putLeft(leftJob("job-soak", 4242));
    const realSet = files.set.bind(files);
    const failing = vi.spyOn(files, "set").mockImplementation((id, text) => {
      if (text.includes('"takenOver"')) throw new Error("disk full");
      return realSet(id, text);
    });
    try {
      expect((await listJobs(ID))[0]).toMatchObject({ status: "running", owner: { serverId: OLD } });
      expect(fake.adopted[0].released).toBe(true);
      expect(await readJob(ID, "job-soak")).toMatchObject({ orphaned: true, job: { status: "running" } });
      const stopped = await stopJob(ID, "job-soak");
      expect(fake.adopted.at(-1)!.signals).toEqual(["SIGTERM"]);
      expect(stopped).toMatchObject({ status: "stopped", signal: "SIGTERM", owner: { serverId: OLD } });
      expect(savedJobs()[0]).toEqual(stopped);
    } finally {
      failing.mockRestore();
    }
  });

  it("lists a deleted chat's running job as orphaned, ends the gone ones, and stops it", async () => {
    const fake = withShell();
    const GONE = "chat-deleted";
    fs.mkdirSync(path.dirname(jobEndFile(GONE, "job-ok")), { recursive: true });
    fs.writeFileSync(jobEndFile(GONE, "job-ok"), "exit 0\n");
    setProcessInfoReader(async (pid) => (pid === 4242 ? osStartOf(pid) : null));
    await recordJobs(GONE, [leftJob("job-soak", 4242), leftJob("job-ok", 4241), leftJob("job-vanished", 4240)]);
    const every = await jobs.listEveryJob();
    expect(every.map((e) => [e.id, e.status, e.exitCode, e.orphaned])).toEqual([
      ["job-soak", "running", null, true],
      ["job-ok", "done", 0, false],
      ["job-vanished", "lost", null, false],
    ]);
    expect(fake.adopted).toEqual([]);
    const stopped = await jobs.stopListedJob(GONE, "job-soak");
    expect(fake.adopted.map((a) => [a.call.pid, a.signals])).toEqual([[4242, ["SIGTERM"]]]);
    expect(stopped).toMatchObject({ status: "stopped", signal: "SIGTERM" });
    expect((await jobs.listEveryJob()).find((e) => e.id === "job-soak")).toMatchObject({ status: "stopped", orphaned: false });
  });

  it("stops a listed job through its chat while the chat is there", async () => {
    const fake = withShell({ command: "serve", untilKilled: true });
    const job = await startJob(ID, "serve", "/repo");
    expect((await jobs.listEveryJob()).find((e) => e.id === job.id)).toMatchObject({ status: "running", orphaned: false });
    expect(await jobs.stopListedJob(ID, job.id)).toMatchObject({ status: "stopped", signal: "SIGTERM" });
    expect(fake.started[0].signals).toEqual(["SIGTERM"]);
    expect(savedJobs()[0].status).toBe("stopped");
  });

  it("puts the end of a job whose chat was deleted while it ran in jobs.json", async () => {
    const fake = withShell({ command: "serve", untilKilled: true });
    const job = await startJob(ID, "serve", "/repo");
    files.delete(ID);
    fake.started[0].end({ code: 0, killedBy: null });
    await vi.waitFor(async () => expect(await listed(job.id)).toMatchObject({ status: "done", exitCode: 0 }));
  });

  it("skips a chat jobs.json lists that is gone, and looks only at chats with a running job", async () => {
    withShell();
    await recordJobs("chat-deleted", [leftJob("job-x", 4242)]);
    await recordJobs("chat-ended", [leftJob("job-y", 4242, { status: "done", exitCode: 0, endedAt: 3 })]);
    expect(await recoverJobs()).toEqual(["chat-deleted"]);
  });
});

describe("the list of every chat's jobs", () => {
  const listed = async () => (await readJobRegistry()).filter((e) => e.sessionId === ID);
  // The jobs earlier tests started are in it too.
  beforeEach(() => fs.rmSync(jobRegistryFile(), { force: true }));

  it("follows a job's start, end and stop", async () => {
    withShell({ command: "make" }, { command: "serve", untilKilled: true });
    const made = await startJob(ID, "make", "/repo");
    await vi.waitFor(async () => expect((await listed()).find((e) => e.id === made.id)?.status).toBe("done"));
    const served = await startJob(ID, "serve", "/repo");
    expect((await listed()).find((e) => e.id === served.id)).toMatchObject({ status: "running", owner: { serverId }, startedBy: served.startedBy, origin: { sessionId: ID } });
    await stopJob(ID, served.id);
    expect((await listed()).find((e) => e.id === served.id)).toMatchObject({ status: "stopped", signal: "SIGTERM" });
  });

  it("follows a lost mark, and leaves out jobs recorded before the start details", async () => {
    const base = { command: "npm test", cwd: "/repo", status: "running" as const, exitCode: null, signal: null, startedAt: 1, endedAt: null, owner: { serverId: "gone", pid: 2 ** 30 } };
    const withDetails = {
      ...base,
      id: "job-new",
      process: { pid: 5, pgid: 5, osStartTime: null },
      startedBy: { serverId: "gone", pid: 2 ** 30, port: 0, hostname: "h", version: null, commit: null, checkout: "/c" },
      origin: { sessionId: ID },
    };
    putFile(ID, { id: ID, title: "t", messages: [], jobs: [{ ...base, id: "job-old" }, withDetails] });
    await listJobs(ID);
    expect((await listed()).map((e) => [e.id, e.status])).toEqual([["job-new", "lost"]]);
  });

  it("drops the old successes, never from the chat's record or its output", async () => {
    const day = DEFAULT_JOB_SETTINGS.keepDoneMs;
    const ended = (id: string, extra: Partial<BackgroundJob>): BackgroundJob => ({
      id,
      command: "make",
      cwd: "/repo",
      exitCode: null,
      signal: null,
      startedAt: 1,
      owner: { serverId: "gone", pid: 2 ** 30 },
      process: { pid: 5, pgid: 5, osStartTime: null },
      startedBy: { serverId: "gone", pid: 2 ** 30, port: 0, hostname: "h", version: null, commit: null, checkout: "/c" },
      origin: { sessionId: ID },
      tail: "built",
      anchor: "at:0",
      status: "done",
      endedAt: Date.now() - day - 1,
      ...extra,
    });
    const list = [
      ended("job-old-ok", { exitCode: 0 }),
      ended("job-new-ok", { exitCode: 0, endedAt: Date.now() }),
      ended("job-old-failed", { exitCode: 2 }),
      ended("job-old-stopped", { status: "stopped", signal: "SIGTERM" }),
      ended("job-old-lost", { status: "lost" }),
    ];
    putFile(ID, { id: ID, title: "t", messages: [], jobs: list });
    await recordJobs(ID, list);
    fs.mkdirSync(path.dirname(jobOutputFile(ID, "job-old-ok")), { recursive: true });
    fs.writeFileSync(jobOutputFile(ID, "job-old-ok"), "built\n");
    const record = JSON.stringify(fileOf(ID));
    // As a server starts.
    expect(await jobs.pruneDoneJobs()).toBe(1);
    expect((await listed()).map((e) => e.id)).toEqual(["job-new-ok", "job-old-failed", "job-old-stopped", "job-old-lost"]);
    expect(JSON.stringify(fileOf(ID))).toBe(record);
    expect(await listJobs(ID)).toEqual(list);
    expect(fs.readFileSync(jobOutputFile(ID, "job-old-ok"), "utf8")).toBe("built\n");
    // On a job write: the chat hands its jobs over again, the old success stays out.
    withShell({ command: "serve", untilKilled: true });
    const served = await startJob(ID, "serve", "/repo");
    expect((await listed()).map((e) => e.id)).toEqual(["job-new-ok", "job-old-failed", "job-old-stopped", "job-old-lost", served.id]);
    expect(savedJobs().map((j) => j.id)).toEqual([...list.map((j) => j.id), served.id]);
    await stopJob(ID, served.id);
  });
});

describe("originOf", () => {
  it("names the plan step only while one runs, and leaves out what the session lacks", () => {
    expect(originOf("a", { plan: [{ id: "s1", status: "done" }] })).toEqual({ sessionId: "a" });
    expect(originOf("a", { plan: [{ id: "s1", status: "running" }], parentId: "" })).toEqual({ sessionId: "a", stepId: "s1", stepNumber: 1 });
    expect(originOf("a", null)).toEqual({ sessionId: "a" });
  });
});

describe("wholeChars", () => {
  it("counts the bytes up to the last whole character", () => {
    expect(wholeChars(Buffer.from("abc"))).toBe(3);
    expect(wholeChars(Buffer.from("abé"))).toBe(4);
    expect(wholeChars(Buffer.from("abé").subarray(0, 3))).toBe(2);
    expect(wholeChars(Buffer.from("a😀").subarray(0, 4))).toBe(1);
    expect(wholeChars(Buffer.from("a😀"))).toBe(5);
  });
});
