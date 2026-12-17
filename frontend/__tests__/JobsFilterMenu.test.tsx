// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { JobListItem } from "../../shared/api";
import JobsFilterMenu, { selectionLabel } from "../components/work/JobsFilterMenu";
import { JOB_BUCKETS, type JobBucket } from "../state/jobList";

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

// Two in progress (one orphaned), one done, two failed (one stopped).
const jobs = [
  job({ id: "a" }),
  job({ id: "b", orphaned: true }),
  job({ id: "c", status: "done", exitCode: 0, endedAt: T0 + 1000 }),
  job({ id: "d", status: "done", exitCode: 3, endedAt: T0 + 1000 }),
  job({ id: "e", status: "stopped", signal: "SIGTERM", endedAt: T0 + 1000 }),
];

describe("selectionLabel", () => {
  it("names the selection: All, None, or the checked labels in bucket order", () => {
    expect(selectionLabel([])).toBe("None");
    expect(selectionLabel(["inProgress"])).toBe("In progress");
    expect(selectionLabel(["failed"])).toBe("Failed");
    expect(selectionLabel([...JOB_BUCKETS])).toBe("All");
    expect(selectionLabel(["inProgress", "done"])).toBe("In progress, Done");
    expect(selectionLabel(["failed", "done"])).toBe("Done, Failed");
  });
});

describe("JobsFilterMenu", () => {
  let host: HTMLDivElement;
  let roots: Root[];
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    roots = [];
  });
  // Every mount is unmounted even when a test fails midway, so no menu
  // portal outlives its test.
  afterEach(() => {
    for (const root of roots) act(() => root.unmount());
    roots = [];
    host.remove();
  });

  // A mounted filter with a checked set and the onChange it reports.
  const mount = async (checked: JobBucket[]) => {
    const onChange = vi.fn();
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(<JobsFilterMenu jobs={jobs} checked={checked} onChange={onChange} />));
    return onChange;
  };
  const field = () => host.querySelector<HTMLElement>('[role="combobox"]')!;
  // A select opens on a mouse press, not a click.
  const open = async () => {
    await act(async () => {
      field().dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    });
  };
  // The menu draws in a portal on the body, not inside the component's host.
  const menu = () => document.body.querySelector('[role="listbox"]');
  const rows = () => [...document.body.querySelectorAll<HTMLElement>('[role="option"]')];
  const rowOf = (label: string) => rows().find((r) => r.textContent!.includes(label))!;

  it("is a select naming the selection, whatever it is", async () => {
    await mount(["inProgress", "done"]);
    expect(field().textContent).toBe("In progress, Done");
    expect(field().getAttribute("aria-label")).toBe("Filter jobs");
    expect(field().getAttribute("aria-expanded")).toBe("false");
  });

  it("reads None when nothing is checked, and All when everything is", async () => {
    await mount([]);
    expect(field().textContent).toBe("None");
    act(() => roots.pop()!.unmount());
    await mount([...JOB_BUCKETS]);
    expect(field().textContent).toBe("All");
  });

  it("opens with one row per bucket, each with its job count from the full list", async () => {
    await mount(["inProgress"]);
    await open();
    expect(menu()).toBeTruthy();
    expect(field().getAttribute("aria-expanded")).toBe("true");
    expect(rows().length).toBe(3);
    expect(rowOf("In progress").textContent).toBe("In progress2");
    expect(rowOf("Done").textContent).toBe("Done1");
    expect(rowOf("Failed").textContent).toBe("Failed2");
    expect(rowOf("In progress").getAttribute("aria-selected")).toBe("true");
    expect(rowOf("Done").getAttribute("aria-selected")).toBe("false");
  });

  it("toggles a bucket on and off from its row, in bucket order, and stays open", async () => {
    const onChange = await mount(["failed"]);
    await open();
    await act(async () => rowOf("In progress").click());
    // Bucket order, not the order they were picked in.
    expect(onChange).toHaveBeenLastCalledWith(["inProgress", "failed"]);
    expect(menu()).toBeTruthy();
    await act(async () => rowOf("Failed").click());
    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(menu()).toBeTruthy();
  });

  it("closes on a click outside", async () => {
    await mount(["inProgress"]);
    await open();
    expect(menu()).toBeTruthy();
    const backdrop = document.body.querySelector<HTMLElement>(".MuiBackdrop-root")!;
    await act(async () => backdrop.click());
    await act(async () => new Promise((r) => setTimeout(r, 500)));
    expect(menu()).toBeNull();
  });
});
