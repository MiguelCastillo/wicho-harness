// The one line that names a tool call: its tool and what it works on, for
// example `read_file frontend/components/chat/Chat.tsx`. It is the title of the call's row in the
// steps, and what the live line says while that call runs.

import type { ToolCall } from "../../shared/types/index.ts";
import { STEP_CHECK_TOOL, STEP_QUESTION_TOOL, STEP_RESULT_TOOL, STEP_VERDICT_TOOL } from "../../shared/harness/index.ts";

// A plan step's answer tools say their fixed fields in words: the verdict's
// two answers, the check's result, the question asked, how the step ended. A field that isn't
// there (or isn't the right type) is left out, as the tool refuses it anyway.
function answerTarget(name: string, args: any): string | null {
  if (name === STEP_VERDICT_TOOL) {
    const said: string[] = [];
    if (typeof args.check_was_right === "boolean") said.push(args.check_was_right ? "check was right" : "check was wrong");
    if (typeof args.step_done_now === "boolean") said.push(args.step_done_now ? "step done now" : "step not done now");
    return said.join(", ");
  }
  if (name === STEP_CHECK_TOOL) {
    if (typeof args.done !== "boolean") return "";
    return args.done ? "done" : `not done${typeof args.missing === "string" && args.missing.trim() ? `: ${args.missing.trim()}` : ""}`;
  }
  if (name === STEP_QUESTION_TOOL) return typeof args.question === "string" ? args.question.trim() : "";
  if (name === STEP_RESULT_TOOL) {
    if (typeof args.finished !== "boolean") return "";
    if (args.finished) return "finished";
    return `blocked${typeof args.question === "string" && args.question.trim() ? `: ${args.question.trim()}` : ""}`;
  }
  return null;
}

export function toolCallTitle(call: ToolCall): string {
  let args: any = {};
  try {
    args = JSON.parse(call.arguments || "{}");
  } catch {
    // Shown without its target; the server reports the bad JSON to the model.
  }
  args = args && typeof args === "object" ? args : {};
  const answer = answerTarget(call.name, args);
  if (answer !== null) return `${call.name}${answer ? ` ${answer}` : ""}`;
  // find_files and grep take a pattern, web_search a query; show it along with
  // where they looked. run_command shows its command, fetch_url its URL,
  // locate_path what it's looking for. load_skill shows the skill's name.
  const term = args.pattern ?? args.query;
  const target =
    args.command !== undefined || args.url !== undefined || args.description !== undefined
      ? String(args.command ?? args.url ?? args.description)
      : term !== undefined
        ? `"${term}"${args.path ? ` in ${args.path}` : ""}`
        : (args.path ?? (call.name === "load_skill" ? (args.name ?? "") : ""));
  return `${call.name}${target ? ` ${target}` : ""}`;
}
