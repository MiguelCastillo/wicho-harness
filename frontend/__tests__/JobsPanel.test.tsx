// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { JobListItem } from "../../shared/api";
import JobsPanel from "../components/work/JobsPanel";
import JobsFilterMenu from "../components/work/JobsFilterMenu";
import { type JobBucket, DEFAULT_JOB_BUCKETS, JOB_BUCKETS, bucketCounts, formatDuration, jobState, matchesBuckets } from "../state/jobList";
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

// Rendered with every bucket checked unless a test asks for another set, so
// every job shows.
const render = (jobs: JobListItem[], onStop?: (j: JobListItem) => Promise<void>, checked: JobBucket[] = JOB_BUCKETS) =>
  renderToStaticMarkup(<JobsPanel jobs={jobs} onStop={onStop} checked={checked} />);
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

  it("puts each state under exactly one bucket", () => {
    const under = (j: JobListItem) => JOB_BUCKETS.filter((b) => matchesBuckets(j, [b]));
    expect(under(job({}))).toEqual(["inProgress"]);
    expect(under(job({ orphaned: true }))).toEqual(["inProgress"]);
    expect(under(job({ status: "lost" }))).toEqual(["inProgress"]);
    expect(under(job({ status: "done", exitCode: 0 }))).toEqual(["done"]);
    expect(under(job({ status: "done", exitCode: 1 }))).toEqual(["failed"]);
    expect(under(job({ status: "done", signal: "SIGKILL" }))).toEqual(["failed"]);
    expect(under(job({ status: "stopped", signal: "SIGTERM" }))).toEqual(["failed"]);
  });

  it("matches a job against a set of checked buckets", () => {
    const done = job({ status: "done", exitCode: 0, endedAt: T0 + 1000 });
    const lost = job({ status: "lost", endedAt: T0 + 1000 });
    // Nothing checked shows nothing; every bucket checked shows everything.
    expect(matchesBuckets(done, [])).toBe(false);
    expect(matchesBuckets(lost, [])).toBe(false);
    expect(matchesBuckets(done, JOB_BUCKETS)).toBe(true);
    expect(matchesBuckets(lost, JOB_BUCKETS)).toBe(true);
    // A job shows when any one checked bucket holds its state.
    expect(matchesBuckets(done, ["done"])).toBe(true);
    expect(matchesBuckets(done, ["inProgress", "failed"])).toBe(false);
    expect(matchesBuckets(lost, ["failed", "inProgress"])).toBe(true);
    // The default is in progress only: lost jobs show, finished ones don't.
    expect(DEFAULT_JOB_BUCKETS).toEqual(["inProgress"]);
    expect(matchesBuckets(lost, DEFAULT_JOB_BUCKETS)).toBe(true);
    expect(matchesBuckets(done, DEFAULT_JOB_BUCKETS)).toBe(false);
  });

  it("counts jobs per bucket, whatever is checked", () => {
    const counts = bucketCounts([
      job({}),
      job({ id: "j2", orphaned: true }),
      job({ id: "j3", status: "lost", endedAt: T0 + 1000 }),
      job({ id: "j4", status: "done", exitCode: 0, endedAt: T0 + 1000 }),
      job({ id: "j5", status: "done", exitCode: 3, endedAt: T0 + 1000 }),
      job({ id: "j6", status: "stopped", signal: "SIGTERM", endedAt: T0 + 1000 }),
    ]);
    expect(counts).toEqual({ inProgress: 3, done: 1, failed: 2 });
  });

  it("formats run times", () => {
    expect(formatDuration(42_000)).toBe("42s");
    expect(formatDuration(303_000)).toBe("5m 03s");
    expect(formatDuration((2 * 60 + 5) * 60_000)).toBe("2h 05m");
    expect(formatDuration((3 * 24 + 4) * 3_600_000)).toBe("3d 4h");
  });
});

