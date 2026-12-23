import type { ChatMessage } from "../../shared/types/index";

// The chat's messages as turns, one bubble each: tool results are left out
// (they show inside their call), and an assistant message joins the turn of
// the assistant message before it, so one reply's rounds share a bubble. A
// new turn starts at the history start, between a side question's answer and
// the plan's reply, and on each side of a compaction's summary: the summary is
// drawn as the compaction's one line, never in a bubble, so a plan step's next
// round after it (a step that compacted in the middle of its reply) must not
// be folded into the summary's turn and hidden with it. A plan handoff's
// messages (shared/harness/handoff.ts) never share a turn with others either:
// its turns are not drawn, and the reply before them must stay whole. `start`
// is each turn's first message index, to place the divider.
export function groupTurns(messages: ChatMessage[], historyStart: number): { parts: ChatMessage[]; start: number }[] {
  const grouped: { parts: ChatMessage[]; start: number }[] = [];
  messages.forEach((m, i) => {
    if (m.role === "tool") return;
    const prev = grouped[grouped.length - 1];
    if (
      m.role === "assistant" &&
      prev?.parts[0].role === "assistant" &&
      !prev.parts[0].aside === !m.aside &&
      !prev.parts[0].compaction === !m.compaction &&
      !prev.parts[0].handoff === !m.handoff &&
      i !== historyStart
    )
      prev.parts.push(m);
    else grouped.push({ parts: [m], start: i });
  });
  return grouped;
}

// Whether a plan step's own compaction (its request at `start`, marked with
// the step's id) is finished: the step has moved on to a message that is not
// part of the compaction. The chat's history start never moves for it, so it
// can't say this as it does for a chat's compaction. A compaction that got no
// summary is taken back out by the harness, so it is never left in progress.
export function stepCompactionDone(messages: ChatMessage[], start: number, stepId: string): boolean {
  return messages.slice(start + 1).some((m) => m.planStep === stepId && !m.compaction);
}
