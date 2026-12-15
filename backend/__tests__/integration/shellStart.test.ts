import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { useRealShell } from "../support/noRealPrograms.ts";

// What a real shell does with a command started in the background (startShell,
// used by backend/work/jobs.ts): output to the file, the end reported, and a
// signal reaching everything it started. The unit tests (../jobs.test.ts)
// check the rest with a fake.
useRealShell();

const { startShell } = await import("../../io/shell.ts");
const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "wicho-start-")));
const start = (command: string, name: string) =>
  startShell({ shell: "/bin/sh", command, cwd: dir, env: { PATH: process.env.PATH }, why: "test.start", outputFile: path.join(dir, name) });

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
