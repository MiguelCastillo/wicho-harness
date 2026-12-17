// report_step_check: the step check's answer, with "is the step done" as a
// fixed field and what it still needs beside it (see STEP_CHECK_TOOL in
// shared/harness/plan.ts for why). An answer tool: offered only to the
// check's own model call (onlyIn), never in chat or a step's replies. The
// server only checks the call and tells the model what to fix; the plan
// runner reads the answer from the call itself.

import { MAX_CHECK_MISSING_CHARS, MAX_VERDICT_REASON_CHARS, STEP_CHECK_TOOL, readStepCheck } from "../../shared/harness/index.ts";
import { ToolError, type ToolSpec, fn } from "./toolkit.ts";

export const STEP_CHECK_ANSWER = "Check recorded.";

export const STEP_CHECK_TOOLS: ToolSpec[] = [
  {
    name: STEP_CHECK_TOOL,
    group: "plan",
    // The server only checks the arguments; nothing outside the check changes.
    effect: "none",
    onlyIn: "stepCheck",
    label: "Report step check",
    summary: "Says whether a plan step is done, and what it still needs if not.",
    definition: fn(
      STEP_CHECK_TOOL,
      "Answer the step check, after reading what you need. Call it once, on its own with no other tool call " +
        "beside it, as the last thing you do.",
      {
        type: "object",
        properties: {
          done: { type: "boolean", description: "True if the step's changes do what the step says; false if anything is missing or wrong." },
          missing: {
            type: "string",
            description: `Required when done is false, left out when true: what the step still needs, under ${MAX_CHECK_MISSING_CHARS} characters.`,
          },
          reason: { type: "string", description: `One short sentence on why, under ${MAX_VERDICT_REASON_CHARS} characters.` },
        },
        required: ["done", "reason"],
      },
    ),
    async run(_ctx, args) {
      const read = readStepCheck(args);
      if ("error" in read) throw new ToolError(read.error);
      return STEP_CHECK_ANSWER;
    },
  },
];
