import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { JobRegistryEntry } from "../../../shared/types/index.ts";
import { useRealPrograms } from "../support/noRealPrograms.ts";

// The jobs command (backend/work/jobsCli.ts) run the way a user runs it from a
// terminal: as its own node process, with a temporary home folder whose
// jobs.json lists real processes started here. Five jobs: one that obeys
// SIGTERM and has a child, one that ignores SIGTERM, one whose process is
// gone, one whose pid is alive but with another start time, and one recorded
// as ended. The tests run in order: each stop builds on the one before.
useRealPrograms();

const { realShellRunner, parseShellEnd } = await import("../../io/shell.ts");
const { processStartTime } = await import("../../io/processInfo.ts");
const { dataDir } = await import("../../platform/dataDir.ts");
const { REGISTRY_VERSION } = await import("../../work/jobRegistry.ts");

const CLI = fileURLToPath(new URL("../../work/jobsCli.ts", import.meta.url));
const home = realpathSync(mkdtempSync(path.join(tmpdir(), "wicho-jobs-home-")));
const jobsFile = path.join(dataDir(home), "jobs.json");
const jobsFolder = (chat: string) => path.join(dataDir(home), "sessions", chat, "jobs");
const NOT_ITS_START = "Mon Jan 6 10:00:00 2025";

const leaders: number[] = [];

// A job the way a server starts one: the command under the shell wrapper, as
// the leader of its own process group, its end file in the chat's jobs folder.
async function startJob(chat: string, id: string, command: string): Promise<{ pid: number; endFile: string }> {
  mkdirSync(jobsFolder(chat), { recursive: true });
  const endFile = path.join(jobsFolder(chat), `${id}.end`);
  const started = await realShellRunner.start({
    shell: "/bin/sh",
    command,
    cwd: home,
    env: { PATH: process.env.PATH },
    why: "test.jobsCommand",
    outputFile: path.join(jobsFolder(chat), `${id}.log`),
    endFile,
  });
  leaders.push(started.pid);
  return { pid: started.pid, endFile };
}

// A pid whose process has ended, with the start time it had.
async function endedProcess(): Promise<{ pid: number; osStartTime: string | null }> {
  const child = spawn("/bin/sh", ["-c", "sleep 0.3"], { stdio: "ignore" });
  const ended = new Promise((r) => child.once("exit", r));
  await new Promise((r) => setTimeout(r, 100));
  const osStartTime = await processStartTime(child.pid!);
  await ended;
  return { pid: child.pid!, osStartTime };
}

const entry = (sessionId: string, id: string, pid: number, osStartTime: string | null, over: Partial<JobRegistryEntry> = {}): JobRegistryEntry => ({
  id,
  sessionId,
  command: `sleep for ${id}`,
  cwd: home,
  status: "running",
  exitCode: null,
  signal: null,
  startedAt: Date.now(),
  endedAt: null,
  owner: { serverId: "gone", pid: 1 },
  process: { pid, pgid: pid, osStartTime },
  startedBy: { serverId: "gone", pid: 1, port: 5175, hostname: "here", version: "1.0.0", commit: "abc1234", checkout: "/wicho" },
  origin: { sessionId },
  updatedAt: Date.now(),
  ...over,
});

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

// The command as its own process with the temporary home, as a terminal runs
// it. Waited on without blocking, so this process still reaps the jobs it
// started while the command watches their groups end.
function jobs(...args: string[]): Promise<Run> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST")));
  const child = spawn(process.execPath, [CLI, ...args], { cwd: tmpdir(), env: { ...env, HOME: home }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (b) => (stdout += b));
  child.stderr.on("data", (b) => (stderr += b));
  return new Promise((resolve) => child.once("close", (code) => resolve({ code, stdout, stderr })));
}

// The list row for a job (the line starting with its id and naming its chat).
const rowOf = (out: string, chat: string, id: string) => out.split("\n").find((l) => l.startsWith(`${id} `) && l.includes(chat));

