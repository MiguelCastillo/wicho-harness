// Is the model making progress? A reply can make a lot of tool calls and be
// working the whole time (reading, editing, running tests until they pass) or
// be stuck (the same failure again and again, re-reading files that haven't
// changed). A count of rounds can't tell the two apart; this looks at what the
// calls did. Pure, with no React and no knowledge of any language or tool's
// output format: it only compares calls and results with each other.
//
// Nothing here stops a reply: the watch gives feedback, and only the hard
// limits in the turn loop end one. The signals are the kinds in
// violations.ts; the watch keeps the state they compare against: the failures
// seen (failurePrint, for same-failure: a model changes a flag or a pipe each
// time and gets the same failure) and every result seen (resultPrint, for
// nothing-new).
//
// News is a result that doesn't match one seen before, numbers and timings
// aside. A successful write or edit is not news by itself (add a print,
// re-run one test, get the same output: the edit changed nothing the model
// learns from) and doesn't break a stretch of nothing new either; the run
// after it is what counts.
//
// The watch also says when it is time to ask the model how it is doing (a
// check-in), and keeps the plain facts since the last one to quote back
// (digest). Only a sign of a loop makes one due, never the amount of work:
// healthy work (new files, different commands, tests going from failing to
// passing) gets none, however long it runs. A check-in is due when a signal
// (violations.ts) reaches its check-in level; editing one file again and
// again is the edit-churn signal, not a count of edits.
//
// Signal scores, like a feedback loop rather than a cut-off: each kind has a
// score, +1 per hit, back to 0 once FEEDBACK_DECAY_CALLS calls in a row bring
// no hit of it. The first FEEDBACK_NOTE_HITS get the kind's note with their
// result; the next makes a check-in due, built from that kind's fact and
// request. That check-in sets the kind's score back to 0, and keeps the
// model's answer: the next check-in for the same kind quotes it and asks
// whether it happened.

import type { ToolCall } from "../types/index.ts";
import { callKey, CHANGES_DISK } from "./helpers.ts";
import { isNoteTool } from "./replyNotes.ts";
import { detectViolation, violationKind, type LineRange, type Violation } from "./violations.ts";

// Hits of one signal that get only its note; one more is a check-in.
export const FEEDBACK_NOTE_HITS = 2;
// Calls in a row with no hit of a signal that set its score back to 0.
export const FEEDBACK_DECAY_CALLS = 15;

// A signal at its check-in level, as the check-in words it.
export type DueSignal = {
  kind: string;
  // The kind's fact line and request (violations.ts).
  fact: string;
  request: string;
  // Its score, and the paths or calls involved since the score was last 0.
  hits: number;
  involved: string[];
  // The model's answer at the last check-in about this kind, if it gave one.
  previous?: string;
};

// What happened since the last check-in, as facts the watch recorded itself.
export type CheckInDigest = {
  rounds: number;
  // Path -> successful writes and edits of it.
  edits: Record<string, number>;
  commands: number;
  // How many different outputs those commands gave.
  distinctOutputs: number;
  // Results that were an error or a command that exited non-zero.
  failed: number;
  // Reads of something nothing had written since the same read before.
  rereads: number;
  // Violation kind -> how many calls were one, and the paths or calls
  // involved (each once, in the order first seen). Only kinds that came up.
  violations: Record<string, { count: number; involved: string[] }>;
  // The signals at their check-in level, in the order of the list in violations.ts.
  due: DueSignal[];
  // Repeats the model said it made because the earlier result was missing or
  // cut off: the app's misses, not counted against the model. Each with its
  // kind and the path or call involved.
  misses: { kind: string; subject: string }[];
};

const READS = new Set(["read_file", "grep", "list_directory", "find_files"]);
const WRITES = new Set(["write_file", "edit_file"]);

// A result with what changes from run to run taken out: colours, timings, a
// clock time. Counts stay, so "3 failed" and "2 failed" are different (that is
// progress).
export function fingerprint(result: string): string {
  return result
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/^\s*(Start at|Duration|Time)\b.*$/gim, "")
    .replace(/\b\d+(\.\d+)?\s?(ms|s)\b/g, "#")
    .replace(/\b\d{1,2}:\d{2}:\d{2}\b/g, "#")
    .replace(/\s+/g, " ")
    .trim();
}

const argsOf = (call: ToolCall): Record<string, unknown> => {
  try {
    const a = JSON.parse(call.arguments);
    return a && typeof a === "object" ? a : {};
  } catch {
    return {};
  }
};

