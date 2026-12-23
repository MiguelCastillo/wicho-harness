import { beforeEach, describe, expect, it, vi } from "vitest";
import { PLAN_REQUESTED, PLAN_STEPS_ANSWER, PLAN_STEPS_TOOLS, PLAN_TOOLS, planInstructions } from "../tools/plan.ts";
import { ToolError, type ToolContext } from "../tools/toolkit.ts";
import {
  MAX_STEP_CHARS,
  MAX_STEP_SUMMARY_CHARS,
  PLAN_STEPS_TOOL,
  REFUSE_PLAN_SUMMARY_CHARS,
  REFUSE_STEP_CHARS,
  REFUSE_STEP_SUMMARY_CHARS,
  readPlanSteps,
} from "../../shared/harness/index.ts";

// The server log is replaced, so these tests never write to a real one.
const logged = vi.hoisted(() => [] as { event: string; fields: any }[]);
vi.mock("../platform/log.ts", () => ({ log: (event: string, fields: any) => void logged.push({ event, fields }) }));
beforeEach(() => void (logged.length = 0));

const ctx = { store: {}, chatId: "c", attachments: [], approved: null, todos: [] } as unknown as ToolContext;
const createPlan = PLAN_TOOLS.find((t) => t.name === "create_plan")!;
const writeSteps = PLAN_STEPS_TOOLS.find((t) => t.name === PLAN_STEPS_TOOL)!;
// Every plan needs a goal, so the helper adds one unless the test sets `summary` itself.
const run = (args: Record<string, unknown>) => writeSteps.run(ctx, { summary: "Stuck steps retry on their own.", ...args });
const step = (over: Record<string, unknown> = {}) => ({ summary: "Make a stuck step retry twice", text: "Edit src/agent/agent.ts", ...over });

