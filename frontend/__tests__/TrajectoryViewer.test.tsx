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

// Token sums with nothing counted, for fixtures that don't test tokens.
const noTokens = { fresh: null, reused: null, written: null, total: null, turnsWithoutCounts: 0 };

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
      tokens: noTokens,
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
      tokens: noTokens,
      events: [{ kind: "model", index: 5, stepId: "s2", text: "Working on it." }],
    },
  ],
  totals: { userMessages: 2, modelTurns: 3, toolCalls: 1, failedToolCalls: 1, markers: 1, outputTokens: 42, replyMs: 2300, turnMs: 1500, toolMs: 300, toolRunTimes: 0, tokens: noTokens },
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
    expect(text()).toContain("2.3 s total");

    await mount("#/trajectory/p1", () =>
      Response.json(
        detail({
          trajectory: { ...planTrajectory, totals: { userMessages: 1, modelTurns: 1, toolCalls: 0, failedToolCalls: 0, markers: 0, outputTokens: null, replyMs: null, turnMs: null, toolMs: null, toolRunTimes: 0, tokens: noTokens } },
        }),
      ),
    );
    expect(text()).toContain("tokens not recorded");
    expect(text()).toContain("total time not recorded");
  });

  // The fixture's tokens: step 1 counted one turn from the log and has one
  // without counts; step 2's only turn has none; the run adds both.
  const withTokens = (): Trajectory => ({
    ...planTrajectory,
    groups: [
      { ...planTrajectory.groups[0], tokens: { fresh: 6972, reused: 13550, written: 1431, total: 21953, turnsWithoutCounts: 1 } },
      { ...planTrajectory.groups[1], tokens: { fresh: null, reused: null, written: null, total: null, turnsWithoutCounts: 1 } },
    ],
    totals: { ...planTrajectory.totals, tokens: { fresh: 6972, reused: 13550, written: 1431, total: 21953, turnsWithoutCounts: 2 } },
  });

  it("shows each step's tokens in its header: sent with fresh and reused, written, total, and turns without counts", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail({ trajectory: withTokens() })));
    const s1 = document.querySelector('[data-trajectory-tokens="s1"]')!;
    expect(s1.textContent).toBe("Tokens: sent 20,522 (6,972 fresh, 13,550 reused) · written 1,431 · 21,953 tokens total · 1 turn without counts");
    // A step whose turns had no counts says so, never 0.
    const s2 = document.querySelector('[data-trajectory-tokens="s2"]')!;
    expect(s2.textContent).toBe("Tokens: tokens not recorded · 1 turn without counts");
    expect(s2.textContent).not.toMatch(/\b0\b/);
  });

  it("shows the run's tokens in the summary line", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail({ trajectory: withTokens() })));
    expect(text()).toContain("1 tool call (1 failed) · sent 20,522 (6,972 fresh, 13,550 reused) · written 1,431 · 21,953 tokens total · 2 turns without counts · 2.3 s total");
  });

  it("draws no token line on a step with no model turns, and only written when that is all that was saved", async () => {
    const trajectory = withTokens();
    trajectory.groups[0] = { ...trajectory.groups[0], tokens: { fresh: null, reused: null, written: 42, total: 42, turnsWithoutCounts: 1 } };
    trajectory.groups[1] = { ...trajectory.groups[1], tokens: noTokens };
    await mount("#/trajectory/p1", () => Response.json(detail({ trajectory })));
    expect(document.querySelector('[data-trajectory-tokens="s1"]')!.textContent).toBe("Tokens: written 42 · 42 tokens total · 1 turn without counts");
    expect(document.querySelector('[data-trajectory-tokens="s2"]')).toBeNull();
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

  it("lays a section's lanes on one time axis: in order, each after the one before, widths as fractions", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    const strip = document.querySelector('[data-trajectory-strip="s1"]')!;
    // Only the turn's 1500 ms and the call's 300 ms are saved: the axis is 1.8 s.
    expect(strip.getAttribute("data-axis-ms")).toBe("1800");
    const block = (key: string) => strip.querySelector(`[data-trajectory-block="${key}"]`) as HTMLElement;
    // The user's message: a marker at the start, taking no time.
    expect(block("0:user").getAttribute("data-width")).toBe("none");
    expect(Number(block("0:user").getAttribute("data-start"))).toBe(0);
    // The model turn starts at 0 and takes 1500/1800 of the axis; the call
    // starts where it ended, in its own lane, and takes the rest.
    expect(Number(block("1:model").getAttribute("data-start"))).toBe(0);
    expect(Number(block("1:model").getAttribute("data-width"))).toBeCloseTo(1500 / 1800, 5);
    expect(Number(block("1:tool:call_1").getAttribute("data-start"))).toBeCloseTo(1500 / 1800, 5);
    expect(Number(block("1:tool:call_1").getAttribute("data-width"))).toBeCloseTo(300 / 1800, 5);
    // The untimed closing turn and the end marker sit at the end, as markers.
    expect(Number(block("3:model").getAttribute("data-start"))).toBe(1);
    expect(block("3:model").getAttribute("data-width")).toBe("none");
    // Widths and places are percentages of the lane, never a fixed size, so
    // the proportions are the same at any screen width.
    const css = (key: string) => getComputedStyle(block(key));
    expect(css("1:model").width).toBe("83.3333%");
    expect(parseFloat(css("1:model").left)).toBe(0);
    expect(css("1:tool:call_1").left).toBe("83.3333%");
    expect(css("1:tool:call_1").width).toBe("16.6667%");
  });

  it("never draws a reply's whole time as a turn, and shows it on the step instead", async () => {
    const closing = { kind: "model", index: 3, stepId: "s1", text: "Done.", timeMs: 1800, replyMs: 469_100 } as Trajectory["events"][number];
    const s1 = planTrajectory.groups[0];
    const events = s1.events.map((e) => (e.kind === "model" && e.index === 3 ? closing : e));
    const trajectory: Trajectory = {
      ...planTrajectory,
      events: planTrajectory.events.map((e) => (e.kind === "model" && e.index === 3 ? closing : e)),
      groups: [{ ...s1, ms: 470_500, replyMs: 469_100, events }, planTrajectory.groups[1]],
    };
    await mount("#/trajectory/p1", () => Response.json(detail({ trajectory })));
    const strip = document.querySelector('[data-trajectory-strip="s1"]')!;
    // The axis is the turns' and the call's own times: 1.5 + 0.3 + 1.8 s.
    expect(strip.getAttribute("data-axis-ms")).toBe("3600");
    const last = strip.querySelector('[data-trajectory-block="3:model"]')!;
    expect(last.getAttribute("data-duration")).toBe("1800");
    expect(Number(last.getAttribute("data-width"))).toBeCloseTo(0.5, 5);
    // The step header carries the step's and the replies' times.
    const section = document.querySelector('[data-trajectory-section="s1"]')!;
    expect(section.textContent).toContain("step 470.5 s");
    expect(section.textContent).toContain("replies 469.1 s");
    // The closing turn's row shows its own time at the end of its first line,
    // and not the reply's total, which is on the step header.
    const row = document.querySelector('[data-trajectory-event="3:model"]')!;
    expect(row.querySelector("[data-trajectory-time]")!.textContent).toBe("1.8 s");
    expect(row.textContent).not.toContain("469.1 s");
  });

  it("places markers in order only when nothing in a strip has a time", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    const strip = document.querySelector('[data-trajectory-strip="s2"]')!;
    expect(strip.getAttribute("data-axis-ms")).toBe("0");
    expect(strip.querySelector("[data-trajectory-block]")!.getAttribute("data-width")).toBe("none");
    expect(strip.textContent).toContain("No times saved here");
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
    expect(text()).toContain("step 5.0 s");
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

  it("shows an older call's run time like any call time, at the end of the row's first line", async () => {
    const old = { ...planTrajectory.events[2], timeMs: 300, runMs: 300, timeFrom: "run" } as Trajectory["events"][number];
    const swap = (e: Trajectory["events"][number]) => (e.kind === "tool" ? old : e);
    const trajectory: Trajectory = {
      ...planTrajectory,
      events: planTrajectory.events.map(swap),
      groups: [{ ...planTrajectory.groups[0], events: planTrajectory.groups[0].events.map(swap) }, planTrajectory.groups[1]],
    };
    await mount("#/trajectory/p1", () => Response.json(detail({ trajectory })));
    const row = document.querySelector('[data-trajectory-event="1:tool:call_1"]') as HTMLElement;
    expect(row.querySelector("[data-trajectory-time]")!.textContent).toBe("300 ms");
    expect(row.textContent).not.toContain("run time");
    // It still takes its place on the time axis, with a plain time on hover.
    const block = document.querySelector('[data-trajectory-strip="s1"] [data-trajectory-block="1:tool:call_1"]')!;
    expect(block.getAttribute("data-duration")).toBe("300");
    expect(block.getAttribute("title")).not.toContain("run time");
  });

  it("puts a model turn's time where a tool call's goes, and keeps it out of the details", async () => {
    await mount("#/trajectory/p1", () => Response.json(detail()));
    const row = document.querySelector('[data-trajectory-event="1:model"]') as HTMLElement;
    const time = row.querySelector("[data-trajectory-time]")!;
    expect(time.textContent).toBe("1.5 s");
    // The details line doesn't repeat the turn's time.
    expect(row.textContent!.split("1.5 s").length).toBe(2);
    // A turn with no saved time shows no time at all.
    const untimed = document.querySelector('[data-trajectory-event="3:model"]') as HTMLElement;
    expect(untimed.querySelector("[data-trajectory-time]")).toBeNull();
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