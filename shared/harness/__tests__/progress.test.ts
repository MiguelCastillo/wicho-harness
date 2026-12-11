import { describe, expect, it } from "vitest";
import type { ToolCall } from "../../types/index";
import {
  FEEDBACK_NOTE_HITS,
  ProgressWatch,
  failurePrint,
  fingerprint,
  resultPrint,
  resultUnusable,
} from "../progress";
import { CHURN_FAILED_BATCHES, NOTHING_NEW_CALLS } from "../violations";

let n = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `c${++n}`, name, arguments: JSON.stringify(args) });
const read = (path: string) => call("read_file", { path });
const edit = (path: string, old = "a", next = "b") => call("edit_file", { path, old_text: old, new_text: next });
const run = (command: string) => call("run_command", { command });

// Records one round (a list of [call, result]).
const round = (w: ProgressWatch, ...calls: [ToolCall, string][]) => {
  for (const [c, r] of calls) w.record(c, r);
  w.endRound();
};
// Records one call and gives the kind of signal it was, or null.
const kindOf = (w: ProgressWatch, c: ToolCall, r: string) => w.record(c, r)?.kind ?? null;

describe("fingerprint", () => {
  it("drops colours and timings but keeps counts", () => {
    const a = "\u001b[31mTests 3 failed\u001b[39m (12ms)\n   Duration  1.2s\n Start at 10:11:12";
    const b = "Tests 3 failed (40ms)\nDuration 9.9s\nStart at 10:15:00";
    expect(fingerprint(a)).toBe(fingerprint(b));
    expect(fingerprint("Tests 3 failed")).not.toBe(fingerprint("Tests 2 failed"));
  });
});

// What the server really returns for run_command: "$ <command>", the output,
// then "[exit code N]" (see exec in backend/tools/terminal.ts).
const printed = (command: string, output: string, code = 1) => `$ ${command}\n${output}\n[exit code ${code}]`;

