// report_step_result: how a plan step's own reply says how it ended, as fixed
// fields (see STEP_RESULT_TOOL in shared/harness/plan.ts for why): finished,
// or blocked with a question for the user. An answer tool: offered in every
// plan step reply, with the step check on or off (onlyIn "stepResult", which
// runnerReply adds to every step request), never in chat or a check. The
// server only checks the call and tells the model what to fix; the plan
// runner reads the result from the call itself (stepResult).

import { MAX_STEP_QUESTION_CHARS, STEP_RESULT_TOOL, readStepResult } from "../../shared/harness/index.ts";
import { ToolError, type ToolSpec, fn } from "./toolkit.ts";

export const STEP_FINISHED_ANSWER =
  "Recorded: this step finished. It counts only as the only tool call of its round. Make no more changes; " +
  "write your closing reply now.";

export const STEP_BLOCKED_ANSWER =
  "Recorded: this step is blocked. It counts only as the only tool call of its round; the step then waits for " +
  "the user's answer once this reply ends. Change nothing more and end your reply saying why it's blocked.";

export const STEP_RESULT_TOOLS: ToolSpec[] = [
  {
    name: STEP_RESULT_TOOL,
    group: "plan",
    // The server only checks the arguments; nothing outside the reply changes.
    effect: "none",
    onlyIn: "stepResult",
    label: "Report how a plan step ended",
    summary: "Says a plan step finished, or is blocked and asks the user, so the plan never moves past an unfinished step.",
    definition: fn(
      STEP_RESULT_TOOL,
      "Say how this plan step ended. finished: true when its work is done and checked; then write your closing " +
        "reply. finished: false when you can't do it as written or it needs the user's choice, with question for " +
        "the user; the step then stops and waits for the answer, and the plan doesn't go on. Call it once, on its " +
        "own with no other tool call beside it. Only this call says how the step ended, never words in your reply.",
      {
        type: "object",
        properties: {
          finished: { type: "boolean", description: "true if the step's work is finished; false if it is blocked." },
          question: {
            type: "string",
            description:
              `Only when finished is false: one short sentence for the user, with the options, under ${MAX_STEP_QUESTION_CHARS} characters.`,
          },
        },
        required: ["finished"],
      },
    ),
    async run(_ctx, args) {
      const read = readStepResult(args);
      if ("error" in read) throw new ToolError(read.error);
      return read.result.finished ? STEP_FINISHED_ANSWER : STEP_BLOCKED_ANSWER;
    },
  },
];
