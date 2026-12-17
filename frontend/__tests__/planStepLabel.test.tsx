import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PlanStepRow } from "../components/plan/PlanStepRow";
import { disputeNote } from "../../shared/harness/index";
import type { PlanStep } from "../../shared/types/index";

// The row's hover hook needs a browser; these tests are about the text under the title.
vi.mock("../scroll/tapReveal", () => ({
  useToolbarReveal: () => ({ props: { onClick: () => {} }, shown: false }),
}));

const row = (step: PlanStep) =>
  renderToStaticMarkup(
    <PlanStepRow
      step={step}
      index={0}
      steps={[step]}
      readOnly
      editing={null}
      onEditing={() => {}}
      onSave={() => {}}
      open={false}
      onToggle={() => {}}
      details={() => null}
      formatTime={() => ""}
    />,
  );

const base = { id: "s1", text: "Do it" };

describe("the caption under a finished step", () => {
  it("shows nothing when the step passed first time (the check mark says it)", () => {
    const html = row({ ...base, status: "done", outcome: "passed" });
    expect(html).not.toContain("Checks passed");
    expect(html).not.toContain("Addressed feedback");
  });

  it("says the feedback was addressed when the step needed a fix", () => {
    const html = row({ ...base, status: "done", outcome: "addressed" });
    expect(html).toContain("Addressed feedback");
    expect(html).not.toContain("Checks passed");
  });

  it("shows nothing extra when there is no outcome (old plans, steps marked done)", () => {
    const html = row({ ...base, status: "done" });
    expect(html).not.toContain("Checks passed");
    expect(html).not.toContain("Addressed feedback");
  });

  it("is not shown on a step that is not done", () => {
    expect(row({ ...base, status: "pending", outcome: "passed" })).not.toContain("Checks passed");
  });
});

describe("a disputed step's note", () => {
  it("shows the new wording", () => {
    const note = disputeNote("the file is missing", {
      verdict: { checkWasRight: false, stepDoneNow: true, reason: "the file exists at src/a.ts" },
      read: true,
      quotes: 1,
      unmatched: [],
      changed: false,
      reason: "the file exists at src/a.ts",
    });
    const html = row({ ...base, status: "disputed", note });
    expect(html).toContain("Check disputed. Needs your input.");
    expect(html).toContain("Llama says the check was wrong and the step is done now: the file exists at src/a.ts");
  });
});
