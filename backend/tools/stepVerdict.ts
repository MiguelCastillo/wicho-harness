// report_step_verdict: the model's answer after a plan step's check failed,
// with "was the check right" and "is the step done now" as separate fields
// (see STEP_VERDICT_TOOL in shared/harness/plan.ts for why). An answer tool:
// offered only in that reply (onlyIn), never in chat or any other request.
// The server only checks the call and tells the model what to fix; the plan
// runner reads the verdict from the call itself (weighDispute).

import { MAX_VERDICT_REASON_CHARS, STEP_VERDICT_TOOL, readStepVerdict } from "../../shared/harness/index.ts";
import { ToolError, type ToolSpec, fn } from "./toolkit.ts";

export const STEP_VERDICT_ANSWER = "Verdict recorded.";

export const STEP_VERDICT_TOOLS: ToolSpec[] = [
  {
    name: STEP_VERDICT_TOOL,
    group: "plan",
    // The server only checks the arguments; nothing outside the reply changes.
    effect: "none",
    onlyIn: "stepDispute",
    label: "Report step verdict",
    summary: "After a step's check fails, says whether the check was right and whether the step is done now.",
    definition: fn(
      STEP_VERDICT_TOOL,
      "Answer a failed step check, after reading the files and quoting the lines that settle it. Call it once, " +
        "on its own with no other tool call beside it, as the last thing in your reply, after any fix.",
      {
        type: "object",
        properties: {
          check_was_right: {
            type: "boolean",
            description: "True if the check's finding was right when it ran (the step was not done then).",
          },
          step_done_now: {
            type: "boolean",
            description: "True if the step is done now, after any fix you made in this reply.",
          },
          reason: { type: "string", description: `One short sentence on why, under ${MAX_VERDICT_REASON_CHARS} characters.` },
        },
        required: ["check_was_right", "step_done_now", "reason"],
      },
    ),
    async run(_ctx, args) {
      const read = readStepVerdict(args);
      if ("error" in read) throw new ToolError(read.error);
      return STEP_VERDICT_ANSWER;
    },
  },
];