// What the server really returns for read_file (run of read_file in
// backend/tools/disk.ts): "<file> (lines S-E of T)", the lines, then
// "… (N more lines; continue with start_line=E+1)" whenever E < T.
const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`).join("\n");
const readOut = (file: string, s: number, e: number, t: number) =>
  `${file} (lines ${s}-${e} of ${t})\n${lines(s, e)}` + (e < t ? `\n… (${t - e} more lines; continue with start_line=${e + 1})` : "");

describe("resultUnusable for read_file", () => {
  const ranged = (start_line: number, max_lines: number) => call("read_file", { path: "/w/a.ts", start_line, max_lines });

  it("counts a range the model asked for that came back whole as usable", () => {
    expect(resultUnusable(ranged(100, 50), readOut("/w/a.ts", 100, 149, 500))).toBe(false);
    expect(resultUnusable(call("read_file", { path: "/w/a.ts", max_lines: 20 }), readOut("/w/a.ts", 1, 20, 500))).toBe(false);
  });

  it("counts a whole file, and a range that runs past the end, as usable", () => {
    expect(resultUnusable(read("/w/a.ts"), readOut("/w/a.ts", 1, 30, 30))).toBe(false);
    expect(resultUnusable(ranged(20, 50), readOut("/w/a.ts", 20, 30, 30))).toBe(false);
  });

  it("counts a read stopped by the tool's line cap as cut off", () => {
    // No max_lines: the model wanted the rest of the file and got 2000 lines.
    expect(resultUnusable(read("/w/a.ts"), readOut("/w/a.ts", 1, 2000, 2500))).toBe(true);
    // More than the cap asked for: 2000 lines came back.
    expect(resultUnusable(ranged(1, 3000), readOut("/w/a.ts", 1, 2000, 5000))).toBe(true);
    expect(resultUnusable(call("read_file", { path: "/w/a.ts", start_line: 2001 }), readOut("/w/a.ts", 2001, 4000, 4100))).toBe(true);
  });

  it("counts a read cut for length as cut off, even when the range was whole", () => {
    const clipped = `/w/a.ts (lines 1-40 of 40)\n${lines(1, 12)}\n… (output cut at 100000 characters)`;
    expect(resultUnusable(read("/w/a.ts"), clipped)).toBe(true);
    expect(resultUnusable(ranged(1, 40), clipped)).toBe(true);
  });

  it("counts a failed read as unusable", () => {
    expect(resultUnusable(ranged(900, 10), "Error: /w/a.ts has only 30 lines")).toBe(true);
  });

  it("keeps the command rules for run_command", () => {
    expect(resultUnusable(run("cat a"), "$ cat a\nx\n… (output cut)\n[exit code 0]")).toBe(true);
    expect(resultUnusable(run("cat a"), "$ cat a\nx\n[exit code 0]")).toBe(false);
  });
});

describe("the nothing-new signal", () => {
  // A passing command whose output never changes but for its timing and line
  // numbers: a debug print that keeps saying the same thing.
  let t = 0;
  const probe = (i: number): [ToolCall, string] => {
    const command = `node probe.js # ${i}`;
    return [run(command), printed(command, `value: undefined at probe.js:${10 + i}:3 (${++t}ms)`, 0)];
  };

  it(`counts edit, re-run, same output: a hit on the ${NOTHING_NEW_CALLS}th re-run, the edits neither news nor a break`, () => {
    const w = new ProgressWatch();
    expect(kindOf(w, ...probe(0))).toBeNull();
    const kinds: (string | null)[] = [];
    for (let i = 1; i <= NOTHING_NEW_CALLS; i++) {
      expect(kindOf(w, edit("/w/a.ts", `o${i}`, `n${i}`), "Edited.")).toBeNull();
      kinds.push(kindOf(w, ...probe(i)));
    }
    expect(kinds).toEqual([...Array(NOTHING_NEW_CALLS - 1).fill(null), "nothing-new"]);
  });

  it("starts the stretch again after a hit", () => {
    const w = new ProgressWatch();
    kindOf(w, ...probe(0));
    const kinds = Array.from({ length: NOTHING_NEW_CALLS * 2 }, (_, i) => kindOf(w, ...probe(i + 1)));
    expect(kinds.filter(Boolean)).toHaveLength(2);
    expect(kinds[NOTHING_NEW_CALLS - 1]).toBe("nothing-new");
    expect(kinds[NOTHING_NEW_CALLS * 2 - 1]).toBe("nothing-new");
  });

  it("is reset by a new output", () => {
    const w = new ProgressWatch();
    kindOf(w, ...probe(0));
    for (let i = 1; i < NOTHING_NEW_CALLS; i++) expect(kindOf(w, ...probe(i))).toBeNull();
    expect(kindOf(w, run("node probe.js"), printed("node probe.js", "value: 42", 0))).toBeNull();
    for (let i = 1; i < NOTHING_NEW_CALLS; i++) expect(kindOf(w, ...probe(100 + i))).toBeNull();
  });

  it("is reset by a read of a new file", () => {
    const w = new ProgressWatch();
    kindOf(w, ...probe(0));
    for (let i = 1; i < NOTHING_NEW_CALLS; i++) expect(kindOf(w, ...probe(i))).toBeNull();
    expect(kindOf(w, read("/w/other.ts"), "export const other = 1;")).toBeNull();
    for (let i = 1; i < NOTHING_NEW_CALLS; i++) expect(kindOf(w, ...probe(100 + i))).toBeNull();
  });

  it("counts a read that gave what it gave before, but leaves the call to a more specific kind first", () => {
    const w = new ProgressWatch();
    kindOf(w, ...probe(0));
    kindOf(w, read("/w/a.ts"), "A");
    // Re-reads of a.ts are rereads, and still nothing new: the stretch fills
    // behind them, and the next call that is only nothing new is the hit.
    for (let i = 1; i <= NOTHING_NEW_CALLS; i++) expect(kindOf(w, read("/w/a.ts"), "A")).toBe("reread");
    expect(kindOf(w, ...probe(1))).toBe("nothing-new");
  });

  it("never counts silent successes of different commands as repeats", () => {
    const w = new ProgressWatch();
    for (let i = 0; i < NOTHING_NEW_CALLS * 2; i++) expect(kindOf(w, run(`mkdir d${i}`), printed(`mkdir d${i}`, "(no output)", 0))).toBeNull();
  });

  it("doesn't count notes or calls refused before they ran", () => {
    const w = new ProgressWatch();
    kindOf(w, ...probe(0));
    for (let i = 1; i < NOTHING_NEW_CALLS; i++) {
      kindOf(w, ...probe(i));
      expect(w.record(call("add_idea", { text: "t" }), "Noted.")).toBeNull();
      expect(w.record(run(`x ${i}`), "Error: Answer the check-in first", { ran: false })).toBeNull();
    }
    expect(kindOf(w, ...probe(NOTHING_NEW_CALLS))).toBe("nothing-new");
  });

  it(`gives its note ${FEEDBACK_NOTE_HITS} times, then a check-in that asks for a different way of finding out`, () => {
    const w = new ProgressWatch();
    kindOf(w, ...probe(0));
    const notes: (string | null)[] = [];
    for (let i = 1; i <= NOTHING_NEW_CALLS * (FEEDBACK_NOTE_HITS + 1); i++) {
      const v = w.record(...probe(i));
      if (v) notes.push(w.noteFor(v));
    }
    expect(notes).toHaveLength(FEEDBACK_NOTE_HITS + 1);
    expect(notes[0]).toMatch(/^Note: nothing new has come back in the last \d+ calls/);
    expect(notes.at(-1)).toBeNull();
    expect(w.checkInDue()).toBe(true);
    const due = w.startCheckIn().due;
    expect(due).toEqual([expect.objectContaining({ kind: "nothing-new", hits: FEEDBACK_NOTE_HITS + 1 })]);
    expect(due[0].request).toContain(`Nothing new has come back in ${NOTHING_NEW_CALLS} calls`);
    expect(due[0].request).toContain("try a different way of finding out");
  });
});

