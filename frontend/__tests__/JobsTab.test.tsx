// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { BackgroundJob } from "../../shared/types/index.ts";
import JobsTab from "../components/work/JobsTab";
import { failedEnd, isFailedJob, jobDetailLines, jobsTabLabel, runningJobs, unseenFailures } from "../state/jobsTab";
import { loadSeenFailures, saveSeenFailures, withSeen } from "../state/seenJobFailures";

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

const job = (over: Partial<BackgroundJob>): BackgroundJob => ({
  id: "j1",
  command: "npm run dev",
  cwd: "/proj",
  status: "running",
  exitCode: null,
  signal: null,
  startedAt: T0,
  endedAt: null,
  owner: { serverId: "srv", pid: 1 },
  ...over,
});

const CHAT = "chat-1";
const render = (jobs: BackgroundJob[]) => renderToStaticMarkup(<JobsTab chatId={CHAT} jobs={jobs} />);

beforeEach(() => localStorage.clear());

describe("jobs tab", () => {
  it("draws nothing without a running or failed job, so the box looks unchanged", () => {
    expect(render([])).toBe("");
    expect(
      render([
        job({ id: "a", status: "done", exitCode: 0, endedAt: 1 }),
        job({ id: "c", status: "stopped", signal: "SIGTERM", endedAt: 1 }),
      ]),
    ).toBe("");
  });

  it("counts a nonzero exit, a signal and a lost job as failed, never a stop on request", () => {
    expect(isFailedJob(job({ status: "done", exitCode: 2, endedAt: 1 }))).toBe(true);
    expect(isFailedJob(job({ status: "done", signal: "SIGKILL", endedAt: 1 }))).toBe(true);
    expect(isFailedJob(job({ status: "lost", endedAt: 1 }))).toBe(true);
    expect(isFailedJob(job({ status: "done", exitCode: 0, endedAt: 1 }))).toBe(false);
    expect(isFailedJob(job({ status: "stopped", signal: "SIGTERM", endedAt: 1 }))).toBe(false);
    expect(isFailedJob(job({ status: "stopped", signal: "SIGKILL", exitCode: 137, endedAt: 1 }))).toBe(false);
    expect(isFailedJob(job({}))).toBe(false);
  });

  it("says how a failed job ended", () => {
    expect(failedEnd(job({ status: "done", exitCode: 2, endedAt: 1 }))).toBe("exit 2");
    expect(failedEnd(job({ status: "done", signal: "SIGKILL", endedAt: 1 }))).toBe("SIGKILL");
    expect(failedEnd(job({ status: "lost", endedAt: 1 }))).toBe("lost");
    expect(jobDetailLines(job({ status: "done", exitCode: 2, endedAt: T0 }))).toContainEqual(["How", "Exited with code 2"]);
    expect(jobDetailLines(job({ status: "lost", endedAt: T0 })).map(([l]) => l)).toEqual(["Job id", "Folder", "Started", "Ended", "How"]);
  });

  it("shows a red count of failures not seen, alongside the running count", () => {
    const failedA = job({ id: "a", status: "done", exitCode: 1, endedAt: 1 });
    expect(render([failedA])).toContain("1 failed");
    expect(render([failedA])).not.toContain("running");
    const html = render([job({ id: "r" }), failedA, job({ id: "b", status: "lost", endedAt: 1 })]);
    expect(html).toContain("1 job running");
    expect(html).toContain("2 failed");
    expect(html).toContain("data-failed");
  });

  it("counts only the failures this browser hasn't seen for this chat", () => {
    const failed = [job({ id: "a", status: "done", exitCode: 1, endedAt: 1 }), job({ id: "b", status: "lost", endedAt: 1 })];
    saveSeenFailures(CHAT, ["a"]);
    saveSeenFailures("other-chat", ["b"]);
    expect(unseenFailures(failed, loadSeenFailures(CHAT)).map((j) => j.id)).toEqual(["b"]);
    expect(render(failed)).toContain("1 failed");
    saveSeenFailures(CHAT, ["a", "b"]);
    expect(render(failed)).toBe("");
  });

  it("keeps seen failures for the newest chats only, and drops a chat with none", () => {
    let seen = {};
    for (let i = 0; i < 4; i++) seen = withSeen(seen, `c${i}`, ["x"], 3);
    expect(Object.keys(seen)).toEqual(["c1", "c2", "c3"]);
    expect(Object.keys(withSeen(seen, "c2", []))).toEqual(["c1", "c3"]);
    localStorage.setItem("wicho:seenJobFailures", "not json");
    expect(loadSeenFailures(CHAT).size).toBe(0);
  });

  it("says one job in the singular", () => {
    const html = render([job({})]);
    expect(html).toContain("1 job running");
    expect(html).toContain('role="status"');
    expect(html).toContain("data-jobs-tab");
  });

  it("counts only the running jobs", () => {
    const jobs = [job({ id: "a" }), job({ id: "b", status: "done", exitCode: 0, endedAt: 1 }), job({ id: "c" }), job({ id: "d" })];
    expect(runningJobs(jobs).map((j) => j.id)).toEqual(["a", "c", "d"]);
    expect(jobsTabLabel(jobs)).toBe("3 jobs running");
    expect(render(jobs)).toContain("3 jobs running");
  });

  it("starts closed: no list until tapped", () => {
    const html = render([job({})]);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('role="list"');
  });

  it("lists a job's id, folder, start and pid, leaving out what isn't recorded", () => {
    const labels = (j: BackgroundJob) => jobDetailLines(j).map(([l]) => l);
    expect(labels(job({}))).toEqual(["Job id", "Folder", "Started"]);
    expect(jobDetailLines(job({ process: { pid: 4321, pgid: 4321, osStartTime: null } }))).toContainEqual(["Process", "pid 4321"]);
  });
});

