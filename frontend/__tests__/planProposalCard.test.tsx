import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PlanView } from "../components/plan/PlanView";
import { drawnActions } from "../state/actions";

// The step rows use a browser-only hook; these tests are about the proposal.
vi.mock("../components/plan/PlanStepRow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/plan/PlanStepRow")>()),
  PlanStepRow: () => null,
}));

// A change the model proposed is always drawn with its reason and the step
// that made it; its two buttons only when the server lists "answerProposal".

const steps = [
  { id: "s1", text: "Write the parser", summary: "Parser", status: "pending" as const },
  { id: "s2", text: "Write the tests", status: "pending" as const },
];
const proposal = [steps[0], { id: "p9", text: "Add a lexer first", status: "pending" as const }];
const note = { reason: "The parser needs tokens, so a lexer comes first.", stepId: "s1" };

const card = (props: object) =>
  renderToStaticMarkup(
    <PlanView
      steps={steps}
      details={() => null}
      formatTime={() => ""}
      proposal={proposal}
      proposalNote={note}
      onProposal={() => {}}
      {...props}
    />,
  );
const buttons = (html: string) => ["Keep the plan", "Use this plan"].filter((n) => html.includes(`>${n}<`));

describe("the proposal on the plan card", () => {
  it("shows the model's reason and the step that proposed it", () => {
    const html = card({});
    expect(html).toContain("Llama suggests a change to the plan");
    expect(html).toContain("The parser needs tokens, so a lexer comes first.");
    expect(html).toContain("while doing: Parser");
    expect(html).toContain("Add a lexer first");
  });

  it("draws no buttons until the server has answered (no list)", () => {
    expect(buttons(card({}))).toEqual([]);
    expect(buttons(card({ allowed: drawnActions(false, ["answerProposal"], true, false) }))).toEqual([]);
  });

  it("draws no buttons when the list doesn't hold the action, as while the plan runs", () => {
    expect(buttons(card({ allowed: new Set(["pause"]), running: true }))).toEqual([]);
    expect(buttons(card({ allowed: new Set(["run", "discard"]) }))).toEqual([]);
  });

  it("while the plan runs, says the plan is unchanged and when to decide", () => {
    const html = card({ allowed: new Set(["pause"]), running: true });
    expect(html).toContain("The running plan is unchanged.");
    expect(html).toContain("after pausing it or when the run ends");
    expect(html).toContain("The parser needs tokens");
  });

  it("draws both buttons when the server lists the action", () => {
    expect(buttons(card({ allowed: new Set(["answerProposal"]) }))).toEqual(["Keep the plan", "Use this plan"]);
  });

  it("a listed action without a handler draws no buttons", () => {
    expect(buttons(card({ allowed: new Set(["answerProposal"]), onProposal: undefined }))).toEqual([]);
  });

  it("without a run, the card doesn't say the plan is running", () => {
    expect(card({ allowed: new Set(["answerProposal"]) })).not.toContain("The running plan is unchanged.");
  });

  it("draws nothing for no proposal or an empty one", () => {
    expect(card({ proposal: null })).not.toContain("Llama suggests");
    expect(card({ proposal: [] })).not.toContain("Llama suggests");
  });

  it("still draws a proposal saved before reasons existed, without a reason line", () => {
    const html = card({ proposalNote: null });
    expect(html).toContain("Llama suggests a change to the plan");
    expect(html).not.toContain("Why:");
  });
});
