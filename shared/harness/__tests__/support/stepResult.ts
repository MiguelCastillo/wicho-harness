import type { ChatMessage } from "../../../types/index";
import { STEP_RESULT_TOOL } from "../../plan.ts";

// A plan step reply's report that it finished (or is blocked, with a
// question), in its own round, as a step's model makes it: a step is done
// only on this report (AGENTS.md, "A plan step is never skipped"), so a
// scripted reply that should finish its step adds these messages.
export function reported(planStep: string | undefined, id = "result", args: { finished: boolean; question?: string } = { finished: true }): ChatMessage[] {
  return [
    { role: "assistant", content: "", toolCalls: [{ id, name: STEP_RESULT_TOOL, arguments: JSON.stringify(args) }], planStep },
    { role: "tool", toolCallId: id, content: "Result recorded.", planStep },
  ];
}
