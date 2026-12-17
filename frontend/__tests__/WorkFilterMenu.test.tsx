// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { WorkEntry } from "../../shared/api";
import WorkFilterMenu, { selectionLabel } from "../components/work/WorkFilterMenu";

const entry = (over: Partial<WorkEntry>): WorkEntry => ({
  kind: "worktree",
  name: "w",
  branch: "llama/w",
  folder: "/tmp/w",
  uncommitted: 0,
  unmerged: 1,
  files: [],
  filesTotal: 0,
  lastCommitSubject: "Do it",
  lastCommitTime: null,
  merged: false,
  purpose: "Make the thing",
  source: "abc123",
  ...over,
});

// One entry in each state the panel knows, in an order the registry doesn't
// list them in, so bucket order comes from the registry, not the entries.
const entries = [
  entry({ merged: true, name: "m" }), // Merged
  entry({ kind: "loose", folder: "/tmp/l", name: "l" }), // Has uncommitted files
  entry({ kind: "branch", name: "b" }), // Needs a decision
  entry({ name: "f" }), // Finished and committed
];

describe("selectionLabel", () => {
  it("names the selection: All, None, or the checked labels in bucket order", () => {
    const all = ["Needs a decision", "Has uncommitted files", "Finished and committed", "Merged"];
    expect(selectionLabel(entries, [])).toBe("None");
    expect(selectionLabel(entries, ["Merged"])).toBe("Merged");
    expect(selectionLabel(entries, all)).toBe("All");
    // Bucket order (registry), not the order they were checked in.
    expect(selectionLabel(entries, ["Finished and committed", "Needs a decision"])).toBe("Needs a decision, Finished and committed");
  });

  it("names All against the buckets the entries sit in, not a fixed list", () => {
    // Only one bucket exists here, so checking it is everything.
    const only = [entry({ merged: true })];
    expect(selectionLabel(only, ["Merged"])).toBe("All");
    expect(selectionLabel(only, ["Finished and committed"])).toBe("");
  });
});

describe("WorkFilterMenu", () => {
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
  const mount = async (checked: string[]) => {
    const onChange = vi.fn();
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(<WorkFilterMenu entries={entries} checked={checked} onChange={onChange} />));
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
    await mount(["Needs a decision", "Finished and committed"]);
    expect(field().textContent).toBe("Needs a decision, Finished and committed");
    expect(field().getAttribute("aria-label")).toBe("Filter work");
    expect(field().getAttribute("aria-expanded")).toBe("false");
  });

  it("opens with one row per bucket the entries sit in, each with its count", async () => {
    await mount(["Needs a decision"]);
    await open();
    expect(menu()).toBeTruthy();
    expect(field().getAttribute("aria-expanded")).toBe("true");
    // Derived from the entries: the four known states, in registry order.
    expect(rows().map((r) => r.textContent)).toEqual([
      "Needs a decision1",
      "Has uncommitted files1",
      "Finished and committed1",
      "Merged1",
    ]);
    expect(rowOf("Needs a decision").getAttribute("aria-selected")).toBe("true");
    expect(rowOf("Merged").getAttribute("aria-selected")).toBe("false");
  });

  it("draws only the buckets that exist, so a new kind of entry adds a row by itself", async () => {
    const only = [entry({ merged: true }), entry({ merged: true, name: "m2", folder: "/tmp/m2" })];
    const onChange = vi.fn();
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(<WorkFilterMenu entries={only} checked={["Merged"]} onChange={onChange} />));
    await open();
    expect(rows().length).toBe(1);
    expect(rowOf("Merged").textContent).toBe("Merged2");
    expect(field().textContent).toBe("All");
  });

  it("toggles a bucket on and off from its row, in bucket order, and stays open", async () => {
    const onChange = await mount(["Merged"]);
    await open();
    await act(async () => rowOf("Needs a decision").click());
    // Bucket order, not the order they were picked in.
    expect(onChange).toHaveBeenLastCalledWith(["Needs a decision", "Merged"]);
    expect(menu()).toBeTruthy();
    // The field is controlled and the mock keeps checked at ["Merged"], so
    // unchecking Merged reports an empty set (as JobsFilterMenu's test does).
    await act(async () => rowOf("Merged").click());
    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(menu()).toBeTruthy();
  });

  it("closes on a click outside", async () => {
    await mount(["Merged"]);
    await open();
    expect(menu()).toBeTruthy();
    const backdrop = document.body.querySelector<HTMLElement>(".MuiBackdrop-root")!;
    await act(async () => backdrop.click());
    await act(async () => new Promise((r) => setTimeout(r, 500)));
    expect(menu()).toBeNull();
  });
});