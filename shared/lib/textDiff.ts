// Where two recorded request bodies stop matching: the plain comparison the
// wire recordings viewer uses (frontend/components/wire/WireViewer.tsx). It
// reads no vendor field, so it is not a wire's module: a chat sends the same
// conversation again on every turn, so the new request usually matches the
// previous one up to where the turn grows; the first difference is where a
// sent-back thinking changed, a token went missing or the system prompt
// changed. Pure: no React, no I/O.

// How much text each side shows around the first difference: this many
// characters before it, then this many from the point on.
export const DIFF_CONTEXT_CHARS = 40;
export const DIFF_TAIL_CHARS = 16;

export interface TextDiff {
  // Characters the two texts share at their start: the first differing
  // character is at this position in both.
  common: number;
  // Each text's length in characters.
  previousLength: number;
  currentLength: number;
  // The up-to-DIFF_CONTEXT_CHARS characters before the difference, then the
  // up-to-DIFF_TAIL_CHARS from the point on, for each text. A side that ran
  // out has an empty after; both sides are empty when the texts are identical.
  previousBefore: string;
  previousAfter: string;
  currentBefore: string;
  currentAfter: string;
}

// Compares two texts from the start: the first character where they differ (or
// where one runs out), its position, and the little text on each side of it.
export function compareRequests(previous: string, current: string): TextDiff {
  const shared = Math.min(previous.length, current.length);
  let i = 0;
  while (i < shared && previous[i] === current[i]) i++;
  const before = Math.max(0, i - DIFF_CONTEXT_CHARS);
  return {
    common: i,
    previousLength: previous.length,
    currentLength: current.length,
    previousBefore: previous.slice(before, i),
    previousAfter: previous.slice(i, i + DIFF_TAIL_CHARS),
    currentBefore: current.slice(before, i),
    currentAfter: current.slice(i, i + DIFF_TAIL_CHARS),
  };
}