import { describe, expect, it } from "vitest";
import type { PlanStep, Session } from "../../shared/types/index";
import { threadStepAfter } from "../state/threadStep";

const step = (id: string, status: PlanStep["status"]): PlanStep => ({ id, text: `Do ${id}`, status });
const viewOf = (plan: PlanStep[] | undefined, status: "running" | "waiting" | "stopped" = "running") => ({
  status,
  session: plan ? ({ plan } as Session) : null,
});

describe("threadStepAfter", () => {
  it("follows the plan as its steps change", () => {
    const first = threadStepAfter(undefined, viewOf([step("a", "running"), step("b", "pending"), step("c", "pending")]));
    expect(first).toEqual({ number: 1, total: 3, text: "Do a" });
    const later = threadStepAfter(first, viewOf([step("a", "done"), step("b", "done"), step("c", "running")]));
    expect(later).toEqual({ number: 3, total: 3, text: "Do c" });
  });

  it("keeps what it had while the run's session hasn't arrived", () => {
    const had = { number: 2, total: 3, text: "Do b" };
    expect(threadStepAfter(had, viewOf(undefined))).toBe(had);
    expect(threadStepAfter(undefined, viewOf(undefined))).toBeUndefined();
  });

  it("returns the same object for the same step, so streamed pieces cause no redraw", () => {
    const plan = [step("a", "done"), step("b", "running")];
    const had = threadStepAfter(undefined, viewOf(plan))!;
    expect(threadStepAfter(had, viewOf([...plan]))).toBe(had);
  });

  it("shows none once the run has stopped", () => {
    const had = { number: 2, total: 3, text: "Do b" };
    expect(threadStepAfter(had, viewOf([step("a", "done"), step("b", "running")], "stopped"))).toBeUndefined();
  });

  it("shows none when every step is done", () => {
    const had = { number: 2, total: 2, text: "Do b" };
    expect(threadStepAfter(had, viewOf([step("a", "done"), step("b", "done")]))).toBeUndefined();
  });
});
