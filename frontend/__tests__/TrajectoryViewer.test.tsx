// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material";
import TrajectoryViewer, { TRAJECTORY_HASH, trajectoryChatHash, trajectoryRoute } from "../components/trajectory/TrajectoryViewer";
import type { TrajectoryDetail } from "../../shared/api";
import type { Trajectory } from "../../shared/sessions/trajectory";

// The trajectory view's page tests: the same shape as the wire viewer's — a
// jsdom mount with fetch stubbed to the fixture the test answers with. No
// program, no network, no real session files.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  vi.unstubAllGlobals();
});

// ---- fixtures ---------------------------------------------------------------

// A plan chat: one message, a model round with a failed tool call and a plain
// one, a done step's end marker, and a message outside any step.
const planTrajectory: Trajectory = {
  events: [
    { kind: "user", index: 0, stepId: "s1", text: "Do the thing" },
    { kind: "model", index: 1, stepId: "s1", text: "I'll grep first.", model: "qwen", timeMs: 1500, outputTokens: 42, stopReason: "tool_use" },
    { kind: "tool", index: 1, stepId: "s1", callId: "call_1", name: "grep", arguments: '{"pattern":"TODO"}', result: "Error: no such file", ok: false, timeMs: 300, resultIndex: 2, started: true },
    { kind: "model", index: 3, stepId: "s1", text: "Done." },
    { kind: "marker", marker: "stepEnd", index: 3, stepId: "s1", status: "done" },
    { kind: "user", index: 4, text: "Thanks" },
    { kind: "model", index: 5, stepId: "s2", text: "Working on it." },
  ],
  groups: [
    {
      plan: "current",
      stepId: "s1",
      text: "Make the change",
      status: "done",
      ms: 5000,
      outcome: "passed",
      events: [
        { kind: "user", index: 0, stepId: "s1", text: "Do the thing" },
        { kind: "model", index: 1, stepId: "s1", text: "I'll grep first.", model: "qwen", timeMs: 1500, outputTokens: 42, stopReason: "tool_use" },
        { kind: "tool", index: 1, stepId: "s1", callId: "call_1", name: "grep", arguments: '{"pattern":"TODO"}', result: "Error: no such file", ok: false, timeMs: 300, resultIndex: 2, started: true },
        { kind: "model", index: 3, stepId: "s1", text: "Done." },
        { kind: "marker", marker: "stepEnd", index: 3, stepId: "s1", status: "done" },
      ],
    },
    {
      plan: "current",
      stepId: "s2",
      text: "Check it",
      status: "running",
      events: [{ kind: "model", index: 5, stepId: "s2", text: "Working on it." }],
    },
  ],
  totals: { userMessages: 2, modelTurns: 3, toolCalls: 1, failedToolCalls: 1, markers: 1, outputTokens: 42, timeMs: 2300 },
};

const detail = (over: Partial<TrajectoryDetail> = {}): TrajectoryDetail => ({
  id: "p1",
  title: "Plan chat",
  updatedAt: Date.parse("2025-01-01T10:00:00.000Z"),
  hasPlan: true,
  trajectory: planTrajectory,
  ...over,
});

async function mount(hash: string, answer: (url: string) => Response | Promise<Response>) {
  // A test that mounts twice (a reload, a retry) must not leave the first
  // page in the document: later queries would see both.
  if (root) {
    await act(async () => root!.unmount());
    host?.remove();
    root = host = undefined;
  }
  vi.stubGlobal("fetch", async (url: string) => answer(url));
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: false,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <ThemeProvider theme={createTheme()}>
        <TrajectoryViewer hash={hash} />
      </ThemeProvider>,
    ),
  );
  await act(async () => {});
}

const text = () => document.body.textContent ?? "";
const sections = () => [...document.querySelectorAll("[data-trajectory-section]")].map((s) => s.getAttribute("data-trajectory-section"));
const rows = () => [...document.querySelectorAll("[data-trajectory-event]")];

// Types into a controlled input the way React notices.
async function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  await act(async () => input.dispatchEvent(new Event("input", { bubbles: true })));
}

