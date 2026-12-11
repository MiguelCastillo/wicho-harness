// The signals: calls a model makes when it is going round in circles, such as
// reading again lines of a file it can still see. Each kind is one entry in VIOLATIONS:
// a name, how to tell it from a call and the state the progress watch
// (progress.ts) recorded before it, the note that goes with the call's result,
// and what a check-in about it says and asks. More kinds are added here as
// they are learned.
//
// A signal is feedback, never a stop. The watch keeps a score per kind (+1 per
// hit, back to 0 after FEEDBACK_DECAY_CALLS calls with no hit): the first
// hits get the note, the next one a check-in built from the kind's fact and
// request. Nothing here knows about scores; it only says what a hit is and
// how to word it.
//
// Pure, with no React and no knowledge of any language: detection only
// compares a call with the calls and results recorded before it.
//
// One call is at most one violation: the first entry that matches wins.

import type { ToolCall } from "../types/index.ts";
import { isNoteTool } from "./replyNotes.ts";

// What a kind looks at: the call, its result, and the state recorded before
// this call (so a call never matches itself).
export type ViolationState = {
  call: ToolCall;
  // The call's key (callKey in helpers.ts, as the repeat guard uses).
  key: string;
  result: string;
  // The call's path argument ("" when it has none).
  path: string;
  // The result is an error.
  failed: boolean;
  // The call failed (an Error: result or a non-zero exit) and ran: its result
  // with numbers and timings taken out (failurePrint in progress.ts), else null.
  failure: string | null;
  // Failures seen before this call (as `failure`) that no later success of
  // the same call has cleared, each with the calls that gave it.
  failures: ReadonlyMap<string, ReadonlySet<string>>;
  // Path -> successful writes and edits of it so far.
  versions: ReadonlyMap<string, number>;
  // A read_file call's lines, from its result's "(lines S-E of T)" header
  // (readLines in progress.ts; no header is the whole file), else null.
  lines: LineRange | null;
  // Path -> the lines shown by the model's read_file calls of it since its
  // last write whose results it can still see (a read whose result was
  // dropped from the request, or that was cut off or empty, is not here),
  // each with how many calls ago that read was.
  seenLines: ReadonlyMap<string, readonly SeenLines[]>;
  // Keys of the calls made since the last successful disk-changing call
  // (CHANGES_DISK in helpers.ts), failed and refused ones included.
  calledSince: ReadonlySet<string>;
  // Keys of the calls whose latest run gave a result the model could use: not
  // cut off, empty or failed (resultUnusable in progress.ts). A call refused
  // before it ran doesn't change it.
  usable: ReadonlySet<string>;
  // Calls in a row, this one included, whose results all matched earlier ones
  // (resultPrint in progress.ts) since the last nothing-new hit; 0 when this
  // call brought something new or doesn't count either way (a successful
  // edit, a note, a call refused before it ran).
  stale: number;
  // An edit_file call's old and new text, else null.
  edit: { oldText: string; newText: string } | null;
  // Path -> how many batches of successful edits of it (edits with no
  // command between them) were each followed by a command that failed, with
  // no command that succeeded since.
  failedEditBatches: ReadonlyMap<string, number>;
  // Paths edited successfully since the last command that ran (the batch
  // being made now).
  editedSinceRun: ReadonlySet<string>;
  // Path -> every old text a successful edit_file of it replaced.
  oldTexts: ReadonlyMap<string, ReadonlySet<string>>;
};

export type ViolationKind = {
  name: string;
  detect: (s: ViolationState) => boolean;
  // The line that goes with the call's result, or null when the result
  // already tells the model (a refusal), so no second line is added.
  note: ((s: ViolationState) => string) | null;
  // What the call was about, for the check-in's facts: a path, or the call.
  subject: (s: ViolationState) => string;
  // The check-in's fact line for this kind, before its count and subjects.
  fact: string;
  // What the check-in asks the model to do about this kind, concretely.
  request: string;
};

export type Violation = { kind: string; note: string | null; subject: string };

// A call as one short line: its tool and arguments.
const callLine = (call: ToolCall) => {
  const one = `${call.name} ${call.arguments}`.replace(/\s+/g, " ").trim();
  return one.length > 90 ? `${one.slice(0, 90)}…` : one;
};

// Lines first to last, both included; `end` is Infinity for a whole file of
// unknown length.
export type LineRange = { start: number; end: number };

