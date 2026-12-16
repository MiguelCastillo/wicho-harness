import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackgroundJob } from "../../shared/types/index.ts";
import type { JobWakeDeps } from "../work/jobWake.ts";

// onJobEnd is mocked so installJobWakes' listener can be fired directly,
// without the real job machinery; everything else in jobs.ts (jobSettings,
// setJobSettings) stays real.
const wakeMocks = vi.hoisted(() => ({ jobEnd: null as null | ((sessionId: string, job: BackgroundJob) => void) }));
vi.mock("../work/jobs.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../work/jobs.ts")>();
  return {
    ...actual,
    onJobEnd: (listener: (sessionId: string, job: BackgroundJob) => void) => {
      wakeMocks.jobEnd = listener;
      return () => {
        wakeMocks.jobEnd = null;
      };
    },
  };
});

const { handleJobEnd, handleRunEnd, noteUserMessage, installJobWakes, newWakeState } = await import("../work/jobWake.ts");
const { setJobSettings, DEFAULT_JOB_SETTINGS } = await import("../work/jobs.ts");

const ID = "chat-wake";

// An ended job, by default one that owes a wake.
const job = (over: Partial<BackgroundJob> = {}): BackgroundJob => ({
  id: "job-1",
  command: "npm test",
  cwd: "/repo",
  status: "done",
  exitCode: 0,
  signal: null,
  startedAt: 1,
  endedAt: 2,
  owner: { serverId: "this-server", pid: 1 },
  whenDone: "rebuild the page",
  ...over,
});

// Fake deps: nothing runs, this server owns the chat, nothing was reported.
const fakeDeps = (over: Partial<JobWakeDeps> = {}): JobWakeDeps => ({
  start: vi.fn(async () => {}),
  isRunning: () => false,
  owns: () => true,
  alreadyReported: () => false,
  onRunEnd: () => () => {},
  ...over,
});

afterEach(() => {
  setJobSettings(DEFAULT_JOB_SETTINGS);
});

