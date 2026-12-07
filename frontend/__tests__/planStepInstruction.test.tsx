import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PlanStepRow } from "../components/plan/PlanStepRow";
import type { PlanStep } from "../../shared/types/index";

// The row's hover hook needs a browser; these tests are about the open details.
vi.mock("../scroll/tapReveal", () => ({
  useToolbarReveal: () => ({ props: { onClick: () => {} }, shown: false }),
}));

const row = (step: PlanStep, open = true) =>
  renderToStaticMarkup(
    <PlanStepRow
      step={step}
      index={0}
      steps={[step]}
      readOnly
      editing={null}
      onEditing={() => {}}
      onSave={() => {}}
      open={open}
      onToggle={() => {}}
      details={() => null}
      formatTime={() => ""}
    />,
  );

// The instruction is shown only when the step has a summary (the title is then
// the summary and the full text is the detail).
const long: PlanStep = {
  id: "s1",
  text: "Change the header.\nThen check the footer too, and every link in it.",
  summary: "Fix the page",
  status: "done",
};

// The instruction's box and the style rules emotion wrote for its class.
const instructionBox = (html: string) => {
  const box = html.match(/<div[^>]*data-testid="step-instruction"[^>]*>([\s\S]*?)<\/div><\/div>/)!;
  expect(box).toBeTruthy();
  const cls = box[0].match(/class="([^"]*)"/)![1]!.split(" ").pop()!;
  const css = html.match(new RegExp(`\\.${cls}\\{([^}]*)\\}`))?.[1] ?? "";
  return { inner: box[1]!, css };
};

describe("the instruction in an open step", () => {
  it("is body1 text inside a box that scrolls past a maximum height", () => {
    const { inner, css } = instructionBox(row(long));
    expect(inner).toContain("MuiTypography-body1");
    expect(inner).not.toContain("MuiTypography-caption");
    expect(inner).toContain("Then check the footer");
    expect(css).toContain("max-height:15rem");
    expect(css).toContain("overflow-y:auto");
    expect(css).not.toMatch(/\d+px/);
  });

  it("is not drawn when the row is closed", () => {
    expect(row(long, false)).not.toContain("step-instruction");
  });

  it("a short instruction is drawn the same way and the box sets no fixed height", () => {
    const { inner, css } = instructionBox(row({ id: "s3", text: "Fix it.", summary: "Fix", status: "pending" }));
    expect(inner).toContain("Fix it.");
    expect(css).not.toMatch(/(^|;)height:/);
  });

  it("is not drawn when the title already is the whole instruction", () => {
    expect(row({ id: "s2", text: "Do it", status: "pending" })).not.toContain("step-instruction");
  });
});
