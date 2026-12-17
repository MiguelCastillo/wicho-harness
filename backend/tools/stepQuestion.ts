// ask_step_question: how a blocked plan step's recovery reply asks the user,
// with the question as a fixed field (see STEP_QUESTION_TOOL in
// shared/harness/plan.ts for why). An answer tool: offered only in recovery
// replies (onlyIn), never in chat or any other request. The server only
// checks the call and tells the model what to fix; the plan runner reads the
// question from the call itself (recoveryQuestion) and sets the step waiting.

import { MAX_STEP_QUESTION_CHARS, STEP_QUESTION_TOOL, readStepQuestion } from "../../shared/harness/index.ts";
import { ToolError, type ToolSpec, fn } from "./toolkit.ts";

export const STEP_QUESTION_ANSWER =
  "Question recorded. It counts only as the only tool call of its round; the step then waits for the user's " +
  "answer once this reply ends. Change nothing more and end your reply.";

export const STEP_QUESTION_TOOLS: ToolSpec[] = [
  {
    name: STEP_QUESTION_TOOL,
    group: "plan",
    // The server only checks the arguments; nothing outside the reply changes.
    effect: "none",
    onlyIn: "stepRecovery",
    label: "Ask about a blocked step",
    summary: "When a blocked plan step's fix would discard someone's work or needs a choice, asks the user and waits.",
    definition: fn(
      STEP_QUESTION_TOOL,
      "Ask the user how to unblock this plan step, instead of acting, when the fix would discard someone's work " +
        "or needs a choice. The step stops and waits for the answer. Call it once, on its own with no other tool " +
        "call beside it. Don't call it when you can fix the step safely.",
      {
        type: "object",
        properties: {
          question: {
            type: "string",
            description: `One short sentence for the user, with the options, under ${MAX_STEP_QUESTION_CHARS} characters.`,
          },
        },
        required: ["question"],
      },
    ),
    async run(_ctx, args) {
      const read = readStepQuestion(args);
      if ("error" in read) throw new ToolError(read.error);
      return STEP_QUESTION_ANSWER;
    },
  },
];
