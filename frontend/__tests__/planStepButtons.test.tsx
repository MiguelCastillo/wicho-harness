// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PlanView } from "../components/plan/PlanView";
import { markStepDone, rerunStep } from "../components/plan/PlanStepRow";
import type { PlanStep } from "../../shared/types/index";
import { drawnActions } from "../state/actions";

// The step rows use a browser-only hook; these tests are about the card's bottom row.
vi.mock("../components/plan/PlanStepRow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/plan/PlanStepRow")>()),
  PlanStepRow: () => null,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// "Mark step N done" and "Rerun step N" in the card's bottom row: drawn only
// when the server lists them (and a handler is here), never before it answers.
const disputed: PlanStep[] = [
  { id: "a", text: "First", status: "done" },
  { id: "b", text: "Second", status: "disputed", note: "No file was written." },
  { id: "c", text: "Third", status: "pending" },
];

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const draw = (steps: PlanStep[], list: string[], loaded = true, onChange: ((s: PlanStep[]) => void) | null = () => {}) => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <PlanView
        steps={steps}
        details={() => null}
        formatTime={String}
        onChange={onChange ?? undefined}
        allowed={drawnActions(loaded, list, true, false)}
      />,
    ),
  );
  return host;
};
const labels = (h: HTMLElement) => [...h.querySelectorAll("[data-plan-actions] button")].map((b) => b.textContent);
const button = (h: HTMLElement, text: string) =>
  [...h.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;

describe("the plan card's Mark step N done and Rerun step N", () => {
  it("are drawn, with the step's number, when the server lists them", () => {
    const h = draw(disputed, ["markStepDone", "rerunStep", "discard"]);
    expect(labels(h)).toEqual(["Mark step 2 done", "Rerun step 2"]);
  });

  it("say the check and the model disagree, only for a disputed step", () => {
    expect(draw(disputed, ["markStepDone", "rerunStep"]).textContent).toContain(
      "The check and the model disagree about step 2. Your call.",
    );
    act(() => root?.unmount());
    host?.remove();
    const failed = disputed.map((s) => (s.status === "disputed" ? { ...s, status: "failed" as const } : s));
    expect(draw(failed, ["markStepDone", "rerunStep"]).textContent).not.toContain("disagree");
  });

  it("draw nothing before the server has answered", () => {
    const h = draw(disputed, ["markStepDone", "rerunStep"], false);
    expect(labels(h)).toEqual([]);
    expect(h.textContent).not.toContain("disagree");
  });

  it("are not drawn when the server does not list them", () => {
    const h = draw(disputed, ["discard", "pause"]);
    expect(h.textContent).not.toContain("Mark step");
    expect(h.textContent).not.toContain("Rerun step");
    expect(h.textContent).not.toContain("disagree");
  });

  it("draw only the one that is listed", () => {
    expect(labels(draw(disputed, ["rerunStep"]))).toEqual(["Rerun step 2"]);
  });

  it("are not drawn without a handler, even when listed", () => {
    const h = draw(disputed, ["markStepDone", "rerunStep"], true, null);
    expect(labels(h)).toEqual([]);
  });

  it("send the same change the step's toolbar makes", () => {
    const onChange = vi.fn();
    const h = draw(disputed, ["markStepDone", "rerunStep"], true, onChange);
    act(() => button(h, "Mark step 2 done").click());
    expect(onChange).toHaveBeenLastCalledWith(markStepDone(disputed, 1));
    act(() => button(h, "Rerun step 2").click());
    expect(onChange).toHaveBeenLastCalledWith(rerunStep(disputed, 1));
  });
});

describe("the shared step changes", () => {
  it("mark done keeps the step's text and sets done", () => {
    const out = markStepDone(disputed, 1);
    expect(out[1]).toEqual({ id: "b", text: "Second", status: "done" });
    expect(out[0]).toBe(disputed[0]);
    expect(out[2]).toBe(disputed[2]);
  });

  it("rerun sets the step to pending and marks the done steps after it stale", () => {
    const steps: PlanStep[] = [
      { id: "a", text: "First", status: "done" },
      { id: "b", text: "Second", status: "failed", note: "x" },
      { id: "c", text: "Third", status: "done" },
    ];
    const out = rerunStep(steps, 1);
    expect(out[1]).toEqual({ id: "b", text: "Second", status: "pending" });
    expect(out[0]).toBe(steps[0]);
    expect(out[2]).toEqual({ ...steps[2], stale: true });
  });

  it("rerun clears how the step stopped", () => {
    const steps: PlanStep[] = [
      { id: "a", text: "First", status: "failed", note: "x", stopped: { kind: "checkMissing", missing: "the test" } },
    ];
    expect(rerunStep(steps, 0)[0]).toEqual({ id: "a", text: "First", status: "pending" });
  });
});
