import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { useRealPrograms } from "../support/noRealPrograms.ts";

// What a real shell does with a command started in the background (startShell,
// used by backend/work/jobs.ts): output to the file, the end reported and
// written to the end file, and a signal reaching everything it started;
// watching it as a server that took it over does (adoptShell); and the start
// time the OS reports for
// it (processStartTime, through ps). The unit tests (../jobs.test.ts) check
// the rest with a fake.
useRealPrograms();

const { adoptShell, parseShellEnd, startShell } = await import("../../io/shell.ts");
const { processStartTime } = await import("../../io/processInfo.ts");
const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "wicho-start-")));
const start = (command: string, name: string) =>
  startShell({
    shell: "/bin/sh",
    command,
    cwd: dir,
    env: { PATH: process.env.PATH },
    why: "test.start",
    outputFile: path.join(dir, name),
    endFile: path.join(dir, `${name}.end`),
  });
const endFileOf = (name: string) => readFileSync(path.join(dir, `${name}.end`), "utf8");

describe("startShell with a real shell", () => {
  it("returns before the command ends, writes its output to the file and says how it ended", async () => {
    const started = await start("echo out; echo err >&2; sleep 0.2; exit 3", "end.log");
    expect(started.pid).toBeGreaterThan(0);
    expect(await started.ended).toEqual({ code: 3, killedBy: null });
    expect(readFileSync(path.join(dir, "end.log"), "utf8")).toBe("out\nerr\n");
  });

  it("appends to an output file that is already there", async () => {
    await (await start("echo one", "append.log")).ended;
    await (await start("echo two", "append.log")).ended;
    expect(readFileSync(path.join(dir, "append.log"), "utf8")).toBe("one\ntwo\n");
  });

  it("signals the whole process group, so what the command started ends too", async () => {
    const started = await start("sleep 30 & echo $! > child.pid; wait", "group.log");
    const childPid = await waitFor(() => Number(readFileSync(path.join(dir, "child.pid"), "utf8").trim()) || null);
    started.kill("SIGTERM");
    expect((await started.ended).killedBy).toBe("SIGTERM");
    await waitFor(() => (alive(childPid) ? null : true));
    started.kill("SIGKILL"); // after it ended: nothing happens
  });

  describe("the end file the job's own shell writes", () => {
    it("says exit 0 when the command succeeds", async () => {
      const started = await start("true", "ok.log");
      expect(await started.ended).toEqual({ code: 0, killedBy: null });
      expect(endFileOf("ok.log")).toBe("exit 0\n");
      expect(parseShellEnd(endFileOf("ok.log"))).toEqual({ code: 0, killedBy: null });
      expect(statSync(path.join(dir, "ok.log.end")).mode & 0o777).toBe(0o600);
    });

    it("says the exit code when the command fails, and leaves the output alone", async () => {
      const started = await start("echo failing; exit 7", "fail.log");
      expect(await started.ended).toEqual({ code: 7, killedBy: null });
      expect(endFileOf("fail.log")).toBe("exit 7\n");
      expect(readFileSync(path.join(dir, "fail.log"), "utf8")).toBe("failing\n");
    });

    it("says the signal when the process group is sent SIGTERM, as stopping a job does", async () => {
      const started = await start("sleep 30", "term.log");
      await new Promise((r) => setTimeout(r, 100));
      started.kill("SIGTERM");
      expect(await started.ended).toEqual({ code: null, killedBy: "SIGTERM" });
      expect(parseShellEnd(endFileOf("term.log"))).toEqual({ code: null, killedBy: "SIGTERM" });
    });

    it("says the signal when the command alone is killed with SIGKILL", async () => {
      const started = await start("kill -9 $$", "kill.log");
      expect(await started.ended).toEqual({ code: null, killedBy: "SIGKILL" });
      expect(endFileOf("kill.log")).toBe("signal SIGKILL\n");
    });
  });

  describe("watching a job another server started (adoptShell)", () => {
    const adopt = async (command: string, name: string) => {
      const started = await start(command, name);
      const osStart = await processStartTime(started.pid);
      const watched = adoptShell({
        pid: started.pid,
        endFile: path.join(dir, `${name}.end`),
        stillRunning: async () => osStart !== null && (await processStartTime(started.pid)) === osStart,
        pollMs: 50,
      });
      return { started, watched };
    };

    it("learns how it ended from its end file once it is gone", async () => {
      const { watched } = await adopt("sleep 0.3; exit 4", "adopt-exit.log");
      expect(await watched.ended).toEqual({ code: 4, killedBy: null });
    });

    it("stops the whole job with a signal to its process group", async () => {
      const { watched } = await adopt("sleep 30", "adopt-term.log");
      await new Promise((r) => setTimeout(r, 100));
      watched.kill("SIGTERM");
      expect(await watched.ended).toEqual({ code: null, killedBy: "SIGTERM" });
    });

    it("says null when SIGKILL to the whole job left no end file", async () => {
      const { watched } = await adopt("sleep 30", "adopt-kill.log");
      watched.kill("SIGKILL");
      expect(await watched.ended).toBeNull();
    });

    it("leaves the job running once released", async () => {
      const { started, watched } = await adopt("sleep 30", "adopt-release.log");
      watched.release();
      watched.kill("SIGTERM"); // released: nothing happens
      await new Promise((r) => setTimeout(r, 150));
      expect(alive(started.pid)).toBe(true);
      started.kill("SIGKILL");
      await started.ended;
    });
  });

  it("gets the same OS start time for the process each time it asks, and none once it is gone", async () => {
    const started = await start("sleep 30", "time.log");
    const first = await processStartTime(started.pid);
    expect(first).toMatch(/\d{4}$/);
    expect(await processStartTime(started.pid)).toBe(first);
    started.kill("SIGKILL");
    await started.ended;
    expect(await processStartTime(started.pid)).toBeNull();
  });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor<T>(read: () => T | null): Promise<T> {
  for (let i = 0; i < 100; i++) {
    try {
      const value = read();
      if (value !== null) return value;
    } catch {
      // Not there yet.
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out waiting");
}