const alive = (pid: number, group = false) => {
  try {
    process.kill(group ? -pid : pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(check()).toBe(true);
}

let obeys: { pid: number; endFile: string };
let child: number;
let stubborn: { pid: number; endFile: string };
let gone: { pid: number; osStartTime: string | null };
let mismatched: number;
let jobsText: string;

beforeAll(async () => {
  obeys = await startJob("chat-a", "job-obeys", "sleep 30 & echo $! > child.pid; wait");
  stubborn = await startJob("chat-a", "job-stubborn", "trap '' TERM; sleep 30");
  const other = spawn("/bin/sh", ["-c", "sleep 30"], { detached: true, stdio: "ignore" });
  other.unref();
  mismatched = other.pid!;
  leaders.push(mismatched);
  gone = await endedProcess();
  const ended = await endedProcess();
  await waitFor(() => {
    try {
      child = Number(readFileSync(path.join(home, "child.pid"), "utf8").trim());
      return child > 0;
    } catch {
      return false;
    }
  });
  const jobsList = [
    entry("chat-a", "job-obeys", obeys.pid, await processStartTime(obeys.pid)),
    entry("chat-a", "job-stubborn", stubborn.pid, await processStartTime(stubborn.pid)),
    entry("chat-b", "job-gone", gone.pid, gone.osStartTime),
    entry("chat-b", "job-mismatched", mismatched, NOT_ITS_START),
    // The same id as the gone job, in another chat, so the bare id is ambiguous.
    entry("chat-a", "job-gone", ended.pid, ended.osStartTime, { status: "done", exitCode: 0, endedAt: Date.now() }),
  ];
  jobsText = JSON.stringify({ version: REGISTRY_VERSION, jobs: jobsList }, null, 2) + "\n";
  mkdirSync(path.dirname(jobsFile), { recursive: true });
  writeFileSync(jobsFile, jobsText, { mode: 0o600 });
});

afterAll(() => {
  for (const pid of leaders) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
});

describe("the jobs command from a terminal, on real processes", () => {
  it("lists the jobs not recorded as ended, with what the OS says of each process", async () => {
    const run = await jobs("list");
    expect(run.code).toBe(0);
    expect(rowOf(run.stdout, "chat-a", "job-obeys")).toContain(`running  live (pid ${obeys.pid})`);
    expect(rowOf(run.stdout, "chat-a", "job-stubborn")).toContain(`live (pid ${stubborn.pid})`);
    expect(rowOf(run.stdout, "chat-b", "job-gone")).toContain(`gone (pid ${gone.pid})`);
    expect(rowOf(run.stdout, "chat-b", "job-mismatched")).toContain(`pid reused (pid ${mismatched})`);
    expect(rowOf(run.stdout, "chat-a", "job-gone")).toBeUndefined();
    expect(run.stdout.trim().split("\n")).toHaveLength(5);
  });

  it("adds the ended job with --all", async () => {
    const run = await jobs("list", "--all");
    expect(run.code).toBe(0);
    expect(rowOf(run.stdout, "chat-a", "job-gone")).toMatch(/done +gone/);
    expect(run.stdout.trim().split("\n")).toHaveLength(6);
  });

  it("refuses a job id that is in two chats, listing both, and one that isn't listed", async () => {
    const twice = await jobs("stop", "job-gone");
    expect(twice.code).toBe(1);
    expect(twice.stderr).toContain("more than one chat");
    expect(twice.stderr).toContain("chat-a:job-gone");
    expect(twice.stderr).toContain("chat-b:job-gone");
    const missing = await jobs("stop", "job-nowhere");
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("No job job-nowhere");
  });

  it("says usage and exits 2 for a stop without a job", async () => {
    const run = await jobs("stop");
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("Usage:");
  });

  it("signals nothing with --dry-run", async () => {
    const run = await jobs("stop", "--all", "--dry-run");
    expect(run.code).toBe(0);
    expect(run.stdout).toContain(`job-obeys (chat chat-a, pid ${obeys.pid}): would stop`);
    expect(run.stdout).toContain(`job-stubborn (chat chat-a, pid ${stubborn.pid}): would stop`);
    expect(run.stdout).toContain("nothing was signalled");
    await new Promise((r) => setTimeout(r, 200));
    for (const pid of [obeys.pid, child, stubborn.pid, mismatched]) expect(alive(pid)).toBe(true);
  });

  it("stops only the named job's group with SIGTERM, and its shell writes the end file", async () => {
    const run = await jobs("stop", "job-obeys");
    expect(run.code).toBe(0);
    expect(run.stdout).toContain(`job-obeys (chat chat-a, pid ${obeys.pid}): stopped`);
    expect(alive(obeys.pid, true)).toBe(false);
    await waitFor(() => !alive(child));
    expect(parseShellEnd(readFileSync(obeys.endFile, "utf8"))).toEqual({ code: null, killedBy: "SIGTERM" });
    expect(alive(stubborn.pid)).toBe(true);
    expect(alive(mismatched)).toBe(true);
  });

  it("stops the rest with --all, killing the one that ignores SIGTERM and leaving the mismatched pid alone", async () => {
    const run = await jobs("stop", "--all");
    expect(run.code).toBe(0);
    expect(run.stdout).toContain(`job-obeys (chat chat-a, pid ${obeys.pid}): already gone`);
    expect(run.stdout).toContain(`job-stubborn (chat chat-a, pid ${stubborn.pid}): killed`);
    expect(run.stdout).toContain(`job-gone (chat chat-b, pid ${gone.pid}): already gone`);
    expect(run.stdout).toContain(`job-mismatched (chat chat-b, pid ${mismatched}): skipped: pid reused`);
    expect(run.stdout).not.toContain("job-gone (chat chat-a");
    expect(run.stdout).toContain("4 jobs:");
    expect(alive(stubborn.pid, true)).toBe(false);
    expect(alive(mismatched)).toBe(true);
  });

  it("never wrote jobs.json", () => {
    expect(readFileSync(jobsFile, "utf8")).toBe(jobsText);
  });
});