describe("the edit-churn signal", () => {
  it("doesn't fire for a planned batch of edits to one file followed by a passing run, nor for the next batch", () => {
    const w = new ProgressWatch();
    for (const batch of [0, 1]) {
      for (let i = 0; i < 4; i++) expect(kindOf(w, edit("/w/a.ts", `o${batch}${i}`, `n${batch}${i}`), "Edited.")).toBeNull();
      expect(kindOf(w, run(`npx vitest run ${batch}`), printed(`npx vitest run ${batch}`, `Tests ${batch + 4} passed`, 0))).toBeNull();
    }
    expect(w.checkInDue()).toBe(false);
  });

  it("fires for a line added and then removed", () => {
    const w = new ProgressWatch();
    expect(kindOf(w, edit("/w/a.ts", "f();", 'f();\nconsole.log("dbg");'), "Edited.")).toBeNull();
    // Even with a passing run between, putting back what was there is an undo.
    expect(kindOf(w, run("node a.js"), printed("node a.js", "dbg", 0))).toBeNull();
    const v = w.record(edit("/w/a.ts", 'f();\nconsole.log("dbg");', "f();"), "Edited.");
    expect(v?.kind).toBe("edit-churn");
    expect(v?.subject).toBe("/w/a.ts");
    expect(w.noteFor(v!)).toBe("Note: this edit puts back text an earlier edit of /w/a.ts took out.");
  });

  it("lets one fix follow one failure: write, test fails, fix, test passes", () => {
    const w = new ProgressWatch();
    for (let i = 0; i < 10; i++) {
      expect(kindOf(w, call("write_file", { path: `/w/p${i}.ts`, content: "0" }), "Wrote it.")).toBeNull();
      expect(kindOf(w, run(`t ${i}`), printed(`t ${i}`, `FAIL p${i}`))).toBeNull();
      expect(kindOf(w, edit(`/w/p${i}.ts`, "0", `${i}`), "Edited.")).toBeNull();
      expect(kindOf(w, run(`t ${i}`), printed(`t ${i}`, `ok p${i}`, 0))).toBeNull();
    }
    expect(w.checkInDue()).toBe(false);
  });

  it(`fires for an edit of a file after ${CHURN_FAILED_BATCHES} rounds of edit then failed run, with no pass since`, () => {
    const w = new ProgressWatch();
    // Two edits with no command between are one batch.
    kindOf(w, edit("/w/a.ts", "a1", "b1"), "Edited.");
    kindOf(w, edit("/w/a.ts", "a1x", "b1x"), "Edited.");
    kindOf(w, run("t"), printed("t", "FAIL one"));
    expect(kindOf(w, edit("/w/a.ts", "a2", "b2"), "Edited.")).toBeNull();
    kindOf(w, edit("/w/b.ts", "a", "b"), "Edited.");
    kindOf(w, run("t"), printed("t", "FAIL two"));
    const v = w.record(edit("/w/a.ts", "a3", "b3"), "Edited.");
    expect(v?.kind).toBe("edit-churn");
    expect(w.noteFor(v!)).toBe(`Note: /w/a.ts was edited, then a run failed, ${CHURN_FAILED_BATCHES} times with no passing run since; this is another try at it.`);
    // b.ts had one failed batch only.
    expect(kindOf(w, edit("/w/b.ts", "c", "d"), "Edited.")).toBeNull();
    // A pass starts every path over.
    kindOf(w, run("t"), printed("t", "ok", 0));
    kindOf(w, run("t2"), printed("t2", "FAIL three"));
    expect(kindOf(w, edit("/w/a.ts", "a4", "b4"), "Edited.")).toBeNull();
    kindOf(w, run("t2"), printed("t2", "FAIL four"));
    // A failed edit or a refused command changes nothing.
    expect(kindOf(w, edit("/w/a.ts", "zz", "yy"), "Error: old_text isn't in the file")).toBeNull();
    w.record(run("t3"), "Error: Answer the check-in first", { ran: false });
    expect(kindOf(w, edit("/w/a.ts", "a5", "b5"), "Edited.")).toBeNull();
    kindOf(w, run("t2"), printed("t2", "FAIL five"));
    expect(kindOf(w, edit("/w/a.ts", "a6", "b6"), "Edited.")).toBe("edit-churn");
  });

  it(`gives its note ${FEEDBACK_NOTE_HITS} times, then a check-in that asks to read the function once and make one change`, () => {
    const w = new ProgressWatch();
    for (let i = 0; i < CHURN_FAILED_BATCHES + FEEDBACK_NOTE_HITS + 1; i++) {
      kindOf(w, edit("/w/a.ts", `o${i}`, `n${i}`), "Edited.");
      kindOf(w, run(`t ${i}`), printed(`t ${i}`, `FAIL ${"x".repeat(i + 1)}`));
    }
    expect(w.checkInDue()).toBe(true);
    const due = w.startCheckIn().due;
    expect(due).toEqual([expect.objectContaining({ kind: "edit-churn", hits: FEEDBACK_NOTE_HITS + 1, involved: ["/w/a.ts"] })]);
    expect(due[0].request).toBe("Read the whole function you are changing once, remove any debug lines you added, then make one change.");
  });
});