describe("JobsPanel", () => {
  it("says there are none when nothing matches, and hints when nothing is checked", () => {
    expect(render([], stop)).toContain("No jobs match.");
    // With no bucket checked the list shows nothing plus one plain hint.
    const none = render([], stop, []);
    expect(none).toContain("Nothing is checked");
    expect(none).not.toContain("No jobs match.");
    // A checked set that simply matches no job says so plainly.
    expect(render([job({ id: "ok", status: "done", exitCode: 0, endedAt: T0 })], stop, ["inProgress"])).toContain("No jobs match.");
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
    for (const label of ["Orphaned", "Done", "Failed", "Stopped"]) expect(html).toContain(`>${label}<`);
    expect(html).not.toContain(">Lost<");
    expect(html).toContain("42s");
    expect(html).toContain("5m 03s · exit 7");
  });

  it("shows a lost job as orphaned, with the same look, but without Stop", async () => {
    // The chip's classes (its color and variant) and its label.
    const chipOf = (html: string) => {
      const m = html.match(/class="([^"]*MuiChip-root[^"]*)"[^>]*>\s*<span[^>]*>([^<]*)</);
      return m && `${m[1]} | ${m[2]}`;
    };
    const orphaned = render([job({ id: "a", orphaned: true })], stop);
    const lost = render([job({ id: "b", status: "lost", endedAt: T0 + 1000 })], stop);
    expect(chipOf(orphaned)).toMatch(/MuiChip-colorWarning.*\| Orphaned$/);
    expect(chipOf(lost)).toBe(chipOf(orphaned));
    expect(lost).toContain("left no word of how it ended");
    expect(lost).not.toContain(">Stop<");
    expect(orphaned).toContain(">Stop<");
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

  it("fills only the attention states' chips and outlines every other", () => {
    // The one convention across the panel's entries (the work panel follows it
    // too): a solid fill only when the state wants attention now.
    const chip = (html: string) => html.match(/class="([^"]*MuiChip-root[^"]*)"/)?.[1] ?? "";
    expect(chip(render([job({ id: "a" })], stop))).toContain("MuiChip-filled"); // Running
    expect(chip(render([job({ id: "b", orphaned: true })], stop))).toContain("MuiChip-filled"); // Orphaned
    for (const html of [
      render([job({ id: "c", status: "done", exitCode: 0, endedAt: T0 })], stop),
      render([job({ id: "d", status: "done", exitCode: 7, endedAt: T0 })], stop),
      render([job({ id: "e", status: "stopped", signal: "SIGTERM", endedAt: T0 })], stop),
    ]) expect(chip(html)).toContain("MuiChip-outlined");
  });

  it("draws every entry action as an outlined button", () => {
    const html = render([job({})], stop);
    // Open chat, Details and Stop, and no borderless button beside them.
    expect(html.match(/MuiButton-outlined/g)?.length).toBe(3);
    expect(html).not.toContain("MuiButton-text");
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
    await act(async () => root.render(<JobsPanel jobs={jobs} onStop={onStop} checked={JOB_BUCKETS} />));
    return root;
  };
  const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);

  // The panel as the sessions panel wires it: the selection lives here, and
  // the filter select above the list drives it (In progress to start).
  function FilterHarness({ jobs }: { jobs: JobListItem[] }) {
    const [checked, setChecked] = useState<JobBucket[]>(DEFAULT_JOB_BUCKETS);
    return (
      <>
        <JobsFilterMenu jobs={jobs} checked={checked} onChange={setChecked} />
        <JobsPanel jobs={jobs} onStop={stop} checked={checked} />
      </>
    );
  }
  // The filter field: a select, so its closed text names the selection.
  const filterField = () => host.querySelector<HTMLElement>('[role="combobox"]')!;
  // The menu draws in a portal on the body, not inside the host.
  const menu = () => document.body.querySelector('[role="listbox"]');
  const row = (label: string) =>
    [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((r) => r.textContent!.includes(label))!;
  // A select opens on a mouse press, not a click.
  const openFilter = async () => {
    await act(async () => {
      filterField().dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    });
  };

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

  it("says under Details that a lost job's process is gone and how it ended is unknown", async () => {
    const root = await mount([job({ status: "lost", endedAt: T0 + 1000 })], stop);
    await act(async () => button("Details")!.click());
    const text = host.textContent!;
    expect(text).toContain("Process now");
    expect(text).toContain("Gone; how it ended is unknown");
    expect(text).toContain("Found gone");
    expect(button("Stop")).toBeUndefined();
    act(() => root.unmount());
  });

  it("keeps Process now out of a running job's details", async () => {
    const root = await mount([job({ orphaned: true })], stop);
    await act(async () => button("Details")!.click());
    expect(host.textContent).not.toContain("Process now");
    expect(button("Stop")).toBeTruthy();
    act(() => root.unmount());
  });

  // One job of each kind, by id.
  const mixed = [
    job({ id: "run" }),
    job({ id: "orph", orphaned: true }),
    job({ id: "lost", status: "lost", endedAt: T0 + 1000 }),
    job({ id: "ok", status: "done", exitCode: 0, endedAt: T0 + 1000 }),
    job({ id: "exit", status: "done", exitCode: 3, endedAt: T0 + 1000 }),
    job({ id: "sig", status: "done", signal: "SIGKILL", endedAt: T0 + 1000 }),
    job({ id: "stop", status: "stopped", signal: "SIGTERM", endedAt: T0 + 1000 }),
  ];
  const shown = () => [...host.querySelectorAll("[data-job]")].map((e) => e.getAttribute("data-job")!.split("/")[1]);

  it("shows only jobs in progress by default, lost ones included", async () => {
    const root = createRoot(host);
    await act(async () => root.render(<FilterHarness jobs={mixed} />));
    // The closed field names the selection; the list follows it.
    expect(filterField().textContent).toBe("In progress");
    expect(shown()).toEqual(["run", "orph", "lost"]);
    act(() => root.unmount());
  });

  it("combines what the checked buckets show, toggling them in the dropdown", async () => {
    const root = createRoot(host);
    await act(async () => root.render(<FilterHarness jobs={mixed} />));
    await openFilter();
    expect(menu()).toBeTruthy();
    // Adding Done adds its jobs to the ones in progress already shown.
    await act(async () => row("Done").click());
    expect(shown()).toEqual(["run", "orph", "lost", "ok"]);
    expect(filterField().textContent).toBe("In progress, Done");
    // The menu stays open, so Failed joins in the same visit.
    expect(menu()).toBeTruthy();
    await act(async () => row("Failed").click());
    expect(shown()).toEqual(["run", "orph", "lost", "ok", "exit", "sig", "stop"]);
    // Every bucket checked reads All; the old All tab is gone with them.
    expect(filterField().textContent).toBe("All");
    act(() => root.unmount());
  });

  it("unchecking the last bucket shows nothing, with a hint", async () => {
    const root = createRoot(host);
    await act(async () => root.render(<FilterHarness jobs={mixed} />));
    await openFilter();
    await act(async () => row("In progress").click());
    expect(shown()).toEqual([]);
    expect(filterField().textContent).toBe("None");
    expect(host.textContent).toContain("Nothing is checked");
    act(() => root.unmount());
  });

  it("says plainly when the checked buckets match no jobs", async () => {
    const root = createRoot(host);
    await act(async () =>
      root.render(<JobsPanel jobs={[job({ id: "ok", status: "done", exitCode: 0, endedAt: T0 })]} onStop={stop} checked={DEFAULT_JOB_BUCKETS} />),
    );
    expect(shown()).toEqual([]);
    expect(host.textContent).toContain("No jobs match.");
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