const pathOf = (call: ToolCall): string => {
  const a = argsOf(call);
  return typeof a.path === "string" ? a.path : typeof a.file_path === "string" ? a.file_path : "";
};

// An edit_file call's old and new text, else null.
const editOf = (call: ToolCall): { oldText: string; newText: string } | null => {
  if (call.name !== "edit_file") return null;
  const a = argsOf(call);
  return typeof a.old_text === "string" && typeof a.new_text === "string" ? { oldText: a.old_text, newText: a.new_text } : null;
};

// A command's result ends with its status line: "[exit code N]", or
// "[killed …]" when it timed out or was stopped.
const commandFailed = (result: string): boolean => {
  const status = /\[([^\]\n]*)\]\s*$/.exec(result);
  return !!status && /^(exit code -?[1-9]\d*|killed\b)/.test(status[1]);
};

// Whether a call failed: an Error: result, or a command that exited non-zero.
export const callFailed = (call: ToolCall, result: string): boolean =>
  result.startsWith("Error:") || (call.name === "run_command" && commandFailed(result));

// Whether a read_file result was shortened by the tool on its own: cut for
// length ("… (output cut at N characters)"), or its "<file> (lines S-E of T)"
// header shows fewer lines than were asked for (max_lines when given, else
// the rest of the file; the tool's own line cap counts as a cut). A range the
// model asked for that came back whole is not cut, though the tool still adds
// "… (N more lines; …)" after it. Null when the result has no such header.
const readCut = (call: ToolCall, result: string): boolean | null => {
  if (result.includes("(output cut")) return true;
  const header = /\(lines (\d+)-(\d+) of (\d+)\)$/.exec(result.split("\n", 1)[0]);
  if (!header) return null;
  const [start, end, total] = header.slice(1).map(Number);
  const rest = total - start + 1;
  const max = Math.floor(Number(argsOf(call).max_lines));
  const asked = max >= 1 ? Math.min(max, rest) : rest;
  return end - start + 1 < asked;
};

// The lines a read_file result shows, from its "<file> (lines S-E of T)"
// header, with T the file's length; a result with no header is the whole file
// (to Infinity, length unknown).
export function readLines(result: string): LineRange & { total?: number } {
  const header = /\(lines (\d+)-(\d+) of (\d+)\)$/.exec(result.split("\n", 1)[0]);
  if (!header) return { start: 1, end: Infinity };
  const [start, end, total] = header.slice(1).map(Number);
  return { start, end, total };
}

// Whether a result gave the model nothing whole to use, so asking for it again
// is no repeat: it failed (callFailed), was empty (a command that printed
// nothing), or was cut off for length. A read_file result is cut only when
// the tool shortened it on its own (readCut). Elsewhere the tools mark a cut
// with a line that starts with "… " ("… (output cut)"), the app's own
// convention, not a language's.
export function resultUnusable(call: ToolCall, result: string): boolean {
  if (callFailed(call, result) || !result.trim()) return true;
  const cut = call.name === "read_file" ? readCut(call, result) : null;
  if (cut !== null) return cut;
  if (/(^|\n)… /.test(result)) return true;
  if (call.name !== "run_command") return false;
  const command = String(argsOf(call).command ?? "").trim();
  const header = `$ ${command}\n`;
  const shown = result.startsWith(header) ? result.slice(header.length) : result;
  return /^\s*(\(no output\))?\s*(\[[^\]\n]*\])?\s*$/.test(shown);
}

// What a "Reason:" line in the model's text says about a repeat it was asked
// about (WHY_AGAIN in violations.ts): "miss", the earlier result was missing
// or cut off (the app's miss, not the model's); "excused", it wanted a
// different part or was checking something; "counted", anything else or no
// line.
export type RepeatReason = "miss" | "excused" | "counted";
export function repeatReason(line: string | undefined): RepeatReason {
  if (line === undefined) return "counted";
  if (/\bmissing\b|\bcut\b/i.test(line)) return "miss";
  if (/\bdifferent part\b|\bchecking\b/i.test(line)) return "excused";
  return "counted";
}

// The "Reason:" lines in a text, each without its label, in order (a bold or
// list mark before the label is allowed).
export function reasonLines(text: string): string[] {
  return [...text.matchAll(/^[\s>*_-]*reason[*_]*\s*:[*_]*\s*(.*)$/gim)].map((m) => m[1].trim());
}

