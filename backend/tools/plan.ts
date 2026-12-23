// create_plan: the model asks for a plan for a task that changes files. Small
// models say they're done when they aren't, so chat runs the plan one step per
// turn and checks each step (see frontend/components/plan/Plan.tsx). The rules
// for when plans are made and who marks steps done are in docs/guide.md, "How
// plans work".
//
// The call carries no steps. Inside it the app asks the model for the handoff
// summary first, then for the steps with that summary in view, answered with
// write_plan_steps (PLAN_STEPS_TOOL, below), and only then saves the plan, so
// the card and Run appear once both exist. Why that order: step models follow
// a step's text over the plan's context, and steps written before the summary
// lost requirements the summary carried. The step-writing guidance lives in
// that turn's own instruction (content/prompts/plan-steps-instructions.md).

import { log } from "../platform/log.ts";
import {
  MAX_PLAN_STEPS,
  MAX_STEP_CHARS,
  MAX_STEP_SUMMARY_CHARS,
  PLAN_STEPS_TOOL,
  type PlanOver,
  planOverNote,
  readPlanSteps,
} from "../../shared/harness/index.ts";
import { ToolError, type ToolSpec, fn } from "./toolkit.ts";

// One line per steps answer that had anything over its guideline, `refused`
// when it was past a hard limit as well. No step text, summary or context:
// only where and how long.
function logOver(over: PlanOver[], steps: number, refused: boolean): void {
  if (over.length) log("plan.over_guideline", { steps, refused, over });
}

// When to plan is a matter of working style, so it is the persona's to say
// (personas/Builder.md says it); the mechanics below stay fixed.
// The tool that makes a plan. A plan step's request is built without it.
export const PLAN_TOOL = "create_plan";

// What create_plan's own run answers. The harness does the work inside the
// call (the summary turn, then the steps turn, then the save) and gives the
// model its own result in place of this one.
export const PLAN_REQUESTED =
  "Plan requested: the app asks you next for the handoff summary, then for the steps, and saves the plan.";

// Why the plain sentences before the call: the user reads them, not the plan's
// internals, so they say what changes for the user in the user's words.
export const planInstructions =
  "Before calling create_plan, write two or three plain sentences to the user, as if to someone who hasn't read the code: " +
  "what is wrong or missing as they see it, what will look or work differently afterwards, and what stays the same. " +
  "Use no file names or internal names unless the user used them. " +
  "To make a plan, call create_plan once, with no arguments: it carries no steps, and any arguments are ignored. " +
  "Inside that call the app first asks you for a handoff summary of the conversation, then asks you for the plan's goal and steps " +
  "with that summary in view, and saves the plan; the user sees it with Run only once both are written. " +
  "Each step starts without the chat, and the plan's stored context is that summary. " +
  "A create_plan call while a plan is underway goes the same way, and the new plan is a proposal the user decides on. " +
  "After the call, reply with one plain line pointing at the plan. " +
  "When a message says \"Do step N\", do only that step, then reply with one line saying what you changed.";

const createPlan: ToolSpec = {
  name: PLAN_TOOL,
  group: "plan",
  effect: "change",
  label: "Plan tasks",
  summary: "Make a plan for a task: the app writes the handoff summary, then the steps, as a checklist that chat runs and checks one step at a time.",
  definition: fn(
    "create_plan",
    "Make a plan for the current task, or propose a new one for a plan that is underway. Call it once, with no " +
      "arguments. Inside the call the app asks you for a handoff summary of the conversation, then for the plan's " +
      "goal and steps, and saves the plan; chat shows it as a checklist, runs one step per turn and checks each step.",
    { type: "object", properties: {} },
  ),
  // Whatever the call carries is ignored: the steps come from the steps turn.
  async run() {
    return PLAN_REQUESTED;
  },
};

export const PLAN_TOOLS = [createPlan];

// What a steps answer that worked is told. The harness reads the plan from the
// call itself (readPlanSteps) and saves it; this only ends the turn.
export const PLAN_STEPS_ANSWER = "Steps received.";

// write_plan_steps: the steps turn's answer, with the goal, the steps and the
// plan writer's notes as fixed fields. An answer tool: offered only in that
// turn (onlyIn "planSteps"), never in a chat's tool list or a step's. The
// server only checks the call and tells the model what to fix; the harness
// reads the plan from the call itself.
export const PLAN_STEPS_TOOLS: ToolSpec[] = [
  {
    name: PLAN_STEPS_TOOL,
    group: "plan",
    // The server only checks the arguments; the harness saves the plan.
    effect: "none",
    onlyIn: "planSteps",
    label: "Write a plan's steps",
    summary: "Writes the goal, steps and notes of the plan a create_plan call asked for, after its handoff summary.",
    definition: fn(
      PLAN_STEPS_TOOL,
      "Write the plan create_plan asked for: its goal, its steps in order, and your notes for the steps. Call it " +
        "once, on its own with no other tool call beside it.",
      {
        type: "object",
        properties: {
          summary: {
            type: "string",
            description:
              "Required. The goal: one plain sentence saying what will be different for the user once the plan is done, phrased in the user's own terms. Don't list steps in it. It is shown on the plan card and titles the thread; steps are not told it.",
          },
          steps: {
            type: "array",
            description: `The steps in order, at most ${MAX_PLAN_STEPS}.`,
            items: {
              type: "object",
              properties: {
                summary: {
                  type: "string",
                  description:
                    `The to-do line the user reads: a short imperative phrase, at most about 8 words (aim for ${MAX_STEP_SUMMARY_CHARS} characters max), ` +
                    'saying what gets done, no file paths unless the step is about one. E.g. "Make a stuck step retry twice", ' +
                    '"Stop asking before making a worktree", "Repair chats with unfinished calls".',
                },
                text: {
                  type: "string",
                  description: `The instruction for this step: what it changes, written so someone could check it from the diff alone. Aim for at most ${MAX_STEP_CHARS} characters; a longer step is saved but harder to check, so split it.`,
                },
              },
              required: ["summary", "text"],
            },
          },
          context: {
            type: "string",
            description:
              "Optional. What the steps need that the handoff summary leaves out, stored under it as the plan writer's notes. Label decisions the plan itself made separately from what the user stated, so a decision is never presented to a step as a user requirement.",
          },
        },
        required: ["summary", "steps"],
      },
    ),
    async run(_ctx, args) {
      const read = readPlanSteps(args);
      if ("error" in read) {
        if (read.over) logOver(read.over, read.steps ?? 0, true);
        throw new ToolError(read.error);
      }
      const { plan } = read;
      logOver(plan.over, plan.steps.length, false);
      const note = planOverNote(plan.over);
      return note ? `${PLAN_STEPS_ANSWER} ${note}` : PLAN_STEPS_ANSWER;
    },
  },
];