describe("create_plan", () => {
  it("takes no arguments: its definition has no fields and none required", () => {
    const params = (createPlan.definition as any).function.parameters;
    expect(params.properties).toEqual({});
    expect(params.required).toBeUndefined();
  });

  it("ignores whatever the call carries instead of refusing it", async () => {
    for (const args of [{}, { steps: [step()], summary: "g", context: "c" }, { steps: "nonsense" }, { anything: 1 }]) {
      expect(await createPlan.run(ctx, args)).toBe(PLAN_REQUESTED);
    }
    expect(logged).toEqual([]);
  });

  it("says in its description that the app asks for the summary, then the steps", () => {
    const description = (createPlan.definition as any).function.description;
    expect(description).toContain("with no arguments");
    expect(description).toMatch(/handoff summary .* then for the plan's goal and steps/);
  });

  it("is a change and is offered in chat (not an answer tool)", () => {
    expect(createPlan.effect).toBe("change");
    expect(createPlan.onlyIn).toBeUndefined();
  });
});

describe("the plan instructions in the chat's prompt", () => {
  it("keep the plain sentences before the call", () => {
    expect(planInstructions).toContain("Before calling create_plan, write two or three plain sentences to the user");
    expect(planInstructions).toContain("what is wrong or missing as they see it");
    expect(planInstructions).toContain("Use no file names or internal names unless the user used them");
  });

  it("say the call carries no steps, and the summary comes before the steps", () => {
    expect(planInstructions).toContain("call create_plan once, with no arguments");
    expect(planInstructions).toContain("any arguments are ignored");
    expect(planInstructions).toMatch(/first asks you for a handoff summary .* then asks you for the plan's goal and steps/);
    expect(planInstructions).toContain("a proposal the user decides on");
  });

  it("no longer carry the step-writing guidance, which moved to the steps turn's instruction", () => {
    expect(planInstructions).not.toContain("One step is one change with one check");
    expect(planInstructions).not.toContain("Make a stuck step retry twice");
    expect(planInstructions).not.toContain("`context`");
    expect(planInstructions).not.toContain(PLAN_STEPS_TOOL);
    expect(planInstructions).not.toMatch(/\bUI\b|page tool|5170|5173|inspect_page/i);
  });
});

describe(PLAN_STEPS_TOOL, () => {
  it("accepts steps with a summary and text", async () => {
    expect(await run({ steps: [step(), step({ summary: "Add a test" })] })).toBe(PLAN_STEPS_ANSWER);
    expect(await run({ steps: [step()] })).toBe(PLAN_STEPS_ANSWER);
  });

  it("is an answer tool for the steps turn only, and changes nothing itself", () => {
    expect(writeSteps.onlyIn).toBe("planSteps");
    expect(writeSteps.effect).toBe("none");
  });

  it("reads the goal, steps and context trimmed, and ignores fields it doesn't know", () => {
    const read = readPlanSteps({ summary: " Retry stuck steps. ", steps: [step({ text: " t ", summary: " s " })], context: "  see agent.ts ", extra: 1 });
    expect(read).toEqual({ plan: { summary: "Retry stuck steps.", steps: [{ summary: "s", text: "t" }], context: "see agent.ts", over: [] } });
    expect(readPlanSteps({ summary: "g", steps: [step()], context: "  " })).toMatchObject({ plan: { context: null } });
  });

  it("refuses a plan with no goal (missing, blank, null or not text) and says what to write", async () => {
    for (const args of [{ steps: [step()] }, { steps: [step()], summary: undefined }, { steps: [step()], summary: null }, { steps: [step()], summary: "" }, { steps: [step()], summary: "   " }, { steps: [step()], summary: 5 }]) {
      const err = await writeSteps.run(ctx, args).catch((e) => e);
      expect(err).toBeInstanceOf(ToolError);
      expect(err.message).toMatch(/the plan has no goal/);
      expect(err.message).toMatch(/one plain sentence saying what will be different for the user once the plan is done/);
      expect(err.message).toContain(`call ${PLAN_STEPS_TOOL} again`);
    }
    expect(logged).toEqual([]);
  });

  it("refuses a plan summary far over its guideline", async () => {
    await expect(run({ steps: [step()], summary: "x".repeat(REFUSE_PLAN_SUMMARY_CHARS + 1) })).rejects.toThrow(/one short sentence/);
  });

  it("refuses a step without a summary, and says what to add", async () => {
    const err = await run({ steps: [step(), { text: "Do the thing" }] }).catch((e) => e);
    expect(err).toBeInstanceOf(ToolError);
    expect(err.message).toMatch(/step 2 has no summary/);
    expect(err.message).toMatch(/Make a stuck step retry twice/);
    await expect(run({ steps: [step({ summary: "  " })] })).rejects.toThrow(/step 1 has no summary/);
    await expect(run({ steps: ["just a string"] })).rejects.toThrow(/step 1 has no summary/);
  });

  it("saves a summary over 80 characters, tells the model, and logs it", async () => {
    expect(MAX_STEP_SUMMARY_CHARS).toBe(80);
    const out = await run({ steps: [step({ summary: "x".repeat(81) })] });
    expect(out).toMatch(/^Steps received\. Longer than the guideline.*step 1 summary 81 characters \(guideline 80\)/);
    expect(logged).toEqual([{ event: "plan.over_guideline", fields: { steps: 1, refused: false, over: [{ step: 1, field: "summary", chars: 81, limit: 80 }] } }]);
  });

  it("says nothing and logs nothing for a summary of exactly 80", async () => {
    expect(await run({ steps: [step({ summary: "x".repeat(80) })] })).toBe(PLAN_STEPS_ANSWER);
    expect(logged).toEqual([]);
  });

  it("refuses a step without text, and says to give both fields", async () => {
    await expect(run({ steps: [{ summary: "Add a test" }] })).rejects.toThrow(/step 1 has no text; give each step \{summary, text\}/);
    await expect(run({ steps: [step({ text: " " })] })).rejects.toThrow(/no text/);
  });

  it("saves a step of exactly 600 characters without a word or a log line", async () => {
    expect(MAX_STEP_CHARS).toBe(600);
    expect(await run({ steps: [step({ text: "t".repeat(600) })] })).toBe(PLAN_STEPS_ANSWER);
    expect(logged).toEqual([]);
  });

  it("saves a step of 601 characters, tells the model it was long, and logs the length, not the words", async () => {
    const out = await run({ steps: [step(), step({ text: "secret words ".repeat(60) })] });
    expect(out).toBe("Steps received. Longer than the guideline (shorter is easier to check): step 2 text 780 characters (guideline 600).");
    expect(logged).toEqual([{ event: "plan.over_guideline", fields: { steps: 2, refused: false, over: [{ step: 2, field: "text", chars: 780, limit: 600 }] } }]);
    expect(JSON.stringify(logged)).not.toContain("secret");
  });

  it("writes one log line for a call with several things over, including the plan summary", async () => {
    const out = await run({ steps: [step({ text: "a".repeat(700) }), step({ summary: "b".repeat(90), text: "c".repeat(650) })], summary: "d".repeat(250) });
    expect(out).toMatch(/step 1 text 700 characters \(guideline 600\); step 2 text 650 characters \(guideline 600\); step 2 summary 90 characters \(guideline 80\); plan summary 250 characters \(guideline 200\)/);
    expect(logged).toHaveLength(1);
    expect(logged[0].fields.over).toEqual([
      { step: 1, field: "text", chars: 700, limit: 600 },
      { step: 2, field: "text", chars: 650, limit: 600 },
      { step: 2, field: "summary", chars: 90, limit: 80 },
      { field: "planSummary", chars: 250, limit: 200 },
    ]);
  });

  it("refuses a runaway step, and logs it as refused", async () => {
    const err = await run({ steps: [step({ text: "t".repeat(REFUSE_STEP_CHARS + 1) })] }).catch((e) => e);
    expect(err).toBeInstanceOf(ToolError);
    expect(err.message).toMatch(/step 1 text is 3001 characters, far over the 600 guideline; split it into several steps/);
    expect(logged[0].fields).toMatchObject({ steps: 1, refused: true, over: [{ step: 1, field: "text", chars: 3001, limit: 600 }] });
    const long = await run({ steps: [step({ summary: "s".repeat(REFUSE_STEP_SUMMARY_CHARS + 1) })] }).catch((e) => e);
    expect(long.message).toMatch(/step 1 summary is 401 characters; make it a short to-do line/);
  });

  it("does not log a call that is refused for its shape alone", async () => {
    await run({ steps: [{ summary: "Add a test" }] }).catch(() => {});
    await run({ steps: Array.from({ length: 13 }, () => step()) }).catch(() => {});
    expect(logged).toEqual([]);
  });

  it("keeps the 12-step cap and needs at least one step", async () => {
    await expect(run({ steps: Array.from({ length: 12 }, () => step()) })).resolves.toBe(PLAN_STEPS_ANSWER);
    await expect(run({ steps: Array.from({ length: 13 }, () => step()) })).rejects.toThrow(/at most 12 steps; merge some/);
    await expect(run({ steps: [] })).rejects.toThrow(/non-empty/);
    await expect(run({})).rejects.toThrow(/non-empty/);
  });

  it("asks for today's fields: goal, steps with summary and text, and optional context", () => {
    const params = (writeSteps.definition as any).function.parameters;
    expect(params.required).toEqual(["summary", "steps"]);
    expect(params.properties.steps.items.required).toEqual(["summary", "text"]);
    expect(params.properties.summary.description).toContain("phrased in the user's own terms");
    expect(params.properties.context.description).toContain("Label decisions the plan itself made separately");
    expect(params.properties.context.description).toContain("plan writer's notes");
  });
});