// Lines an earlier read showed, and how many calls ago it was (1: the call
// just before).
export type SeenLines = LineRange & { ago: number };

// The share of a read's lines a reread needs already in view.
export const REREAD_OVERLAP_SHARE = 0.5;

// How many calls back an earlier read still makes a reread: lines read
// longer ago than this are not counted, though still in view.
export const REREAD_RECENT_CALLS = 20;

// The share (0 to 1) of `lines` that `seen` covers, overlaps counted once. A
// read to the end of a file of unknown length is covered only by another such
// read starting no later.
export function coveredShare(lines: LineRange, seen: readonly LineRange[]): number {
  if (lines.end === Infinity) return seen.some((r) => r.end === Infinity && r.start <= lines.start) ? 1 : 0;
  const parts = seen
    .map((r) => ({ start: Math.max(r.start, lines.start), end: Math.min(r.end, lines.end) }))
    .filter((r) => r.start <= r.end)
    .sort((a, b) => a.start - b.start);
  let covered = 0;
  let upTo = lines.start - 1;
  for (const r of parts) {
    if (r.end <= upTo) continue;
    covered += r.end - Math.max(r.start, upTo + 1) + 1;
    upTo = r.end;
  }
  return covered / (lines.end - lines.start + 1);
}

// read_file of a path whose lines are at least REREAD_OVERLAP_SHARE already
// shown by earlier reads of it within the last REREAD_RECENT_CALLS calls,
// since its last write, while those results are still in the request.
// Reading a different part of the file is not one, nor is a read after an
// edit of the file, after the earlier results were dropped, after reads that
// were cut off or empty (they are not in seenLines), or of lines last read
// longer ago. Its note states the fact: which lines were read, how many
// calls ago, and that the file hasn't changed.
const reread: ViolationKind = {
  name: "reread",
  detect: (s) => {
    if (s.call.name !== "read_file" || s.failed || !s.path || !s.lines) return false;
    const seen = recentSeen(s);
    return !!seen.length && coveredShare(s.lines, seen) >= REREAD_OVERLAP_SHARE;
  },
  note: (s) => {
    // The latest recent read that shows some of the same lines.
    const lines = s.lines;
    const last = recentSeen(s)
      .filter((r) => !lines || coveredShare(lines, [r]) > 0)
      .sort((a, b) => a.ago - b.ago)[0];
    const what = last && last.end !== Infinity ? `lines ${last.start}-${last.end} of ${s.path}` : s.path;
    const when = !last ? "earlier" : last.ago === 1 ? "1 call ago" : `${last.ago} calls ago`;
    return `Note: you read ${what} ${when} and it hasn't changed since.`;
  },
  subject: (s) => s.path,
  fact: "Files read again while the earlier read was still in view and nothing had written to them",
  request: "Say what you were looking for in these files that the earlier reads didn't show, and where you will look for it instead.",
};

// The earlier reads of the call's path within the last REREAD_RECENT_CALLS calls.
const recentSeen = (s: ViolationState): SeenLines[] => (s.seenLines.get(s.path) ?? []).filter((r) => r.ago <= REREAD_RECENT_CALLS);

// The same tool with the same arguments as an earlier call, with no successful
// disk-changing call since: the key and the reset are the repeat guard's
// (agent.ts). A note is never one (two notes are two notes), nor is a repeat
// of a call whose last run was cut off, empty or failed (a failure that comes
// back is same-failure). Its note states the fact, also under the guard's
// refusal of the third identical call.
const sameCall: ViolationKind = {
  name: "same-call",
  detect: (s) => !isNoteTool(s.call.name) && s.calledSince.has(s.key) && s.usable.has(s.key),
  note: () => "Note: this exact call already ran, with nothing changed on disk since.",
  subject: (s) => callLine(s.call),
  fact: "The same call made again with nothing changed on disk since",
  request: "Say what you expected the repeated call to give that the first one didn't, and what you will do instead.",
};

// A call that failed again with the same output as an earlier failure, once
// numbers and timings are taken out, whatever the command (a changed flag or
// pipe that fails the same way is the same failure) and whatever was edited in
// between; a success of the call that gave it clears it. An exact repeat with
// nothing changed is a same-call instead.
const sameFailure: ViolationKind = {
  name: "same-failure",
  detect: (s) => s.failure !== null && s.failures.has(s.failure),
  note: () =>
    "Note: this failed with the same output as an earlier run (numbers and timings aside). Before running it again, change something that could change the result.",
  subject: (s) => callLine(s.call),
  fact: "Calls that failed again with the same output as an earlier failure (numbers and timings aside)",
  request: "Before running it again, write one guess at the cause and the result that would disprove it.",
};

