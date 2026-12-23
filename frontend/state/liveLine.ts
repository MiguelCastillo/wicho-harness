// What the one live line says while a reply is still running. It says what the
// model is doing now, never something already drawn above it in the chat:
//   - a tool call is running: "Running" and that call's title (see
//     toolCallTitle.ts), or "Working…" when Show steps is off, since a call is
//     a step;
//   - the reply called create_plan and the app is writing the plan's two
//     turns (`handingOff`: shared/harness/handoff.ts, handoffPart; neither
//     turn is drawn, so the plan reply's own line says which one runs):
//     "Writing the handoff summary…" during the first, "Writing the steps…"
//     during the second, with `writingAnswer` false;
//   - the server puts the "verifying" mark on the newest round (`answerChecking`,
//     set by the harness only while verification runs):
//     "Verifying response…", with `writingAnswer` false so the speed is hidden;
//   - the newest round is writing text: "Model is replying…";
//   - otherwise: the latest non-empty line of the newest round's thinking
//     (markdown marks stripped), the same for every connection, or
//     "Thinking…" before the round has any thinking text. Tapped open, the
//     row shows only this line, never the rest of the thinking.
// `writingAnswer` is true while the newest round has text and no tool calls
// yet (the calls arrive when its stream ends, so it may still be the text
// before them); the caller uses it to show the streaming speed.

import type { ChatMessage } from "../../shared/types/index.ts";
import { shownCalls } from "../../shared/harness/index.ts";
import { toolCallTitle } from "../lib/toolCallTitle.ts";

export const THINKING_TEXT = "Thinking…";
export const WRITING_TEXT = "Model is replying…";
export const WORKING_TEXT = "Working…";
export const CHECKING_TEXT = "Verifying response…";
export const HANDOFF_TEXT = "Writing the handoff summary…";
export const STEPS_TEXT = "Writing the steps…";

export interface LiveLine {
  text: string;
  writingAnswer: boolean;
}

export interface LiveLineOptions {
  // Show steps is on: a running call may be named.
  showCalls?: boolean;
  // Whether a call has its result yet.
  hasResult?: (callId: string) => boolean;
  // Which of the plan's two turns (not drawn) is being written after this
  // reply's create_plan call: the handoff summary, then the steps.
  handingOff?: "summary" | "steps" | null;
}

// `parts` are the messages of one reply; only assistant messages are rounds.
export function liveLine(parts: ChatMessage[], opts: LiveLineOptions = {}): LiveLine {
  if (opts.handingOff === "summary") return { text: HANDOFF_TEXT, writingAnswer: false };
  if (opts.handingOff === "steps") return { text: STEPS_TEXT, writingAnswer: false };
  const rounds = parts.filter((m) => m.role === "assistant");
  const newest = rounds[rounds.length - 1];
  if (newest?.answerChecking) return { text: CHECKING_TEXT, writingAnswer: false };
  const calls = shownCalls(newest?.toolCalls);
  const writingAnswer = !!newest && !!newest.content.trim() && calls.length === 0;
  const running = calls.find((c) => !opts.hasResult?.(c.id));
  if (running) return { text: opts.showCalls ? `Running ${toolCallTitle(running)}` : WORKING_TEXT, writingAnswer };
  if (writingAnswer) return { text: WRITING_TEXT, writingAnswer };
  if (newest?.reasoning) {
    const last = newest.reasoning.trim().split("\n").filter((l) => l.trim()).pop();
    if (last) return { text: last.replace(/^[*#\s]+|[*\s]+$/g, ""), writingAnswer };
  }
  return { text: THINKING_TEXT, writingAnswer };
}