// What a call that ran stands for when a later success of it clears its
// failures: a command's text, or another tool and its path.
const producerOf = (call: ToolCall): string =>
  call.name === "run_command" ? String(argsOf(call).command ?? "").trim() : `${call.name} ${pathOf(call)}`;

// The fingerprint with every number that stands on its own replaced by "#"
// (counts, line numbers, a debug value), as the same-failure and nothing-new
// signals compare results. Digits inside a word stay ("part3", "e2e"): they
// name a thing, and two names are two things.
const numbersOut = (text: string): string => fingerprint(text).replace(/\b\d+\b/g, "#");

// A failed call's result as the same-failure signal compares it, or null when
// the call didn't fail: the fingerprint with every number also taken out, so
// two runs of one failing test that differ only in timings, counts or line
// numbers match. A command's "$ <command>" header is left out, so a changed
// flag or pipe doesn't hide the same failure; a command that printed nothing
// keeps it (silent failures of different commands, such as a grep that found
// nothing, are not one failure).
export function failurePrint(call: ToolCall, result: string): string | null {
  if (!callFailed(call, result)) return null;
  let shown = result;
  if (call.name === "run_command") {
    const command = String(argsOf(call).command ?? "");
    for (const header of [`$ ${command}\n`, `$ ${command.trim()}\n`]) {
      if (shown.startsWith(header)) {
        shown = shown.slice(header.length);
        break;
      }
    }
    if (/^\s*(\(no output\))?\s*\[[^\]\n]*\]\s*$/.test(shown)) shown = result;
  }
  return numbersOut(shown);
}

// A result as the nothing-new signal compares it: numbers taken out
// (numbersOut), as failurePrint does. A command's result is compared
// with every command's (a changed flag or pipe giving the same output is
// nothing new), its "$ <command>" header left out unless it printed nothing
// (silent successes such as mkdir or mv of different things are not
// repeats), with whether it failed. Any other call's result is compared with
// that same call's (its tool and arguments, numbers kept), so a read of
// another file or another line range is its own.
export function resultPrint(call: ToolCall, result: string): string {
  const norm = numbersOut;
  if (call.name !== "run_command") return `${callKey(call)}\n${norm(result)}`;
  const command = String(argsOf(call).command ?? "");
  let shown = result;
  for (const header of [`$ ${command}\n`, `$ ${command.trim()}\n`]) {
    if (shown.startsWith(header)) {
      shown = shown.slice(header.length);
      break;
    }
  }
  const silent = /^\s*(\(no output\))?\s*(\[[^\]\n]*\])?\s*$/.test(shown);
  return `${callFailed(call, result) ? "failed" : "ok"}\n${silent ? command.trim() : ""}\n${norm(shown)}`;
}

export class ProgressWatch {
  // Per path: how many times it has been written or edited successfully, and
  // how many writes there have been in all (a search or a listing covers
  // folders, so any write may change what it finds).
  private versions = new Map<string, number>();
  private writes = 0;
  // A read call (its key) -> the version of its file when it last ran.
  private reads = new Map<string, number>();
  // A path -> the model's successful read_file calls of it since its last
  // write whose results are whole and still in the request (forgetRead):
  // each call's id, its number among the calls recorded, and the lines its
  // result showed (readLines). A write of the path clears them.
  private visibleReads = new Map<string, { id: string; at: number; lines: LineRange }[]>();
  // A path -> its length in lines, from the latest read header since its
  // last write, so a read with no header covers lines that a ranged one shows.
  private lengths = new Map<string, number>();
  private calls = 0;
  // Keys of the calls made since the last successful disk-changing call
  // (the repeat guard's reset), for the same-call violation.
  private calledSince = new Set<string>();
  // Keys of the calls whose latest run gave a usable result (resultUnusable)
  // that is still in the request (forgetCall takes out a dropped one), and
  // each key's latest run's call id.
  private usable = new Set<string>();
  private lastRun = new Map<string, string>();
  // Hits of asksWhy kinds (violations.ts) waiting for the model's next text
  // to say why (reason): not counted yet. `at` is the call's number.
  private pending: { kind: string; subject: string; at: number }[] = [];
  // Every result seen so far (resultPrint), and how many calls in a row
  // brought nothing new since the last nothing-new hit.
  private results = new Set<string>();
  private stale = 0;
  // Failures seen (failurePrint) -> the calls that gave them (producerOf),
  // for the same-failure signal. A later success of one of those calls
  // clears the failure: that thing passes now.
  private failures = new Map<string, Set<string>>();
  // For edit-churn: paths edited since the last command, per path how many
  // of its edit batches were followed by a failed command with no command
  // succeeding since, and per path every old text an edit_file of it replaced.
  private editedSinceRun = new Set<string>();
  private failedEditBatches = new Map<string, number>();
  private oldTexts = new Map<string, Set<string>>();
  // Since the last check-in.
  private ciRounds = 0;
  private ciEdits = new Map<string, number>();
  private ciCommands = 0;
  private ciOutputs = new Set<string>();
  private ciFailed = 0;
  private ciRereads = 0;
  private ciMisses: { kind: string; subject: string }[] = [];
  // Violation kind -> its count and the subjects involved.
  private ciViolations = new Map<string, { count: number; involved: string[] }>();
  // Signal kind -> its score, the number of the call of its last hit, and the
  // subjects involved since it was last 0. A kind at 0 is not here.
  private scores = new Map<string, { score: number; lastAt: number; involved: string[] }>();
  // Signal kind -> the model's answer at the last check-in about it.
  private answers = new Map<string, string>();
  // The kinds the check-in being answered is about.
  private asked: string[] = [];

