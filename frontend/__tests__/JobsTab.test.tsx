// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { BackgroundJob } from "../../shared/types/index.ts";
import { ThemeProvider } from "@mui/material";
import JobsTab from "../components/work/JobsTab";
import { CODE_FONT, theme } from "../lib/theme";
import {
  failedEnd,
  isFailedJob,
  jobDetailGroups,
  jobMark,
  jobRowLine,
  jobsTabLabel,
  runningJobs,
  startedShort,
  unseenFailures,
} from "../state/jobsTab";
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
    // The details' State line only where the row doesn't already say it.
    const state = (j: BackgroundJob) => jobDetailGroups(j).flatMap((g) => g.lines).find((d) => d.label === "State")?.value;
    expect(state(job({}))).toBeUndefined();
    expect(state(job({ status: "done", exitCode: 2, endedAt: T0 }))).toBeUndefined();
    expect(state(job({ status: "done", signal: "SIGKILL", endedAt: T0 }))).toBeUndefined();
    expect(state(job({ status: "lost", endedAt: T0 }))).toMatch(/^Lost/);
    expect(state(job({ status: "stopped", endedAt: T0 }))).toBe("Stopped on request");
    expect(state(job({ status: "done", exitCode: 0, endedAt: T0 }))).toBe("Exited with code 0");
  });

  it("shows a red count of failures not seen, alongside the running count", () => {
    const failedA = job({ id: "a", status: "done", exitCode: 1, endedAt: 1 });
    expect(render([failedA])).toContain("1 failed");
    expect(render([failedA])).not.toContain("running");
    expect(render([failedA])).not.toMatch(/>Jobs?</);
    const html = render([job({ id: "r" }), failedA, job({ id: "b", status: "lost", endedAt: 1 })]);
    expect(html).toMatch(/>Job</);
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

  it("says one job in the singular, with no count or spinner", () => {
    const html = render([job({})]);
    expect(html).toMatch(/>Job</);
    expect(html).not.toContain("running");
    expect(html).not.toContain('role="progressbar"');
    expect(html).toContain('role="status"');
    expect(html).toContain("data-jobs-tab");
  });

  it("counts only the running jobs", () => {
    const jobs = [job({ id: "a" }), job({ id: "b", status: "done", exitCode: 0, endedAt: 1 }), job({ id: "c" }), job({ id: "d" })];
    expect(runningJobs(jobs).map((j) => j.id)).toEqual(["a", "c", "d"]);
    expect(jobsTabLabel(jobs)).toBe("Jobs");
    expect(render(jobs)).toMatch(/>Jobs</);
    expect(jobsTabLabel([jobs[1]])).toBeNull();
  });

  it("starts closed: no list until tapped", () => {
    const html = render([job({})]);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('role="list"');
  });

  it("leaves out of the details what the row shows or isn't recorded", () => {
    const labels = (j: BackgroundJob) => jobDetailGroups(j).map((g) => [g.title, g.lines.map((d) => d.label)]);
    // Running: the row has the mark, start and run time, so only Where is left.
    expect(labels(job({}))).toEqual([["Where", ["cwd", "Job id"]]]);
    // Failed: the row has "exit 2"; the end time isn't on the row.
    expect(labels(job({ status: "done", exitCode: 2, endedAt: T0 + 5000 }))).toEqual([
      ["Status", ["Ended"]],
      ["Where", ["cwd", "Job id"]],
    ]);
    // Lost: the row says only "lost", so the sentence saying what that means stays.
    const lost = job({ status: "lost", endedAt: T0 + 65_000, process: { pid: 4321, pgid: 4321, osStartTime: null } });
    expect(labels(lost)).toEqual([
      ["Status", ["State", "Ended"]],
      ["Where", ["cwd", "Job id", "Process"]],
    ]);
    const groups = jobDetailGroups(lost);
    expect(groups[0].lines[0].failed).toBe(true);
    expect(groups[1].lines).toContainEqual({ label: "Process", value: "pid 4321", mono: true });
    expect(groups[1].lines.every((d) => d.mono)).toBe(true);
    for (const l of groups.flatMap((g) => g.lines)) expect(["Started", "Running for", "Ran for"]).not.toContain(l.label);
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

  // Under the app's theme, as on the page, so the text roles draw their own font and grey.
  const show = async (jobs: BackgroundJob[], onStop?: (j: BackgroundJob) => Promise<unknown>) =>
    act(async () =>
      root.render(
        <ThemeProvider theme={theme} noSsr>
          <JobsTab chatId={CHAT} jobs={jobs} onStop={onStop} />
        </ThemeProvider>,
      ),
    );
  const tab = () => [...host.querySelectorAll("button")].find((b) => b.hasAttribute("aria-expanded"))!;
  const redCount = () => host.querySelector("[data-failed]")?.textContent ?? null;
  // A fresh page with the same browser storage, as after a reload.
  const reload = async (jobs: BackgroundJob[]) => {
    act(() => root.unmount());
    root = createRoot(host);
    await show(jobs);
  };
  const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);
  const listed = () => [...host.querySelectorAll("[data-job]")].map((e) => e.getAttribute("data-job"));
  const line = (id: string) => host.querySelector(`[data-job="${id}"] [role="button"][aria-expanded]`) as HTMLElement;
  const stopOf = (id: string) =>
    [...host.querySelectorAll(`[data-job="${id}"] button`)].find((b) => b.textContent === "Stop") as HTMLButtonElement;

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
    expect(tab().textContent).toContain("Job");
    await show([{ ...two[0], status: "stopped", signal: "SIGTERM", endedAt: T0 + 2000 }]);
    expect(host.innerHTML).toBe("");
    // A job started later finds the list closed.
    await show([job({ id: "c" })]);
    expect(tab().getAttribute("aria-expanded")).toBe("false");
    expect(listed()).toEqual([]);
  });

  it("shows the full command and details when a line is tapped", async () => {
    vi.useFakeTimers({ now: T0, toFake: ["Date", "setInterval", "clearInterval"] });
    await show([{ ...two[0], process: { pid: 4321, pgid: 4321, osStartTime: null } }]);
    await act(async () => tab().click());
    expect(host.textContent).not.toContain("pid 4321");
    await act(async () => line("a").click());
    expect(line("a").getAttribute("aria-expanded")).toBe("true");
    const details = document.getElementById(line("a").getAttribute("aria-controls")!)!;
    const group = (title: string) => details.querySelector(`[data-group="${title}"]`)!;
    // A running job's state, start and run time are on its row, so only Where shows.
    expect([...details.querySelectorAll("[data-group]")].map((g) => g.getAttribute("data-group"))).toEqual(["Where"]);
    // No headings drawn: the labels carry the meaning.
    expect(details.querySelector('[role="heading"]')).toBeNull();
    expect(group("Where").textContent!.startsWith("cwd")).toBe(true);
    for (const part of ["Started", "Running for", "1m 05s"]) expect(details.textContent).not.toContain(part);
    for (const part of ["cwd", "/proj", "Job id", "Process", "pid 4321"]) expect(group("Where").textContent).toContain(part);
    // Ids and the path as code (the shared monospace) inside grey details.
    const probe = document.createElement("span");
    probe.style.fontFamily = CODE_FONT;
    for (const dd of group("Where").querySelectorAll("dd")) {
      expect(getComputedStyle(dd.querySelector("code")!).fontFamily).toBe(probe.style.fontFamily);
    }
    for (const dt of group("Where").querySelectorAll("dt")) expect(dt.querySelector(".MuiTypography-cardDetail")).not.toBeNull();
    await act(async () => line("a").click());
    expect(line("a").getAttribute("aria-expanded")).toBe("false");
  });

  it("shows a failed job's end time and place, not what its row already says", async () => {
    const failed = { ...two[0], status: "done" as const, exitCode: 2, endedAt: T0 + 5000, cwd: "/Users/me/Projects/app" };
    await show([failed]);
    await act(async () => tab().click());
    await act(async () => line("a").click());
    const group = (title: string) => host.querySelector(`[data-job="a"] [data-group="${title}"]`)!;
    expect(group("Status").textContent).toContain("Ended");
    for (const part of ["Exited with code 2", "Started", "Ran for"]) expect(group("Status").textContent).not.toContain(part);
    for (const part of ["cwd", "/Users/me/Projects/app", "Job id"]) expect(group("Where").textContent).toContain(part);
    // The long path may break after each slash.
    expect(group("Where").querySelectorAll("dd wbr").length).toBe(4);
  });

  it("wraps the row's own command when opened, showing it once, and cuts it again when closed", async () => {
    const full = "npm run dev -- --port 5160\n  --host 0.0.0.0";
    const shown = () => host.querySelector('[data-job="a"]')!.textContent!.split(full).length - 1;
    const command = () => host.querySelector('[data-job="a"] [data-command]')!;
    // The card main line the command sits in; it holds the command as code.
    const mainLine = () => command().querySelector(".MuiTypography-cardMain")!;
    await show([two[0]]);
    await act(async () => tab().click());
    expect(mainLine().querySelector("code")!.textContent).toBe(full);
    expect(getComputedStyle(mainLine()).whiteSpace).toBe("nowrap");
    expect(getComputedStyle(mainLine()).textOverflow).toBe("ellipsis");
    await act(async () => line("a").click());
    expect(shown()).toBe(1);
    expect(getComputedStyle(mainLine()).whiteSpace).not.toBe("nowrap");
    expect(getComputedStyle(command()).whiteSpace).toBe("pre-wrap");
    expect(getComputedStyle(command()).userSelect).toBe("text");
    await act(async () => line("a").click());
    expect(shown()).toBe(1);
    expect(getComputedStyle(mainLine()).whiteSpace).toBe("nowrap");
  });

  it("draws a faint line between jobs, none above the first or after the last", async () => {
    await show([...two, job({ id: "c", command: "make watch" })]);
    await act(async () => tab().click());
    const items = [...host.querySelectorAll('[role="listitem"]')].map((e) => getComputedStyle(e));
    expect(items.map((s) => s.borderTopStyle)).toEqual(["none", "solid", "solid"]);
    expect(items[1].borderTopWidth).toBe("1px");
    expect(items.map((s) => s.borderBottomStyle)).toEqual(["none", "none", "none"]);
  });

  it("stops a job through the given stop", async () => {
    const onStop = vi.fn(async () => ({ job: null }));
    await show(two, onStop);
    await act(async () => tab().click());
    await act(async () => stopOf("b").click());
    expect(onStop).toHaveBeenCalledWith(expect.objectContaining({ id: "b" }));
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows a refusal's reason on that job's line", async () => {
    const onStop = vi.fn(async () => {
      throw new Error("It runs on another wicho server.");
    });
    await show(two, onStop);
    await act(async () => tab().click());
    await act(async () => stopOf("a").click());
    expect(host.querySelector('[data-job="a"] [role="alert"]')?.textContent).toBe("It runs on another wicho server.");
    expect(host.querySelector('[data-job="b"] [role="alert"]')).toBeNull();
    expect(button("Stop")!.disabled).toBe(false);
  });

  const failedB = { ...two[1], status: "done" as const, exitCode: 2, endedAt: T0 + 1000 };

  it("keeps a failure red until one tap, which lists it with how it ended", async () => {
    await show([failedB]);
    expect(redCount()).toBe("1 failed");
    expect(tab().textContent).toBe("1 failed");
    await act(async () => tab().click());
    expect(redCount()).toBeNull();
    expect(listed()).toEqual(["b"]);
    expect(host.querySelector('[data-job="b"]')!.textContent).toContain("exit 2");
    expect(button("Stop")).toBeUndefined();
    await act(async () => line("b").click());
    // Opened, it adds its end time; "exit 2" stays on the row, not repeated below.
    expect(host.querySelector('[data-job="b"]')!.textContent).toContain("Ended");
    expect(host.querySelector('[data-job="b"]')!.textContent).not.toContain("Exited with code 2");
    // Closing it lets the seen failure go; with nothing running the tab goes too.
    await act(async () => tab().click());
    expect(host.innerHTML).toBe("");
  });

  it("shows the red count next to the running count, and the tap clears only the red", async () => {
    await show([two[0], failedB]);
    expect(tab().textContent).toContain("Job");
    expect(redCount()).toBe("1 failed");
    await act(async () => tab().click());
    expect(redCount()).toBeNull();
    expect(listed()).toEqual(["a", "b"]);
    await act(async () => tab().click());
    expect(listed()).toEqual([]);
    expect(tab().textContent).toBe("Job");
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

  it("marks only failed rows, keeping the mark column only while a failure is listed", async () => {
    await show([two[0], failedB, { ...failedB, id: "c", status: "lost" as const, exitCode: null }]);
    await act(async () => tab().click());
    const mark = (id: string) => host.querySelector(`[data-job="${id}"] [data-mark]`);
    // A running row holds the column's empty space so the commands line up.
    expect(mark("a")!.getAttribute("data-mark")).toBe("");
    expect(mark("a")!.childElementCount).toBe(0);
    for (const id of ["b", "c"]) {
      expect(mark(id)!.getAttribute("data-mark")).toBe("failed");
      expect(mark(id)!.getAttribute("aria-label")).toBe("Failed");
      expect(mark(id)!.querySelector("svg")).not.toBeNull();
    }
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    // The red end stays on the failed row.
    expect(host.querySelector('[data-job="b"]')!.textContent).toContain("exit 2");
    expect(jobMark(two[0])).toBeNull();
    expect(jobMark(job({ status: "stopped", signal: "SIGTERM", endedAt: 1 }))).toBeNull();
    expect(jobMark(job({ status: "done", exitCode: 0, endedAt: 1 }))).toBeNull();
  });

  it("draws no mark column and no spinner when only running jobs are listed", async () => {
    await show(two);
    await act(async () => tab().click());
    expect(host.querySelector("[data-mark]")).toBeNull();
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
  });

  it("shows the folder's last part, start time and run time on a grey second line, counting up while running", async () => {
    vi.useFakeTimers({ now: T0, toFake: ["Date", "setInterval", "clearInterval"] });
    const started = startedShort(T0 - 65_000, T0);
    const running = { ...two[0], cwd: "/Users/me/Projects/app" };
    await show([running, { ...failedB, cwd: "/srv/api/" }]);
    await act(async () => tab().click());
    const rowLine = (id: string) => host.querySelector(`[data-job="${id}"] [data-row-line]`)!.textContent;
    expect(rowLine("a")).toBe(`app · ${started} · 1m 05s`);
    expect(rowLine("b")).toBe(`api · ${startedShort(T0, T0)} · 1s`);
    await act(async () => vi.advanceTimersByTime(3000));
    expect(rowLine("a")).toBe(`app · ${started} · 1m 08s`);
    // An ended job's time stays put.
    expect(rowLine("b")).toBe(`api · ${startedShort(T0, T0)} · 1s`);
    // Grey, and still there with the job opened.
    const rowDetail = host.querySelector('[data-job="a"] [data-row-line] .MuiTypography-cardDetail')!;
    expect(getComputedStyle(rowDetail).whiteSpace).toBe("nowrap");
    await act(async () => line("a").click());
    expect(rowLine("a")).toBe(`app · ${started} · 1m 08s`);
  });

  it("writes the start time alone on the same day and with the date on another", () => {
    expect(startedShort(T0, T0 + 60_000)).toBe(new Date(T0).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
    const dayBefore = T0 - 86_400_000;
    expect(startedShort(dayBefore, T0)).toBe(
      new Date(dayBefore).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    );
    expect(jobRowLine(job({ cwd: "/a/b/proj", status: "done", exitCode: 0, endedAt: T0 + 5000 }), T0 + 99_000)).toBe(
      `proj · ${startedShort(T0, T0 + 99_000)} · 5s`,
    );
  });

  it("offers no Stop without a stop to call", async () => {
    await show(two);
    await act(async () => tab().click());
    expect(button("Stop")).toBeUndefined();
  });
});
