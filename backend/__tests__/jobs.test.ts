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
const { listJobs, readJob, startJob, stopJob, settleLost, setJobSettings, DEFAULT_JOB_SETTINGS, jobOutputFile, onJobEnd, wholeChars } = jobs;

const ID = "chat-jobs";
let shell: FakeShell | null = null;
const withShell = (...commands: ShellCommandHandler[]) => {
  shell = fakeShell([{ loginEnv: { ok: true, env: { PATH: "/from/profile" } } }, ...commands]);
  return shell;
};
// Lets a fake job that ends on the next tick end, and its end be written.
const settle = () => new Promise((r) => setTimeout(r, 5));

beforeEach(() => {
  files.clear();
  putFile(ID, { id: ID, title: "t", messages: [], revision: 0 });
});
afterEach(() => {
  shell?.restore();
  shell = null;
  setJobSettings(DEFAULT_JOB_SETTINGS);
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
    expect(call.kind === "start" && call.env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(fs.readFileSync(jobOutputFile(ID, job.id), "utf8")).toBe("starting\n");
    await stopJob(ID, job.id);
  });

  it("records how a job ended by itself, and tells the listeners", async () => {
    withShell({ command: "make", output: "ok\n" }, { command: "false", fail: { code: 2 } });
    const heard: BackgroundJob[] = [];
    const stop = onJobEnd((session, job) => session === ID && heard.push(job));
    const ok = await startJob(ID, "make", "/repo");
    const bad = await startJob(ID, "false", "/repo");
    await settle();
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

  it("settleLost returns the same list when nothing is lost", () => {
    const list = [running("a", { serverId: "s", pid: 1 })];
    expect(settleLost(list, () => true, 5)).toBe(list);
    expect(settleLost(list, () => false, 5)).toEqual([{ ...list[0], status: "lost", endedAt: 5 }]);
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