describe("resultPrint", () => {
  it("drops timings and numbers, and a command's header unless it printed nothing", () => {
    expect(resultPrint(run("t"), printed("t", "x at a.ts:12 (3ms)", 0))).toBe(resultPrint(run("t | cat"), printed("t | cat", "x at a.ts:40 (9ms)", 0)));
    expect(resultPrint(run("mkdir a"), printed("mkdir a", "(no output)", 0))).not.toBe(resultPrint(run("mkdir b"), printed("mkdir b", "(no output)", 0)));
    // A pass and a failure with the same output are different.
    expect(resultPrint(run("t"), printed("t", "x", 0))).not.toBe(resultPrint(run("t"), printed("t", "x", 1)));
  });

  it("keeps other calls apart by their arguments", () => {
    expect(resultPrint(read("/w/a.ts"), "same")).not.toBe(resultPrint(read("/w/b.ts"), "same"));
    expect(resultPrint(read("/w/a.ts"), "line 3")).toBe(resultPrint(read("/w/a.ts"), "line 4"));
  });
});

describe("failurePrint", () => {
  it("is null for a call that didn't fail", () => {
    expect(failurePrint(run("t"), printed("t", "ok", 0))).toBeNull();
    expect(failurePrint(read("/w/a.ts"), "text with [exit code 1]")).toBeNull();
  });

  it("takes a failure as failed: an Error: result, a non-zero exit, or a killed command", () => {
    expect(failurePrint(read("/w/a.ts"), "Error: no such file")).not.toBeNull();
    expect(failurePrint(run("t"), printed("t", "FAIL", 2))).not.toBeNull();
    expect(failurePrint(run("t"), "$ t\nhung\n[killed after 120 seconds]")).not.toBeNull();
  });

  it("drops numbers, timings and the command's header", () => {
    const a = failurePrint(run("npx vitest run a"), printed("npx vitest run a", "FAIL at a.ts:12:5 (31ms)\nDuration 1.2s"));
    const b = failurePrint(run("npx vitest run a 2>&1"), printed("npx vitest run a 2>&1", "FAIL at a.ts:19:5 (480ms)\nDuration 3.4s"));
    expect(a).toBe(b);
  });

  it("keeps the command of a failure that printed nothing", () => {
    expect(failurePrint(run("grep a f"), printed("grep a f", "(no output)"))).not.toBe(failurePrint(run("grep b f"), printed("grep b f", "(no output)")));
  });
});

