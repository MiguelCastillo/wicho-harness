import { describe, expect, it } from "vitest";
import type { ChatMessage, PlanStep, Session } from "../../types/index";
import { repairPlanAnchors } from "../index";

const step = (id: string, status: PlanStep["status"] = "pending"): PlanStep => ({ id, text: `Do ${id}`, summary: `Step ${id}`, status });

// Four turns; the plan was written by "call-1" in the second one.
const full = (): ChatMessage[] => [
  { role: "user", content: "first" },
  { role: "assistant", content: "plan", toolCalls: [{ id: "call-1", name: "create_plan", arguments: "{}" }] },
  { role: "tool", content: "ok", toolCallId: "call-1" },
  { role: "user", content: "second" },
  { role: "assistant", content: "answer" },
];

// What Resend or Edit last leaves: the list cut back to before the plan's turn.
const cutBeforePlan = (): ChatMessage[] => full().slice(0, 1);

const session = (extra: Partial<Session> = {}): Session => ({
  id: "s",
  title: "t",
  model: "m",
  messages: full(),
  contextStart: 0,
  attachments: [],
  usage: null,
  failed: null,
  plan: [step("1"), step("2")],
  planContext: "ctx",
  planSummary: "sum",
  planAnchor: "call-1",
  planId: "plan-a",
  planProposal: [step("p")],
  ...extra,
});

const cleared = {
  plan: null,
  planAnchor: null,
  planContext: null,
  planSummary: null,
  planId: null,
  planProposal: null,
};

describe("repairPlanAnchors: nothing to repair", () => {
  it("returns the same object when every position still exists", () => {
    const s = session({
      pastPlans: [{ steps: [step("a", "done")], anchor: "call-1" }],
      threads: [{ sessionId: "c", summary: "x", anchor: "at:2" }],
    });
    expect(repairPlanAnchors(s)).toBe(s);
  });

  it("leaves null positions alone", () => {
    const s = session({
      messages: cutBeforePlan(),
      plan: [step("1", "done")],
      planAnchor: null,
      pastPlans: [{ steps: [step("a", "done")], anchor: null }],
      threads: [{ sessionId: "c", summary: "x", anchor: null }],
    });
    expect(repairPlanAnchors(s)).toBe(s);
  });

  it("keeps at:N when N is the message count or less", () => {
    const s = session({ planAnchor: "at:5", threads: [{ sessionId: "c", summary: "x", anchor: "at:0" }] });
    expect(repairPlanAnchors(s)).toBe(s);
  });
});

describe("repairPlanAnchors: a cut removed the plan's turn", () => {
  // Resend cuts the last answer and the user message it answered; Edit last
  // cuts from the edited message on. Either way the list is shorter and the
  // plan state the page sends is unchanged, so both look like this.
  for (const [name, cut] of [
    ["Resend-style cut", full().slice(0, 1)],
    ["Edit-style cut", full().slice(0, 0)],
  ] as const) {
    it(`${name}: drops a plan that never ran, with everything that belongs to it`, () => {
      const s = session({ messages: cut });
      const out = repairPlanAnchors(s);
      expect(out).toEqual({ ...s, ...cleared });
      expect(out.messages).toBe(s.messages);
    });

    it(`${name}: keeps a plan that ran and pins it below the last message`, () => {
      const s = session({ messages: cut, plan: [step("1", "done"), step("2")] });
      const out = repairPlanAnchors(s);
      expect(out).toEqual({ ...s, planAnchor: `at:${cut.length}` });
      expect(out.plan).toBe(s.plan);
    });
  }

  it("keeps a plan as soon as any one step is not pending", () => {
    for (const status of ["running", "done", "failed", "disputed", "waiting"] as const) {
      const out = repairPlanAnchors(session({ messages: cutBeforePlan(), plan: [step("1"), step("2", status)] }));
      expect(out.plan).not.toBeNull();
      expect(out.planAnchor).toBe("at:1");
    }
  });

  it("keeps the proposal, context and id of a plan that ran", () => {
    const out = repairPlanAnchors(session({ messages: cutBeforePlan(), plan: [step("1", "done")] }));
    expect(out.planContext).toBe("ctx");
    expect(out.planSummary).toBe("sum");
    expect(out.planId).toBe("plan-a");
    expect(out.planProposal).toEqual([step("p")]);
  });

  it("pins archived plans whose turn is gone, and leaves the others", () => {
    const keep = { steps: [step("k", "done")], anchor: "at:1" };
    const gone = { steps: [step("g", "done")], anchor: "call-1", summary: "old" };
    const nul = { steps: [step("n", "done")], anchor: null };
    const s = session({ messages: cutBeforePlan(), plan: null, planAnchor: null, pastPlans: [keep, gone, nul] });
    const out = repairPlanAnchors(s);
    expect(out.pastPlans).toEqual([keep, { ...gone, anchor: "at:1" }, nul]);
    expect(out.pastPlans![0]).toBe(keep);
    expect(out.pastPlans![2]).toBe(nul);
  });

  it("pins thread notes whose turn is gone, and leaves the others", () => {
    const a = { sessionId: "a", summary: "A", anchor: "call-1", status: "done" as const };
    const b = { sessionId: "b", summary: "B", anchor: "at:0" };
    const s = session({ messages: cutBeforePlan(), plan: null, planAnchor: null, threads: [a, b] });
    const out = repairPlanAnchors(s);
    expect(out.threads).toEqual([{ ...a, anchor: "at:1" }, b]);
    expect(out.threads![1]).toBe(b);
  });

  it("pins to the end of an empty list as at:0", () => {
    const out = repairPlanAnchors(session({ messages: [], plan: [step("1", "done")] }));
    expect(out.planAnchor).toBe("at:0");
  });
});

describe("repairPlanAnchors: at:N above the message count", () => {
  it("clamps a plan that ran, an archived plan and a note to the count", () => {
    const s = session({
      messages: cutBeforePlan(),
      plan: [step("1", "done")],
      planAnchor: "at:4",
      pastPlans: [{ steps: [step("a", "done")], anchor: "at:9" }],
      threads: [{ sessionId: "c", summary: "x", anchor: "at:3" }],
    });
    const out = repairPlanAnchors(s);
    expect(out.planAnchor).toBe("at:1");
    expect(out.pastPlans![0].anchor).toBe("at:1");
    expect(out.threads![0].anchor).toBe("at:1");
  });

  it("drops an unrun plan whose at:N is past the end", () => {
    const out = repairPlanAnchors(session({ messages: cutBeforePlan(), planAnchor: "at:4" }));
    expect(out).toEqual({ ...session({ messages: cutBeforePlan() }), ...cleared });
  });

  it("treats a malformed at: position as missing", () => {
    const out = repairPlanAnchors(session({ plan: [step("1", "done")], planAnchor: "at:x" }));
    expect(out.planAnchor).toBe("at:5");
  });
});

describe("repairPlanAnchors: does not change its input", () => {
  it("leaves the session it was given as it was", () => {
    const s = session({
      messages: cutBeforePlan(),
      pastPlans: [{ steps: [step("a", "done")], anchor: "call-1" }],
      threads: [{ sessionId: "c", summary: "x", anchor: "call-1" }],
    });
    const before = JSON.stringify(s);
    repairPlanAnchors(s);
    expect(JSON.stringify(s)).toBe(before);
  });
});
