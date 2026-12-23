// Which turn draws the project-instructions line: the first user message (not a
// side question, not a plan step, not a verification correction, a check-in,
// a retry note or a plan handoff request) at or after the context start, which
// a compaction moves to its request (and resets the saved project
// instructions), so it is drawn again from there. Returns that turn's `start`,
// or undefined.
export function projectLineTurnStart(
  turns: { start: number; parts: { role: string; aside?: boolean; planStep?: unknown; answerCheck?: unknown; checkIn?: true; retryNote?: true; handoff?: true }[] }[],
  contextStart: number,
): number | undefined {
  return turns.find(
    (t) =>
      t.start >= contextStart &&
      t.parts[0].role === "user" &&
      !t.parts[0].aside &&
      !t.parts[0].planStep &&
      !t.parts[0].answerCheck &&
      !t.parts[0].checkIn &&
      !t.parts[0].retryNote &&
      !t.parts[0].handoff,
  )?.start;
}
