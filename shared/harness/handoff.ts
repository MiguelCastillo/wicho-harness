// The plan handoff: right after a chat reply saves a plan with create_plan,
// the model is asked once for a handoff summary of the conversation (the text
// of prompts/plan-handoff-instructions.md, read by the server through
// Host.handoffInstruction), and that summary becomes the plan's stored context,
// which every step gets in place of the chat. The steps start without the
// chat, so what the user asked for, agreed to and rejected has to be written
// down here, word for word where it matters.
//
// The turn loop (agent.ts, handoffInReply) asks for it the way a compaction
// inside a reply does: the instruction as a message, then the model's
// summary, both marked `handoff`, through the same request as the reply's
// (system prompt, tools, step reports), with tool calls refused
// (HANDOFF_REFUSAL) and an output limit (compactReplyLimit). It is not a
// compaction: the history start never moves for it. A proposal for an
// underway plan, a plan step and a side question get no handoff.
//
// Where its messages go afterwards (isHandoff marks them):
//   - Requests: only the handoff's own request sends them. Every later one
//     (the chat's next reply, a side question, a compaction) leaves them out
//     (runTurn's toSend): the conversation they summarize is still there, and
//     the summary already lives in the plan's stored context, so sending it
//     again would only repeat it, with an instruction that says not to work.
//   - Plan steps: never sent the chat (runPlan's `from`), only the stored
//     context through stepPrompt, so a step gets the summary once.
//   - The page: like a compaction's request and summary, neither is drawn as
//     a bubble; the summary shows in the plan card's Context. While it is
//     written, the plan reply's live line says so (HANDOFF_TEXT in
//     frontend/state/liveLine.ts). Nothing is drawn that could later be
//     hidden, so a failed handoff taken back out removes nothing from screen.
//     It is the app's message, never the user's: no Edit, no Resend, no pin.
//   - The steps turn that follows (agent.ts, planStepsInReply) is marked
//     `handoff` too, so all of the above holds for it as well; its messages
//     also carry `handoffSteps`, so the live line says "Writing the steps…"
//     (STEPS_TEXT) instead (handoffPart). The plan card appears only once the
//     steps are saved, after both turns.
// No React in this file.

import type { ChatMessage } from "../types/index.ts";

// Whether a message is part of a plan's handoff turn: its request, the
// model's summary, or a refused call.
export const isHandoff = (m: Pick<ChatMessage, "handoff">): boolean => m.handoff === true;

// Which of create_plan's two turns a message belongs to: "summary" (the
// handoff summary, first), "steps" (the steps turn, second, also marked
// `handoffSteps`), or null for any other message. Only for saying which part
// is being written; everything else treats both alike (isHandoff).
export const handoffPart = (m: Pick<ChatMessage, "handoff" | "handoffSteps">): "summary" | "steps" | null =>
  !isHandoff(m) ? null : m.handoffSteps === true ? "steps" : "summary";

// What the model is told when it tries a tool while writing the handoff summary.
export const HANDOFF_REFUSAL = "Tools aren't available while you write the handoff summary. Write it from what you already know.";

// The heading the model's own create_plan context goes under, after the summary.
export const PLAN_WRITER_NOTES_HEADING = "## The plan writer's notes";

// The plan's stored context once the handoff got a summary: the summary, then
// the model's own create_plan context under its heading (left out when the
// model gave none).
export function handoffContext(summary: string, writerContext: string | null): string {
  const notes = writerContext?.trim();
  return notes ? `${summary.trim()}\n\n${PLAN_WRITER_NOTES_HEADING}\n\n${notes}` : summary.trim();
}

// The plan's stored context when the handoff failed: one plain line saying so
// and why, then the model's own create_plan context as it gave it. Never
// silent: a step that reads it knows the summary is missing.
export function handoffFailedContext(why: string, writerContext: string | null): string {
  const notes = writerContext?.trim();
  return notes
    ? `The handoff summary failed (${why}), so this is only the plan writer's own context.\n\n${notes}`
    : `The handoff summary failed (${why}), and the plan writer gave no context.`;
}
