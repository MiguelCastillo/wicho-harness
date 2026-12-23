// The steps turn of a create_plan call, for tests that make a plan through
// runTurn: the answer tool's definition (as the server's
// answerDefinitions.planSteps would hand it), the instruction the host gives,
// and a model round that answers with the tool.

import { PLAN_STEPS_TOOL } from "../../plan.ts";

export const PLAN_STEPS_DEFINITIONS = [{ type: "function", function: { name: PLAN_STEPS_TOOL } }];

export const STEPS_INSTRUCTION = "Write the plan's steps.";

// A host member that gives the steps instruction.
export const planStepsInstruction = async () => STEPS_INSTRUCTION;

// A round that answers the steps turn with these fields.
export const writesSteps = (args: object, id = "w1") => async () => ({
  toolCalls: [{ id, name: PLAN_STEPS_TOOL, arguments: JSON.stringify(args) }],
  usage: undefined,
});