  // Records one tool call and what it returned, in the order they ran. The
  // repeat-loop violation the call is (violations.ts), checked against what
  // was recorded before it, or null. `ran` is false for a call the turn loop
  // refused before the tool ran (a check-in's round, the repeat guard): its
  // Error: is the app's, not a failure of the work.
  record(call: ToolCall, result: string, { ran = true }: { ran?: boolean } = {}): Violation | null {
    this.decay();
    const failed = result.startsWith("Error:");
    const path = pathOf(call);
    const key = callKey(call);
    const failure = ran ? failurePrint(call, result) : null;
    // Whether this call is news: null when it doesn't count either way (a
    // successful edit, a note, a call refused before it ran).
    const print = !ran || isNoteTool(call.name) || (WRITES.has(call.name) && !failed) ? null : resultPrint(call, result);
    const stale = print === null ? this.stale : this.results.has(print) ? this.stale + 1 : 0;
    const shown = call.name === "read_file" && !failed ? readLines(result) : null;
    if (shown?.total !== undefined && path) this.lengths.set(path, shown.total);
    const violation = detectViolation({
      call,
      key,
      result,
      path,
      failed,
      failure,
      failures: this.failures,
      versions: this.versions,
      lines: shown && this.sized(path, shown),
      seenLines: new Map([...this.visibleReads].map(([p, reads]) => [p, reads.map((r) => this.sized(p, r.lines))])),
      readsAgo: new Map([...this.visibleReads].map(([p, reads]) => [p, this.calls - Math.max(...reads.map((r) => r.at))])),
      calledSince: this.calledSince,
      usable: this.usable,
      stale: print === null ? 0 : stale,
      edit: editOf(call),
      failedEditBatches: this.failedEditBatches,
      editedSinceRun: this.editedSinceRun,
      oldTexts: this.oldTexts,
    });
    this.noteChurn(call, result, ran);
    if (print !== null) this.results.add(print);
    this.stale = violation?.kind === "nothing-new" ? 0 : stale;
    if (failure !== null) {
      const by = this.failures.get(failure) ?? new Set<string>();
      by.add(producerOf(call));
      this.failures.set(failure, by);
    } else if (ran && !callFailed(call, result)) {
      const producer = producerOf(call);
      for (const [print, by] of this.failures) if (by.has(producer)) this.failures.delete(print);
    }
    this.note(call, result);
    const unusable = ran && resultUnusable(call, result);
    if (ran) {
      if (unusable) this.usable.delete(key);
      else this.usable.add(key);
      this.lastRun.set(key, call.id);
    }
    // A read that was cut off or empty adds nothing in view to re-read.
    if (shown && path && !unusable) {
      const reads = this.visibleReads.get(path) ?? [];
      reads.push({ id: call.id, at: this.calls, lines: { start: shown.start, end: shown.end } });
      this.visibleReads.set(path, reads);
    }
    this.calls++;
    if (CHANGES_DISK.has(call.name) && !failed) this.calledSince.clear();
    else this.calledSince.add(key);
    if (violation) {
      if (violationKind(violation.kind)?.asksWhy) this.pending.push({ kind: violation.kind, subject: violation.subject, at: this.calls - 1 });
      else this.count(violation.kind, violation.subject, this.calls - 1);
    }
    return violation;
  }