// Calls in a row that brought nothing new for the nothing-new kind.
export const NOTHING_NEW_CALLS = 6;

// NOTHING_NEW_CALLS calls in a row whose results all matched earlier ones,
// numbers and timings aside: the same output again from any command, a read
// that gave what it gave before, an error already seen. A successful edit
// alone is not news (edit, re-run, same output is the loop this catches), so
// it neither adds to the stretch nor breaks it. The stretch starts again after
// a hit. It comes last: a call that is also a more specific kind is that kind,
// and the stretch waits for the next call that is only this one.
const nothingNew: ViolationKind = {
  name: "nothing-new",
  detect: (s) => s.stale >= NOTHING_NEW_CALLS,
  note: (s) =>
    `Note: nothing new has come back in the last ${s.stale} calls: each result matched an earlier one (numbers and timings aside; an edit alone doesn't count). Try a different way of finding out.`,
  subject: (s) => callLine(s.call),
  fact: `Stretches of ${NOTHING_NEW_CALLS} calls in a row that brought nothing new (every result matched an earlier one, numbers and timings aside; edits alone don't count)`,
  request: `Nothing new has come back in ${NOTHING_NEW_CALLS} calls at a time: try a different way of finding out than the calls you have been repeating, and say which.`,
};

// A successful edit whose new text is a text an earlier edit of the path took
// out: it puts back what was there (a debug line added, then removed).
const isUndo = (s: ViolationState): boolean =>
  !!s.edit && s.edit.newText.trim() !== "" && !!s.oldTexts.get(s.path)?.has(s.edit.newText);

// Batches of edits of one path, each followed by a failed run, before the
// next batch of it is edit-churn. One fix after one failure is ordinary work
// (write, test fails, fix, test passes); a third try with no pass is a loop.
export const CHURN_FAILED_BATCHES = 2;

// A successful write or edit of a path whose earlier edits were followed by a
// failed run CHURN_FAILED_BATCHES times with no command that succeeded since:
// edit, fail, edit, fail, edit the same file again. Edits with no command
// between them are one planned batch and count once; a passing run starts
// every path over. Or an edit that puts back text an earlier edit of the path
// took out (an undo), whenever it comes. It replaces the old check-in after 5
// edits of one file.
const editChurn: ViolationKind = {
  name: "edit-churn",
  detect: (s) =>
    (s.call.name === "edit_file" || s.call.name === "write_file") &&
    !s.failed &&
    !!s.path &&
    (((s.failedEditBatches.get(s.path) ?? 0) >= CHURN_FAILED_BATCHES && !s.editedSinceRun.has(s.path)) || isUndo(s)),
  note: (s) =>
    isUndo(s)
      ? `Note: this edit puts back text an earlier edit of ${s.path} took out.`
      : `Note: ${s.path} was edited, then a run failed, ${s.failedEditBatches.get(s.path)} times with no passing run since; this is another try at it.`,
  subject: (s) => s.path,
  fact: `Files edited again after ${CHURN_FAILED_BATCHES} or more rounds of edit then failed run with no passing run since, or edits that put back text an earlier edit took out`,
  request: "Read the whole function you are changing once, remove any debug lines you added, then make one change.",
};

// In order: an exact repeat read_file is a reread, not a same-call; an exact
// repeat of a failing call is a same-call, not a same-failure; nothing-new
// only when no other kind matches.
export const VIOLATIONS: readonly ViolationKind[] = [reread, sameCall, sameFailure, editChurn, nothingNew];

// The first kind the call matches, with its note and subject, or null.
export function detectViolation(s: ViolationState, kinds: readonly ViolationKind[] = VIOLATIONS): Violation | null {
  for (const k of kinds) {
    if (k.detect(s)) return { kind: k.name, note: k.note ? k.note(s) : null, subject: k.subject(s) };
  }
  return null;
}

// A kind by its name, for its fact and request.
export function violationKind(name: string, kinds: readonly ViolationKind[] = VIOLATIONS): ViolationKind | undefined {
  return kinds.find((k) => k.name === name);
}