describe("jobs tab (in the page)", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  const show = async (jobs: BackgroundJob[], onStop?: (j: BackgroundJob) => Promise<unknown>) =>
    act(async () => root.render(<JobsTab chatId={CHAT} jobs={jobs} onStop={onStop} />));
  const tab = () => [...host.querySelectorAll("button")].find((b) => /jobs? running|failed/.test(b.textContent ?? ""))!;
  const redCount = () => host.querySelector("[data-failed]")?.textContent ?? null;
  // A fresh page with the same browser storage, as after a reload.
  const reload = async (jobs: BackgroundJob[]) => {
    act(() => root.unmount());
    root = createRoot(host);
    await show(jobs);
  };
  const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);
  const listed = () => [...host.querySelectorAll("[data-job]")].map((e) => e.getAttribute("data-job"));
  const line = (id: string) => host.querySelector(`[data-job="${id}"] button[aria-expanded]`) as HTMLButtonElement;

  const two = [
    job({ id: "a", command: "npm run dev -- --port 5160\n  --host 0.0.0.0", startedAt: T0 - 65_000 }),
    job({ id: "b", command: "sleep 600" }),
  ];

  it("opens the list on a tap and closes it on the next", async () => {
    await show(two);
    expect(listed()).toEqual([]);
    await act(async () => tab().click());
    expect(tab().getAttribute("aria-expanded")).toBe("true");
    expect(listed()).toEqual(["a", "b"]);
    await act(async () => tab().click());
    expect(tab().getAttribute("aria-expanded")).toBe("false");
    expect(listed()).toEqual([]);
  });

  it("shows each job's run time, counting up while open", async () => {
    vi.useFakeTimers({ now: T0, toFake: ["Date", "setInterval", "clearInterval"] });
    await show(two);
    await act(async () => tab().click());
    expect(host.querySelector('[data-job="a"]')!.textContent).toContain("1m 05s");
    expect(host.querySelector('[data-job="b"]')!.textContent).toContain("0s");
    await act(async () => vi.advanceTimersByTime(3000));
    expect(host.querySelector('[data-job="b"]')!.textContent).toContain("3s");
  });

  it("drops an ended job from the list, and closes the list when none runs", async () => {
    await show(two);
    await act(async () => tab().click());
    await show([two[0], { ...two[1], status: "done", exitCode: 0, endedAt: T0 + 1000 }]);
    expect(listed()).toEqual(["a"]);
    expect(tab().textContent).toContain("1 job running");
    await show([{ ...two[0], status: "stopped", signal: "SIGTERM", endedAt: T0 + 2000 }]);
    expect(host.innerHTML).toBe("");
    // A job started later finds the list closed.
    await show([job({ id: "c" })]);
    expect(tab().getAttribute("aria-expanded")).toBe("false");
    expect(listed()).toEqual([]);
  });

  it("shows the full command and details when a line is tapped", async () => {
    await show([{ ...two[0], process: { pid: 4321, pgid: 4321, osStartTime: null } }]);
    await act(async () => tab().click());
    expect(host.textContent).not.toContain("pid 4321");
    await act(async () => line("a").click());
    expect(line("a").getAttribute("aria-expanded")).toBe("true");
    const details = document.getElementById(line("a").getAttribute("aria-controls")!)!;
    expect(details.textContent).toContain("npm run dev -- --port 5160\n  --host 0.0.0.0");
    for (const part of ["Job id", "a", "Folder", "/proj", "Started", "pid 4321"]) expect(details.textContent).toContain(part);
    await act(async () => line("a").click());
    expect(line("a").getAttribute("aria-expanded")).toBe("false");
  });

  it("stops a job through the given stop", async () => {
    const onStop = vi.fn(async () => ({ job: null }));
    await show(two, onStop);
    await act(async () => tab().click());
    const stops = [...host.querySelectorAll('[data-job="b"] button')].filter((b) => b.textContent === "Stop");
    await act(async () => (stops[0] as HTMLButtonElement).click());
    expect(onStop).toHaveBeenCalledWith(expect.objectContaining({ id: "b" }));
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows a refusal's reason on that job's line", async () => {
    const onStop = vi.fn(async () => {
      throw new Error("It runs on another wicho server.");
    });
    await show(two, onStop);
    await act(async () => tab().click());
    await act(async () => (host.querySelector('[data-job="a"]')!.querySelectorAll("button")[1] as HTMLButtonElement).click());
    expect(host.querySelector('[data-job="a"] [role="alert"]')?.textContent).toBe("It runs on another wicho server.");
    expect(host.querySelector('[data-job="b"] [role="alert"]')).toBeNull();
    expect(button("Stop")!.disabled).toBe(false);
  });

  const failedB = { ...two[1], status: "done" as const, exitCode: 2, endedAt: T0 + 1000 };

  it("keeps a failure red until one tap, which lists it with how it ended", async () => {
    await show([failedB]);
    expect(redCount()).toBe("1 failed");
    expect(tab().textContent).not.toContain("running");
    await act(async () => tab().click());
    expect(redCount()).toBeNull();
    expect(listed()).toEqual(["b"]);
    expect(host.querySelector('[data-job="b"]')!.textContent).toContain("exit 2");
    expect(button("Stop")).toBeUndefined();
    await act(async () => line("b").click());
    expect(host.querySelector('[data-job="b"]')!.textContent).toContain("Exited with code 2");
    // Closing it lets the seen failure go; with nothing running the tab goes too.
    await act(async () => tab().click());
    expect(host.innerHTML).toBe("");
  });

  it("shows the red count next to the running count, and the tap clears only the red", async () => {
    await show([two[0], failedB]);
    expect(tab().textContent).toContain("1 job running");
    expect(redCount()).toBe("1 failed");
    await act(async () => tab().click());
    expect(redCount()).toBeNull();
    expect(listed()).toEqual(["a", "b"]);
    await act(async () => tab().click());
    expect(listed()).toEqual([]);
    expect(tab().textContent).toBe("1 job running");
  });

  it("doesn't bring a seen failure back after a reload", async () => {
    await show([failedB, { ...two[0], id: "c", status: "lost", endedAt: T0 }]);
    expect(redCount()).toBe("2 failed");
    await reload([failedB, { ...two[0], id: "c", status: "lost", endedAt: T0 }]);
    expect(redCount()).toBe("2 failed");
    await act(async () => tab().click());
    await reload([failedB, { ...two[0], id: "c", status: "lost", endedAt: T0 }]);
    expect(host.innerHTML).toBe("");
    // A new failure after that still shows.
    await reload([failedB, { ...two[0], id: "c", status: "lost", endedAt: T0 }, { ...failedB, id: "d", signal: "SIGKILL", exitCode: null }]);
    expect(redCount()).toBe("1 failed");
  });

  it("adds a job that fails while the list is open, red until the next tap", async () => {
    await show(two);
    await act(async () => tab().click());
    await show([two[0], failedB]);
    expect(listed()).toEqual(["a", "b"]);
    expect(redCount()).toBe("1 failed");
    await act(async () => tab().click());
    expect(redCount()).toBeNull();
    expect(listed()).toEqual([]);
    await reload([two[0], failedB]);
    expect(redCount()).toBeNull();
  });

  it("doesn't count a job the user stopped as failed", async () => {
    await show(two);
    await act(async () => tab().click());
    await show([two[0], { ...two[1], status: "stopped", signal: "SIGTERM", endedAt: T0 + 1000 }]);
    expect(redCount()).toBeNull();
    expect(listed()).toEqual(["a"]);
    await show([{ ...two[0], status: "stopped", signal: "SIGKILL", exitCode: 137, endedAt: T0 + 2000 }]);
    expect(host.innerHTML).toBe("");
  });

  it("offers no Stop without a stop to call", async () => {
    await show(two);
    await act(async () => tab().click());
    expect(button("Stop")).toBeUndefined();
  });
});