  // One hit of a signal, made at call number `at`: the digest's count and
  // the kind's score.
  private count(kind: string, subject: string, at: number): void {
    const v = this.ciViolations.get(kind) ?? { count: 0, involved: [] };
    v.count++;
    if (!v.involved.includes(subject)) v.involved.push(subject);
    this.ciViolations.set(kind, v);
    const s = this.scores.get(kind) ?? { score: 0, lastAt: 0, involved: [] };
    s.score++;
    s.lastAt = Math.max(s.lastAt, at);
    if (!s.involved.includes(subject)) s.involved.push(subject);
    this.scores.set(kind, s);
  }

  // The model's next text after calls whose notes asked why (WHY_AGAIN):
  // settles each waiting hit by its "Reason:" line, in order (one line
  // answers them all). Missing or cut off is the app's miss, kept in the
  // digest; a different part or a check is not counted; anything else, or no
  // line, is counted. Call with each round's text before its calls are
  // recorded.
  reason(text: string): void {
    if (!this.pending.length) return;
    const lines = reasonLines(text);
    this.pending.forEach((hit, i) => {
      const said = repeatReason(lines.length === 1 ? lines[0] : lines[i]);
      if (said === "miss") this.ciMisses.push({ kind: hit.kind, subject: hit.subject });
      else if (said === "counted") this.count(hit.kind, hit.subject, hit.at);
    });
    this.pending = [];
  }

  // The edit-churn state after a call: a successful edit joins the current
  // batch; a command that ran ends the batch (a failed one counts it), and a
  // passing one starts every path over.
  private noteChurn(call: ToolCall, result: string, ran: boolean): void {
    if (!ran) return;
    const path = pathOf(call);
    if (WRITES.has(call.name) && !result.startsWith("Error:") && path) {
      this.editedSinceRun.add(path);
      const edit = editOf(call);
      if (edit) {
        const seen = this.oldTexts.get(path) ?? new Set<string>();
        seen.add(edit.oldText);
        this.oldTexts.set(path, seen);
      }
      return;
    }
    if (call.name !== "run_command") return;
    if (callFailed(call, result)) {
      for (const p of this.editedSinceRun) this.failedEditBatches.set(p, (this.failedEditBatches.get(p) ?? 0) + 1);
    } else {
      this.failedEditBatches.clear();
    }
    this.editedSinceRun.clear();
  }

  // Sets back to 0 each signal with no hit in the last FEEDBACK_DECAY_CALLS calls.
  private decay(): void {
    for (const [kind, s] of this.scores) if (this.calls - 1 - s.lastAt >= FEEDBACK_DECAY_CALLS) this.scores.delete(kind);
  }

  // A signal's score now (0 when it has none).
  score(kind: string): number {
    this.decay();
    return this.scores.get(kind)?.score ?? 0;
  }

  // Lines with a whole file's end (Infinity) cut to the path's known length.
  private sized(path: string, lines: LineRange): LineRange {
    const total = this.lengths.get(path);
    return lines.end === Infinity && total !== undefined ? { start: lines.start, end: Math.max(total, lines.start) } : lines;
  }

  // Reads of `path` are no longer in the request (the results window dropped
  // them), so their lines are no longer in view and reading them again is not
  // a re-read. With `callId`, only that call's read; without, every read of
  // the path.
  forgetRead(path: string, callId?: string): void {
    const reads = this.visibleReads.get(path);
    if (!reads) return;
    const kept = callId === undefined ? [] : reads.filter((r) => r.id !== callId);
    if (kept.length) this.visibleReads.set(path, kept);
    else this.visibleReads.delete(path);
  }

  // A call whose result the request leaves out: forgetRead for a read_file,
  // and, when it is its key's latest run, the call no longer has a result the
  // model can use, so making it again is no same-call and no repeat to refuse.
  forgetCall(call: ToolCall): void {
    const path = pathOf(call);
    if (call.name === "read_file" && path) this.forgetRead(path, call.id);
    const key = callKey(call);
    if (this.lastRun.get(key) === call.id) this.usable.delete(key);
  }

  // Whether the call's latest run gave a result the model can still use: not
  // cut off, empty or failed, and not dropped from the request. The repeat
  // guard (agent.ts) refuses only such a repeat.
  canUse(key: string): boolean {
    return this.usable.has(key);
  }

