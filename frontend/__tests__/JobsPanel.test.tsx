// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { JobListItem } from "../../shared/api";
import JobsPanel from "../components/work/JobsPanel";
import { formatDuration, jobState } from "../state/jobList";
import { JOB_LIST_REFRESH_MS, watchJobList } from "../hooks/useJobList";
import { resetAppEvents } from "../state/appEvents";

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

const job = (over: Partial<JobListItem>): JobListItem => ({
  sessionId: "s1",
  id: "j1",
  command: "npm run dev",
  cwd: "/proj",
  status: "running",
  exitCode: null,
  signal: null,
  startedAt: T0,
  endedAt: null,
  owner: { serverId: "srv-b", pid: 222 },
  process: { pid: 4321, pgid: 4321, osStartTime: "Thu Jan  1 12:00:00 2026" },
  startedBy: { serverId: "srv-a", pid: 111, port: 5172, hostname: "mac.local", version: "1.4.0", commit: "abc1234", checkout: "/src/wicho" },
  origin: { sessionId: "s1", stepNumber: 3 },
  updatedAt: T0,
  orphaned: false,
  title: "Build the thing",
  ...over,
});

const render = (jobs: JobListItem[], onStop?: (j: JobListItem) => Promise<void>) =>
  renderToStaticMarkup(<JobsPanel jobs={jobs} onStop={onStop} />);
const stop = async () => {};

describe("jobState", () => {
  it("splits done by how it ended and running by whether a server watches it", () => {
    expect(jobState(job({}))).toBe("running");
    expect(jobState(job({ orphaned: true }))).toBe("orphaned");
    expect(jobState(job({ status: "done", exitCode: 0 }))).toBe("done");
    expect(jobState(job({ status: "done", exitCode: 2 }))).toBe("failed");
    expect(jobState(job({ status: "done", signal: "SIGSEGV" }))).toBe("failed");
    expect(jobState(job({ status: "stopped", signal: "SIGTERM" }))).toBe("stopped");
    expect(jobState(job({ status: "lost" }))).toBe("lost");
  });

  it("formats run times", () => {
    expect(formatDuration(42_000)).toBe("42s");
    expect(formatDuration(303_000)).toBe("5m 03s");
    expect(formatDuration((2 * 60 + 5) * 60_000)).toBe("2h 05m");
    expect(formatDuration((3 * 24 + 4) * 3_600_000)).toBe("3d 4h");
  });
});

describe("JobsPanel", () => {
  it("says there are none when empty", () => {
    expect(render([], stop)).toContain("No background jobs.");
  });

  it("shows each state's label, and how long an ended job ran", () => {
    const html = render(
      [
        job({ id: "a", orphaned: true }),
        job({ id: "b", status: "done", exitCode: 0, endedAt: T0 + 42_000 }),
        job({ id: "c", status: "done", exitCode: 7, endedAt: T0 + 303_000 }),
        job({ id: "d", status: "stopped", signal: "SIGTERM", endedAt: T0 + 1000 }),
        job({ id: "e", status: "lost", endedAt: T0 + 1000 }),
      ],
      stop,
    );
    for (const label of ["Orphaned", "Done", "Failed", "Stopped", "Lost"]) expect(html).toContain(`>${label}<`);
    expect(html).toContain("42s");
    expect(html).toContain("5m 03s · exit 7");
  });

  it("links a job to its chat, and says when the chat was deleted", () => {
    const html = render([job({ sessionId: "abc-1" }), job({ sessionId: "gone", id: "j2", title: null })], stop);
    expect(html).toContain('href="#/session/abc-1"');
    expect(html).toContain("In Build the thing");
    expect(html).not.toContain('href="#/session/gone"');
    expect(html).toContain("Its chat was deleted");
    expect(html.match(/Open chat/g)?.length).toBe(1);
  });

  it("offers Stop only on running jobs, orphaned ones included", () => {
    const html = render([job({ id: "a" }), job({ id: "b", orphaned: true }), job({ id: "c", status: "done", exitCode: 0, endedAt: T0 })], stop);
    expect(html.match(/>Stop</g)?.length).toBe(2);
    expect(render([job({})])).not.toContain(">Stop<");
  });
});

describe("JobsPanel (in the page)", () => {
  let host: HTMLDivElement;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => host.remove());

  const mount = async (jobs: JobListItem[], onStop?: (j: JobListItem) => Promise<void>) => {
    const root = createRoot(host);
    await act(async () => root.render(<JobsPanel jobs={jobs} onStop={onStop} />));
    return root;
  };
  const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);

  it("shows where the job came from under Details", async () => {
    const root = await mount([job({ takenOver: { from: "srv-a", at: T0 + 5000 } })], stop);
    expect(host.textContent).not.toContain("mac.local");
    await act(async () => button("Details")!.click());
    const text = host.textContent!;
    for (const part of ["/proj", "pid 4321, group 4321", "Step 3", "server srv-a, pid 111", "5172", "mac.local", "1.4.0 abc1234", "/src/wicho", "server srv-b, pid 222", "from server srv-a"]) {
      expect(text).toContain(part);
    }
    expect(button("Hide details")).toBeTruthy();
    act(() => root.unmount());
  });

  it("stops a job, and shows why when the server refuses", async () => {
    const onStop = vi.fn(async () => {
      throw new Error("It runs on another wicho server.");
    });
    const root = await mount([job({})], onStop);
    await act(async () => button("Stop")!.click());
    expect(onStop).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "s1", id: "j1" }));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("It runs on another wicho server.");
    expect(button("Stop")!.disabled).toBe(false);
    act(() => root.unmount());
  });
});

class FakeSource {
  static all: FakeSource[] = [];
  listeners: Record<string, ((e: Event) => void)[]> = {};
  constructor(public url: string) {
    FakeSource.all.push(this);
  }
  addEventListener(t: string, f: (e: Event) => void) {
    (this.listeners[t] ??= []).push(f);
  }
  removeEventListener(t: string, f: (e: Event) => void) {
    this.listeners[t] = (this.listeners[t] ?? []).filter((x) => x !== f);
  }
  emit(t: string) {
    for (const f of this.listeners[t] ?? []) f({ data: "{}" } as MessageEvent);
  }
  close() {}
}

describe("watchJobList", () => {
  let calls: string[];
  const flush = () => vi.advanceTimersByTimeAsync(0);
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSource.all = [];
    calls = [];
    vi.stubGlobal("EventSource", FakeSource);
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ jobs: [job({})] }), { status: 200 });
    });
  });
  afterEach(() => {
    resetAppEvents();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("loads at once, again on each jobList event, and slowly as a backup", async () => {
    const seen: JobListItem[][] = [];
    const w = watchJobList((jobs) => seen.push(jobs));
    await flush();
    expect(calls).toEqual(["/api/jobs"]);
    expect(seen[0][0].command).toBe("npm run dev");
    FakeSource.all[0].emit("jobList");
    await flush();
    expect(calls).toHaveLength(2);
    expect(JOB_LIST_REFRESH_MS).toBeGreaterThanOrEqual(60_000);
    await vi.advanceTimersByTimeAsync(JOB_LIST_REFRESH_MS);
    expect(calls).toHaveLength(3);
    w.stop();
    FakeSource.all[0].emit("jobList");
    await flush();
    expect(calls).toHaveLength(3);
  });
});