describe("a job that owes a wake", () => {
  it("starts the wake at once when no reply is running", async () => {
    const start = vi.fn(async () => {});
    const deps = fakeDeps({ start });
    const state = newWakeState();
    const ended = job();
    await handleJobEnd(ID, ended, deps, state);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(ID, ended);
  });

  it("queues when a reply is running, and starts it when that reply ends", async () => {
    let running = true;
    const start = vi.fn(async () => {});
    const deps = fakeDeps({ start, isRunning: () => running });
    const state = newWakeState();
    const ended = job();
    await handleJobEnd(ID, ended, deps, state);
    expect(start).not.toHaveBeenCalled();
    expect(state.pending.get(ID)).toEqual([ended]);
    running = false;
    await handleRunEnd(ID, deps, state);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(ID, ended);
    expect(state.pending.has(ID)).toBe(false);
  });

  it("does not start a queued wake while a reply is still running at the run end", async () => {
    let running = true;
    const start = vi.fn(async () => {});
    const deps = fakeDeps({ start, isRunning: () => running });
    const state = newWakeState();
    await handleJobEnd(ID, job(), deps, state);
    await handleRunEnd(ID, deps, state); // a queued user message started a reply meanwhile
    expect(start).not.toHaveBeenCalled();
    expect(state.pending.get(ID)).toHaveLength(1);
  });

  it("does nothing for a job with no when-done note", async () => {
    const start = vi.fn(async () => {});
    const deps = fakeDeps({ start });
    await handleJobEnd(ID, job({ whenDone: undefined }), deps, newWakeState());
    expect(start).not.toHaveBeenCalled();
  });

  it("does nothing for a job started by a plan step", async () => {
    const start = vi.fn(async () => {});
    const deps = fakeDeps({ start });
    const state = newWakeState();
    await handleJobEnd(ID, job({ origin: { sessionId: ID, stepId: "s1", stepNumber: 1 } }), deps, state);
    expect(start).not.toHaveBeenCalled();
    expect(state.pending.size).toBe(0);
  });

  it("does nothing when this server does not own the session", async () => {
    const start = vi.fn(async () => {});
    const deps = fakeDeps({ start, owns: () => false });
    const state = newWakeState();
    await handleJobEnd(ID, job(), deps, state);
    expect(start).not.toHaveBeenCalled();
    expect(state.pending.size).toBe(0);
  });

  it("does nothing when a message of the chat already reported the job", async () => {
    const start = vi.fn(async () => {});
    const deps = fakeDeps({ start, alreadyReported: () => true });
    await handleJobEnd(ID, job(), deps, newWakeState());
    expect(start).not.toHaveBeenCalled();
  });

  it("re-checks that the job was not reported when a queued wake starts", async () => {
    let reported = false;
    let running = true;
    const start = vi.fn(async () => {});
    const deps = fakeDeps({ start, isRunning: () => running, alreadyReported: () => reported });
    const state = newWakeState();
    await handleJobEnd(ID, job(), deps, state); // queued, not reported yet
    reported = true; // the user's message reported it before the reply ended
    running = false;
    await handleRunEnd(ID, deps, state);
    expect(start).not.toHaveBeenCalled();
  });

  it("wakes a job taken over from another server", async () => {
    const start = vi.fn(async () => {});
    const deps = fakeDeps({ start });
    await handleJobEnd(ID, job({ takenOver: { from: "old-server", at: 5 } }), deps, newWakeState());
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("wakes each job at most once", async () => {
    const start = vi.fn(async () => {});
    const deps = fakeDeps({ start });
    const state = newWakeState();
    const ended = job();
    await handleJobEnd(ID, ended, deps, state);
    await handleJobEnd(ID, ended, deps, state);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("stops after the cap of wakes in a row, and a user message starts the count again", async () => {
    setJobSettings({ maxWakesInARow: 2 });
    const start = vi.fn(async () => {});
    const deps = fakeDeps({ start });
    const state = newWakeState();
    await handleJobEnd(ID, job({ id: "job-1" }), deps, state);
    await handleJobEnd(ID, job({ id: "job-2" }), deps, state);
    await handleJobEnd(ID, job({ id: "job-3" }), deps, state); // capped
    expect(start).toHaveBeenCalledTimes(2);
    noteUserMessage(ID, state);
    await handleJobEnd(ID, job({ id: "job-4" }), deps, state);
    expect(start).toHaveBeenCalledTimes(3);
  });

  it("swallows a wake start that fails", async () => {
    const start = vi.fn(async () => {
      throw new Error("no model");
    });
    const deps = fakeDeps({ start });
    await expect(handleJobEnd(ID, job(), deps, newWakeState())).resolves.toBeUndefined();
    expect(start).toHaveBeenCalledTimes(1);
  });
});

describe("installJobWakes", () => {
  it("starts a wake when a job end arrives, and stops listening when stopped", async () => {
    const start = vi.fn(async () => {});
    let runListener: ((sessionId: string) => void) | null = null;
    const deps = fakeDeps({
      start,
      onRunEnd: (listener) => {
        runListener = listener;
        return () => {
          runListener = null;
        };
      },
    });
    const handle = installJobWakes(deps);
    expect(typeof wakeMocks.jobEnd).toBe("function");
    expect(runListener).toBeTypeOf("function");

    wakeMocks.jobEnd!(ID, job({ id: "job-1" }));
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));

    handle.stop();
    expect(wakeMocks.jobEnd).toBe(null);
    expect(runListener).toBe(null);
  });

  it("the handle's noteUserMessage resets the chat's cap", async () => {
    setJobSettings({ maxWakesInARow: 1 });
    const start = vi.fn(async () => {});
    const deps = fakeDeps({ start });
    const handle = installJobWakes(deps);
    wakeMocks.jobEnd!(ID, job({ id: "job-1" }));
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    wakeMocks.jobEnd!(ID, job({ id: "job-2" })); // capped: only one wake in a row
    await new Promise((r) => setTimeout(r, 0));
    expect(start).toHaveBeenCalledTimes(1);
    handle.noteUserMessage(ID);
    wakeMocks.jobEnd!(ID, job({ id: "job-3" }));
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    handle.stop();
  });
});