  // The line that goes with a signal's result, right after record: its note
  // while that kind's score is within FEEDBACK_NOTE_HITS, else null (the
  // check-in that is due says it instead, as does a kind with none).
  // An asksWhy kind's note always goes: it asks the question its hit waits on.
  noteFor(violation: Violation): string | null {
    if (violationKind(violation.kind)?.asksWhy) return violation.note;
    return this.score(violation.kind) <= FEEDBACK_NOTE_HITS ? violation.note : null;
  }

  // The digest's counts, and the file versions reread compares against.
  private note(call: ToolCall, result: string): void {
    const failed = result.startsWith("Error:");
    const key = callKey(call);
    const path = pathOf(call);
    if (callFailed(call, result)) this.ciFailed++;

    if (WRITES.has(call.name) && !failed) {
      this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
      // What was read of it before is no longer what the file holds.
      this.visibleReads.delete(path);
      this.lengths.delete(path);
      this.ciEdits.set(path, (this.ciEdits.get(path) ?? 0) + 1);
      this.writes++;
      return;
    }

    if (call.name === "run_command") {
      const command = String(argsOf(call).command ?? "");
      // What the command printed: the server starts every result with "$ <command>",
      // which would make two different commands that fail the same way look
      // different. A command that succeeded keeps it, so silent successes
      // (mkdir, mv, cp: all "(no output)") count as different outputs.
      const header = `$ ${command.trim()}\n`;
      const succeeded = /\[exit code 0\]\s*$/.test(result);
      const print = fingerprint(result);
      const shown = succeeded ? print : fingerprint(result.startsWith(header) ? result.slice(header.length) : result);
      this.ciCommands++;
      this.ciOutputs.add(shown);
      return;
    }

    if (READS.has(call.name)) {
      const version = call.name === "read_file" ? (this.versions.get(path) ?? 0) : this.writes;
      const before = this.reads.get(key);
      this.reads.set(key, version);
      // The same read of a file nothing has written since.
      if (before !== undefined && before === version) this.ciRereads++;
    }
  }

  // Call once a round's calls have all been recorded: counts the round for
  // the check-in's facts. The signals are per call (record), so a round
  // raises nothing of its own.
  endRound(): void {
    this.ciRounds++;
  }

  // Whether it is time to ask the model how it is doing. Check after endRound.
  checkInDue(): boolean {
    this.decay();
    for (const s of this.scores.values()) if (s.score > FEEDBACK_NOTE_HITS) return true;
    return false;
  }

  // The signals at their check-in level now, with their fact, request and
  // the answer at the last check-in about them.
  private dueSignals(): DueSignal[] {
    this.decay();
    return [...this.scores]
      .filter(([, s]) => s.score > FEEDBACK_NOTE_HITS)
      .flatMap(([kind, s]) => {
        const k = violationKind(kind);
        if (!k) return [];
        const previous = this.answers.get(kind);
        return [{ kind, fact: k.fact, request: k.request, hits: s.score, involved: [...s.involved], ...(previous ? { previous } : {}) }];
      });
  }

  // A check-in is asked now: its facts, and the signals it is about are kept
  // for markCheckIn.
  startCheckIn(): CheckInDigest {
    const d = this.digest();
    this.asked = d.due.map((s) => s.kind);
    return d;
  }

  // The facts since the last check-in.
  digest(): CheckInDigest {
    return {
      rounds: this.ciRounds,
      edits: Object.fromEntries(this.ciEdits),
      commands: this.ciCommands,
      distinctOutputs: this.ciOutputs.size,
      failed: this.ciFailed,
      rereads: this.ciRereads,
      violations: Object.fromEntries([...this.ciViolations].map(([k, v]) => [k, { count: v.count, involved: [...v.involved] }])),
      due: this.dueSignals(),
      misses: this.ciMisses.map((m) => ({ ...m })),
    };
  }

  // A check-in was answered with `answer` (the answering round's text): start
  // counting again. The signals it was about go back to 0 and keep the answer,
  // for the next check-in about them to quote; an empty answer keeps the one
  // before.
  markCheckIn(answer = ""): void {
    const said = answer.trim();
    for (const kind of this.asked) {
      this.scores.delete(kind);
      if (said) this.answers.set(kind, said);
    }
    this.asked = [];
    this.ciRounds = 0;
    this.ciEdits = new Map();
    this.ciCommands = 0;
    this.ciOutputs = new Set();
    this.ciFailed = 0;
    this.ciRereads = 0;
    this.ciMisses = [];
    this.ciViolations = new Map();
  }
}
