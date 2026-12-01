import { describe, expect, it } from "vitest";
import { pending } from "../components/plan/PlanStepRow";
import type { PlanStep } from "../../shared/types/index";

describe("rerunning a step", () => {
  it("clears how it passed before", () => {
    const done: PlanStep = { id: "s1", text: "Do it", summary: "Do it", status: "done", outcome: "addressed", ms: 5 };
    const again = pending(done);
    expect(again).toEqual({ id: "s1", text: "Do it", summary: "Do it", status: "pending" });
    expect(again).not.toHaveProperty("outcome");
  });

  it("leaves no outcome on a step the user marks done", () => {
    const done: PlanStep = { id: "s1", text: "Do it", status: "done", outcome: "passed" };
    expect(pending(done, { status: "done" })).not.toHaveProperty("outcome");
  });
});
