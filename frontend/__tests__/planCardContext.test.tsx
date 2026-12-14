// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PlanView } from "../components/plan/PlanView";
import type { PlanStep } from "../../shared/types/index";

// The step rows use a browser-only hook; these tests are about the card's
// context section, not the rows.
vi.mock("../components/plan/PlanStepRow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/plan/PlanStepRow")>()),
  PlanStepRow: () => null,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const steps: PlanStep[] = [{ id: "a", text: "Do it", status: "pending" }];
const CONTEXT = "The user asked for it in three messages. Decision: pick X.";

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const draw = (context: string | null, summary?: string) => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <PlanView
        steps={steps}
        summary={summary ?? "The goal in the user's words"}
        context={context}
        details={() => null}
        formatTime={String}
      />,
    ),
  );
};

describe("the plan card's context section", () => {
  it("shows the context closed under the goal, and opens it on click", () => {
    draw(CONTEXT);
    // The goal is drawn; the context is not, until the toggle is opened.
    expect(host!.textContent).toContain("The goal in the user's words");
    expect(host!.textContent).not.toContain(CONTEXT);
    const button = [...host!.querySelectorAll("button")].find(
      (b) => b.textContent === "Context",
    );
    expect(button).toBeDefined();
    expect(button!.getAttribute("aria-expanded")).toBe("false");
    // The section sits under the goal, not elsewhere in the card.
    const goal = [...host!.querySelectorAll("h3, p")].find((el) =>
      el.textContent?.includes("The goal in the user's words"),
    )!;
    expect(
      goal.compareDocumentPosition(button!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    act(() => button!.click());
    expect(button!.getAttribute("aria-expanded")).toBe("true");
    expect(host!.textContent).toContain(CONTEXT);
  });

  it("draws no section when the plan has no context", () => {
    draw(null);
    expect(
      [...host!.querySelectorAll("button")].some((b) => b.textContent === "Context"),
    ).toBe(false);
  });
});