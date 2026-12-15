import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import type { JobRegistryEntry } from "../../../shared/types/index.ts";
import { useRealPrograms } from "../support/noRealPrograms.ts";

// What the terminal stop (stopEntry in backend/work/jobsCli.ts) does to a real
// process group: SIGTERM ends one that obeys, SIGKILL one that ignores it,
// what the job started ends with it, and a recorded start time that doesn't
// match leaves the process alone. The unit tests (../jobsCli.test.ts) check
// the rest with fakes.
useRealPrograms();

const { stopEntry, setStopSettings, DEFAULT_STOP_SETTINGS } = await import("../../work/jobsCli.ts");
const { setJobSettings, DEFAULT_JOB_SETTINGS } = await import("../../work/jobs.ts");
const { processStartTime } = await import("../../io/processInfo.ts");

const started: number[] = [];

// A shell running `script` as the leader of its own process group, like a job.
async function group(script: string): Promise<number> {
  const child = spawn("/bin/sh", ["-c", script], { detached: true, stdio: "ignore" });
  child.unref();
  const pid = child.pid!;
  started.push(pid);
  await new Promise((r) => setTimeout(r, 150));
  return pid;
}

const entry = async (pid: number, osStartTime?: string | null): Promise<JobRegistryEntry> => ({
  id: "job-real",
  sessionId: "chat-real",
  command: "sh",
  cwd: "/",
  status: "running",
  exitCode: null,
  signal: null,
  startedAt: Date.now(),
  endedAt: null,
  owner: { serverId: "gone", pid: 1 },
  process: { pid, pgid: pid, osStartTime: osStartTime === undefined ? await processStartTime(pid) : osStartTime },
  startedBy: { serverId: "gone", pid: 1, port: 0, hostname: "here", version: null, commit: null, checkout: "/" },
  origin: { sessionId: "chat-real" },
  updatedAt: Date.now(),
});

function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  setJobSettings(DEFAULT_JOB_SETTINGS);
  setStopSettings(DEFAULT_STOP_SETTINGS);
  for (const pid of started.splice(0)) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
});

describe("stopping a real job's process group from the terminal", () => {
  it("ends it, and what it started, with SIGTERM", async () => {
    const pid = await group("sleep 30 & sleep 30 & wait");
    expect(await stopEntry(await entry(pid), false)).toMatchObject({ outcome: "stopped" });
    expect(groupAlive(pid)).toBe(false);
  });

  it("kills a group that ignores SIGTERM once the grace time is over", async () => {
    setJobSettings({ stopGraceMs: 300 });
    setStopSettings({ pollMs: 20 });
    const pid = await group("trap '' TERM; sleep 30 & wait; sleep 30");
    expect(await stopEntry(await entry(pid), false)).toMatchObject({ outcome: "killed" });
    expect(groupAlive(pid)).toBe(false);
  });

  it("leaves a process alone whose start time isn't the recorded one", async () => {
    const pid = await group("sleep 30");
    expect(await stopEntry(await entry(pid, "Mon Jan 6 10:00:00 2025"), false)).toMatchObject({ outcome: "skipped: pid reused" });
    expect(groupAlive(pid)).toBe(true);
  });
});