describe("trajectory view", () => {
  it("reads its address: the picker, or one chat by id", () => {
    expect(trajectoryRoute(TRAJECTORY_HASH)).toBeNull();
    expect(trajectoryRoute(trajectoryChatHash("c 1"))).toEqual({ id: "c 1" });
    expect(trajectoryRoute("#/trajectory/%E0%A4%A")).toBeNull();
  });

  it("lists saved chats, each linked to its trajectory, with a plan mark", async () => {
    await mount(TRAJECTORY_HASH, () =>
      Response.json({
        chats: [
          { id: "a", title: "Fix the bug", updatedAt: Date.parse("2025-01-02T10:00:00.000Z"), hasPlan: true },
          { id: "b", title: "", updatedAt: Date.parse("2025-01-01T10:00:00.000Z"), hasPlan: false },
        ],
      }),
    );
    expect([...document.querySelectorAll("[data-trajectory-chat]")].map((c) => c.getAttribute("data-trajectory-chat"))).toEqual(["a", "b"]);
    expect(document.querySelector('[data-trajectory-chat="a"]')?.getAttribute("href")).toBe("#/trajectory/a");
    expect(text()).toContain("Fix the bug");
    // A chat with no title is named by its id, not left blank.
    expect(text()).toContain("Chat b");
    const chips = [...document.querySelectorAll(".MuiChip-root")].filter((c) => c.textContent === "plan");
    expect(chips).toHaveLength(1);
  });

  it("says what to do when there are no chats", async () => {
    await mount(TRAJECTORY_HASH, () => Response.json({ chats: [] }));
    expect(text()).toContain("No saved chats yet");
  });

  it("shows the run's totals, and says not recorded where nothing was saved", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    expect(text()).toContain("3 model turns");
    expect(text()).toContain("1 tool call (1 failed)");
    expect(text()).toContain("42 output tokens");
    expect(text()).toContain("2.3 s total");

    await mount("#/trajectory/p1", () =>
      Response.json(
        detail({
          trajectory: { ...planTrajectory, totals: { userMessages: 1, modelTurns: 1, toolCalls: 0, failedToolCalls: 0, markers: 0, outputTokens: null, timeMs: null } },
        }),
      ),
    );
    expect(text()).toContain("output tokens not recorded");
    expect(text()).toContain("total time not recorded");
  });

  it("draws three lanes, one block per event, with a width only where a time was saved", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    expect([...document.querySelectorAll('[data-trajectory-strip="run"] [data-trajectory-lane]')].map((l) => l.getAttribute("data-trajectory-lane"))).toEqual([
      "input",
      "model",
      "tools",
    ]);
    const blocks = [...document.querySelectorAll('[data-trajectory-strip="run"] [data-trajectory-block]')];
    // The user message and the stepEnd marker are input; the model turns model; the tool call tools.
    const durations = blocks.map((b) => b.getAttribute("data-duration"));
    expect(durations).toContain("1500");
    expect(durations).toContain("300");
    // No saved time stays "none": the block is a tick, never a guessed duration.
    expect(durations).toContain("none");
    expect(blocks.some((b) => b.getAttribute("data-duration") === "1500" && Number(b.getAttribute("data-duration")) > 0)).toBe(true);
  });

  it("groups events under each plan step with its status, with events outside any step at their place in time", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    expect(sections()).toEqual(["s1", "outside", "s2"]);
    expect(text()).toContain("Outside plan steps");
    expect(text()).toContain("Step 1 · Make the change");
    expect(text()).toContain("Step 2 · Check it");
    expect(text()).toContain("done");
    expect(text()).toContain("running");
    // The step's saved fields: its duration and its outcome.
    expect(text()).toContain("outcome: passed");
    expect(text()).toContain("5.0 s");
    // Each step has its own strip.
    expect(document.querySelector('[data-trajectory-strip="s1"]')).toBeTruthy();
    expect(document.querySelector('[data-trajectory-strip="s2"]')).toBeTruthy();
  });

  it("shows each run of events outside any step at its own place in time", async () => {
    const t = planTrajectory;
    const later = { kind: "user", index: 6, text: "Anything else?" } as Trajectory["events"][number];
    await mount("#/trajectory/p1", () => Response.json(detail({ trajectory: { ...t, events: [...t.events, later] } })));
    expect(sections()).toEqual(["s1", "outside", "s2", "outside"]);
  });

  it("doesn't label tool lines as started", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    const row = document.querySelector('[data-trajectory-event="1:tool:call_1"]') as HTMLElement;
    expect(row.textContent).not.toContain("started");
  });

  it("shows a tool call's name, arguments and the start of its result, and opens the whole thing on a tap", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    const row = document.querySelector('[data-trajectory-event="1:tool:call_1"]') as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.textContent).toContain("grep");
    expect(row.textContent).toContain('{"pattern":"TODO"}');
    // A failed result is marked as such, with the result's start behind the arrow.
    expect(row.textContent).toContain("failed: Error: no such file");
    expect(document.querySelector('[data-trajectory-detail="1:tool:call_1"]')).toBeNull();
    await act(async () => row.click());
    const opened = document.querySelector('[data-trajectory-detail="1:tool:call_1"]');
    expect(opened).toBeTruthy();
    expect(opened!.textContent).toContain("Arguments");
    expect(opened!.textContent).toContain('"pattern": "TODO"');
    expect(opened!.textContent).toContain("Error: no such file");
    // A second tap closes it again.
    await act(async () => row.click());
    expect(document.querySelector('[data-trajectory-detail="1:tool:call_1"]')).toBeNull();
  });

  it("shows a model turn's text start and its saved facts", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    const row = document.querySelector('[data-trajectory-event="1:model"]') as HTMLElement;
    expect(row.textContent).toContain("qwen");
    expect(row.textContent).toContain("I'll grep first.");
    expect(row.textContent).toContain("1.5 s");
    expect(row.textContent).toContain("42 out");
    expect(row.textContent).toContain("tool_use");
    await act(async () => row.click());
    expect(document.querySelector('[data-trajectory-detail="1:model"]')?.textContent).toContain("I'll grep first.");
  });

  it("searches the events and says when nothing matches", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    const before = rows().length;
    await type(document.querySelector('input[aria-label="Search events"]') as HTMLInputElement, "grep");
    const after = rows().length;
    expect(after).toBeLessThan(before);
    expect(after).toBeGreaterThan(0);
    expect(text()).toContain("grep");
    await type(document.querySelector('input[aria-label="Search events"]') as HTMLInputElement, "nothing-like-this");
    expect(rows().length).toBe(0);
    expect(text()).toContain("No events match");
  });

  // ---- filters ---------------------------------------------------------------

  const filterChip = (name: string) => document.querySelector(`[data-trajectory-filter="${name}"]`) as HTMLElement;
  const click = async (el: HTMLElement) => act(async () => el.click());

  it("filters by kind, keeping the step grouping", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    // Every kind is on to start: all seven rows show, all sections show.
    expect(rows()).toHaveLength(7);
    expect(sections()).toEqual(["s1", "outside", "s2"]);
    expect(filterChip("tool").getAttribute("aria-pressed")).toBe("true");

    await click(filterChip("tool"));
    expect(filterChip("tool").getAttribute("aria-pressed")).toBe("false");
    expect(rows()).toHaveLength(6);
    expect(document.querySelector('[data-trajectory-row="tool"]')).toBeNull();
    // The steps are still there, each with its own strip and its status.
    expect(sections()).toEqual(["s1", "outside", "s2"]);
    expect(text()).toContain("Step 1 · Make the change");
    expect(document.querySelector('[data-trajectory-strip="s1"]')).toBeTruthy();

    // Turning a kind back on brings its rows back.
    await click(filterChip("tool"));
    expect(rows()).toHaveLength(7);
  });

  it("shows only the errors with Errors only, marked by the strip's red marks", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    expect(filterChip("errors").getAttribute("aria-pressed")).toBe("false");
    await click(filterChip("errors"));
    expect(filterChip("errors").getAttribute("aria-pressed")).toBe("true");
    // The fixture holds exactly one error: the failed grep call. The done
    // stepEnd marker and the cut-off-free model turns are not errors.
    const shown = rows();
    expect(shown).toHaveLength(1);
    expect(shown[0].getAttribute("data-trajectory-event")).toBe("1:tool:call_1");
    expect(shown[0].textContent).toContain("failed: Error: no such file");
  });

  it("combines the search with the filters, and says so when nothing is left", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    await type(document.querySelector('input[aria-label="Search events"]') as HTMLInputElement, "grep");
    await click(filterChip("tool"));
    // The tool call is filtered out; the model turn mentioning "grep" stays,
    // and sections with no match are hidden.
    expect(rows()).toHaveLength(1);
    expect(rows()[0].getAttribute("data-trajectory-event")).toBe("1:model");
    expect(sections()).toEqual(["s1"]);

    await click(filterChip("user"));
    await click(filterChip("model"));
    await click(filterChip("marker"));
    expect(rows()).toHaveLength(0);
    expect(sections()).toEqual([]);
    expect(text()).toContain("No events match “grep”");

    await type(document.querySelector('input[aria-label="Search events"]') as HTMLInputElement, "");
    expect(text()).toContain("No events match the filters.");
  });

  it("a failed load is a banner with Try again, and Try again loads again", async () => {
    let calls = 0;
    await mount("#/trajectory/p1", () => {
      calls++;
      if (calls === 1) throw new Error("server down");
      return Response.json(detail());
    });
    expect(text()).toContain("Couldn't load the trajectory: server down");
    const again = [...document.querySelectorAll("button")].find((b) => b.textContent === "Try again") as HTMLElement;
    expect(again).toBeTruthy();
    await act(async () => again.click());
    await act(async () => {});
    expect(text()).toContain("Plan chat");
    expect(document.querySelector('[data-trajectory-strip="run"]')).toBeTruthy();
  });
});