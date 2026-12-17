// The step check's answer, as a faked model gives it in tests: a
// report_step_check call alone in its round (reviewStep reads nothing else).
import { STEP_CHECK_TOOL } from "../../plan.ts";

// What the server sends as step.answerDefinitions.stepCheck, enough for the
// harness: it only passes the definitions on.
export const CHECK_ANSWER_DEFINITIONS = [{ type: "function", function: { name: STEP_CHECK_TOOL } }];

let n = 0;

// "DONE" is done; "MISSING: <what>" is not done with that missing. Anything
// else is a test mistake.
export function checkCall(said: string) {
  const missing = said.match(/^MISSING:\s*(.+)$/s);
  if (said !== "DONE" && !missing) throw new Error(`a check answer is DONE or MISSING: <what>, not ${JSON.stringify(said)}`);
  const args = missing ? { done: false, missing: missing[1].trim(), reason: "It isn't there." } : { done: true, reason: "The code does it." };
  return { toolCalls: [{ id: `check${++n}`, name: STEP_CHECK_TOOL, arguments: JSON.stringify(args) }] };
}
