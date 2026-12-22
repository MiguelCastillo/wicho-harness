import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PlanView } from "../components/plan/PlanView";
import type { PlanStep } from "../../shared/types/index";
import { drawnActions } from "../state/actions";

// The row's hover hook needs a browser; these tests are about what the card draws.
vi.mock("../scroll/tapReveal", () => ({
  useToolbarReveal: () => ({ props: { onClick: () => {} }, shown: false }),
}));

// A step that reported itself blocked is left waiting with its question as the
// note, the same step a question after a failed check leaves
// (backend/__tests__/blockedStepActions.test.ts). The card shows the question,
// and draws "Answer and continue" only from the server's list, the way Chat
// passes the handlers: onChange with 'edit', onRun with 'run' or 'continue'.
const steps: PlanStep[] = [
  { id: "s1", text: "Merge llama/x into main", status: "waiting", note: "Merge steps 2 and 3?" },
  { id: "s2", text: "Delete the branch", status: "pending" },
];

// What the server lists for that chat when nothing runs it (sessionActions).
const IDLE = ["approve", "changeEnvironment", "continue", "discard", "edit", "rerunStep", "resend", "send"];

const card = (loaded: boolean, list: string[]) => {
  const allowed = drawnActions(loaded, list, true, false);
  return renderToStaticMarkup(
    <PlanView
      steps={steps}
      details={() => null}
      formatTime={() => ""}
      allowed={allowed}
      onRun={allowed.has("run") || allowed.has("continue") ? () => {} : undefined}
      onChange={allowed.has("edit") ? () => {} : undefined}
    />,
  );
};

describe("a step waiting on its own blocked report, on the card", () => {
  it("shows its question and the answer form when the server lists answering", () => {
    const html = card(true, IDLE);
    expect(html).toContain("Merge steps 2 and 3?");
    expect(html).toContain("Answer and continue");
  });

  it("shows the question but no answer form when another server holds the run", () => {
    const html = card(true, ["takeOver"]);
    expect(html).toContain("Merge steps 2 and 3?");
    expect(html).not.toContain("Answer and continue");
  });

  it("draws no answer form when the owner is unknown or before the server answers", () => {
    expect(card(true, [])).not.toContain("Answer and continue");
    expect(card(false, IDLE)).not.toContain("Answer and continue");
  });
});