describe("check-ins", () => {
  it("never come for healthy work, however long: 60 rounds of new files, different commands and tests going from failing to passing", () => {
    const w = new ProgressWatch();
    const notes: unknown[] = [];
    const rec = (c: ToolCall, r: string) => {
      const v = w.record(c, r);
      if (v) notes.push(w.noteFor(v) ?? v.kind);
    };
    for (let i = 0; i < 60; i++) {
      // A new file each time: read a neighbour, write the file, run a different command.
      rec(read(`/w/src/mod${i}.ts`), `export const m${i} = ${i};`);
      rec(call("write_file", { path: `/w/src/new${i}.ts`, content: `export const n${i} = ${i};` }), "Wrote it.");
      rec(edit(`/w/src/new${i}.ts`, `n${i} = ${i}`, `n${i} = ${i + 1}`), "Edited.");
      // Tests fail for a while with fewer failures each time, then pass. Each
      // failing test is named, as a test runner does, so fixing one changes
      // the output beyond its numbers.
      const failing = Math.max(0, 20 - i);
      const names = Array.from({ length: failing }, (_, k) => `FAIL test ${String.fromCharCode(97 + k)}`).join("\n");
      const out = failing ? `${names}\nTests ${failing} failed | ${i} passed` : `Tests ${i} passed`;
      rec(run(`npx vitest run src/mod${i}.test.ts`), printed(`npx vitest run src/mod${i}.test.ts`, out, failing ? 1 : 0));
      w.endRound();
      expect(w.checkInDue()).toBe(false);
    }
    expect(notes).toEqual([]);
    expect(w.digest().rounds).toBe(60);
  });

  it("never come for edits alone, however many of one file", () => {
    const w = new ProgressWatch();
    for (let i = 0; i < 20; i++) round(w, [edit("/w/a.ts", `o${i}`, `n${i}`), "Edited."]);
    expect(w.checkInDue()).toBe(false);
  });

  it("keeps the facts since the last check-in", () => {
    const w = new ProgressWatch();
    round(w, [read("/w/a.ts"), "A"], [edit("/w/a.ts"), "Edited."], [edit("/w/b.ts"), "Edited."]);
    round(w, [edit("/w/a.ts", "b", "c"), "Edited."], [run("t"), printed("t", "FAIL x")]);
    // The pipe hides the failure from the exit code, so it doesn't count as failed;
    // the same failing command again gives no new output, and is the same failure.
    round(w, [run("t | head"), printed("t | head", "FAIL x", 0)], [run("t"), printed("t", "FAIL x")]);
    round(w, [read("/w/b.ts"), "B"], [read("/w/b.ts"), "B"], [call("grep", { pattern: "x", path: "/nope" }), "Error: no such folder"]);
    // The model's next text gives no "Reason:" line, so the reread counts.
    w.reason("Going on.");
    expect(w.digest()).toEqual({
      rounds: 4,
      edits: { "/w/a.ts": 2, "/w/b.ts": 1 },
      commands: 3,
      distinctOutputs: 2,
      failed: 3,
      rereads: 1,
      violations: {
        "same-failure": { count: 1, involved: [`run_command ${JSON.stringify({ command: "t" })}`] },
        reread: { count: 1, involved: ["/w/b.ts"] },
      },
      due: [],
      misses: [],
    });
  });

  it("starts over at markCheckIn", () => {
    const w = new ProgressWatch();
    // A different failure each time (numbers alone wouldn't make it different).
    // Edit, failed run, again and again on one file: edit-churn from the third edit.
    for (let i = 0; i < CHURN_FAILED_BATCHES + FEEDBACK_NOTE_HITS + 1; i++) round(w, [edit("/w/a.ts", `o${i}`, `n${i}`), "Edited."], [run(`t ${i}`), printed(`t ${i}`, `FAIL ${"x".repeat(i + 1)}`, 1)]);
    expect(w.checkInDue()).toBe(true);
    w.startCheckIn();
    w.markCheckIn();
    expect(w.checkInDue()).toBe(false);
    expect(w.digest()).toEqual({ rounds: 0, edits: {}, commands: 0, distinctOutputs: 0, failed: 0, rereads: 0, violations: {}, due: [], misses: [] });
    for (let i = 0; i < 10; i++) {
      round(w, [edit("/w/a.ts", `p${i}`, `q${i}`), "Edited."]);
      expect(w.checkInDue()).toBe(false);
    }
  });
});
