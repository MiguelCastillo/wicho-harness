import { describe, expect, it } from "vitest";
import type { ToolCall } from "../../types/index";
import { FEEDBACK_DECAY_CALLS, FEEDBACK_NOTE_HITS, ProgressWatch, resultUnusable } from "../progress";
import { REREAD_RECENT_CALLS, VIOLATIONS, detectViolation, type ViolationKind, type ViolationState } from "../violations";
import { callKey } from "../helpers";

let n = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `c${++n}`, name, arguments: JSON.stringify(args) });
const read = (path: string, start_line?: number, max_lines?: number) => call("read_file", { path, start_line, max_lines });
const edit = (path: string) => call("edit_file", { path, old_text: "a", new_text: "b" });

describe("the reread kind", () => {
  it("is the first entry in the list", () => {
    expect(VIOLATIONS.map((k) => k.name)).toEqual(["reread", "same-call", "same-failure", "edit-churn", "nothing-new"]);
  });

  it("catches a read of an unchanged file the model can still see (no header: the whole file)", () => {
    const w = new ProgressWatch();
    expect(w.record(read("/w/a.ts", 1, 50), "lines 1-50")).toBeNull();
    const v = w.record(read("/w/a.ts", 40, 80), "lines 40-120");
    expect(v?.kind).toBe("reread");
    expect(v?.note).toContain("/w/a.ts");
  });

  it("counts an exact repeat read as a reread", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    expect(w.record(read("/w/a.ts"), "x")?.kind).toBe("reread");
  });

  it("doesn't count a read after an edit of that file", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    w.record(edit("/w/a.ts"), "Edited.");
    expect(w.record(read("/w/a.ts", 10), "y")).toBeNull();
    // ...but reading it once more after that is one again.
    expect(w.record(read("/w/a.ts", 20), "z")?.kind).toBe("reread");
  });

  it("still counts after an edit of another file or a failed edit", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    w.record(edit("/w/b.ts"), "Edited.");
    w.record(edit("/w/a.ts"), "Error: old_text not found");
    expect(w.record(read("/w/a.ts", 5), "x")?.kind).toBe("reread");
  });

  it("doesn't count a read whose earlier result was dropped from the request", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    w.forgetRead("/w/a.ts");
    expect(w.record(read("/w/a.ts", 5), "x")).toBeNull();
  });

  it("doesn't count the first read, another file, or failed reads", () => {
    const w = new ProgressWatch();
    expect(w.record(read("/w/a.ts"), "x")).toBeNull();
    expect(w.record(read("/w/b.ts"), "y")).toBeNull();
    expect(w.record(read("/w/c.ts"), "Error: no such file")).toBeNull();
    // The same error again is a same-failure, not a reread.
    expect(w.record(read("/w/c.ts", 2), "Error: no such file")?.kind).toBe("same-failure");
    expect(w.record(read("/w/a.ts", 999), "Error: past the end")).toBeNull();
  });

  it("ignores other read tools", () => {
    const w = new ProgressWatch();
    w.record(call("grep", { pattern: "x", path: "/w/a.ts" }), "a:1: x");
    expect(w.record(call("grep", { pattern: "y", path: "/w/a.ts" }), "a:2: y")).toBeNull();
    w.record(read("/w/a.ts"), "x");
    expect(w.record(call("list_directory", { path: "/w/a.ts" }), "a.ts")).toBeNull();
    // The same grep again is a same-call, never a reread.
    expect(w.record(call("grep", { pattern: "x", path: "/w/a.ts" }), "a:1: x")?.kind).toBe("same-call");
  });
});

// A read_file result in the read tool's own shape (backend/tools/disk.ts):
// "<file> (lines S-E of T)", the lines, and "… (N more lines; continue with
// start_line=E+1)" whenever E < T, even for a range the model asked for.
const shaped = (path: string, start: number, end: number, total: number) => {
  const lines = Array.from({ length: end - start + 1 }, (_, i) => `line ${start + i}`).join("\n");
  const more = end < total ? `\n… (${total - end} more lines; continue with start_line=${end + 1})` : "";
  return `${path} (lines ${start}-${end} of ${total})\n${lines}${more}`;
};
// The tool's cut for length (clip in backend/tools/disk.ts).
const clipped = (result: string, at: number) => `${result.slice(0, at)}\n… (output cut at ${at} characters)`;

describe("the reread kind, with results in the read tool's real shape", () => {
  it("catches a reread of a mostly overlapping range of an unchanged file, and its note states the fact only", () => {
    const w = new ProgressWatch();
    expect(w.record(read("/w/a.ts", 40, 81), shaped("/w/a.ts", 40, 120, 300))).toBeNull();
    // 61 of its 80 lines were shown by the read before.
    const v = w.record(read("/w/a.ts", 60, 80), shaped("/w/a.ts", 60, 139, 300));
    expect(v?.kind).toBe("reread");
    expect(v?.note).toBe("Note: you read lines 40-120 of /w/a.ts 1 call ago and it hasn't changed since.");
  });

  it("names the latest recent read that shows some of the same lines", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts", 40, 81), shaped("/w/a.ts", 40, 120, 300));
    w.record(read("/w/a.ts", 200, 50), shaped("/w/a.ts", 200, 249, 300));
    w.record(read("/w/b.ts"), shaped("/w/b.ts", 1, 10, 10));
    // The read of 200-249 is later but shows none of 50-110.
    expect(w.record(read("/w/a.ts", 50, 61), shaped("/w/a.ts", 50, 110, 300))?.note).toBe(
      "Note: you read lines 40-120 of /w/a.ts 3 calls ago and it hasn't changed since.",
    );
  });

  it("doesn't count reads of distinct sections of one file, nor give a check-in for them (chat cdc75323)", () => {
    const w = new ProgressWatch();
    const sections: [number, number][] = [[260, 340], [640, 700], [800, 870], [1, 120]];
    for (const [s, e] of sections) {
      expect(w.record(read("/w/api.ts", s, e - s + 1), shaped("/w/api.ts", s, e, 900))).toBeNull();
      w.endRound();
    }
    expect(w.checkInDue()).toBe(false);
    expect(w.digest().violations).toEqual({});
    // A range that only touches what was read (21 of 181 lines) is new too...
    expect(w.record(read("/w/api.ts", 100, 181), shaped("/w/api.ts", 100, 280, 900))).toBeNull();
    // ...but the same range again right after is a reread, with its note.
    const v = w.record(read("/w/api.ts", 100, 181), shaped("/w/api.ts", 100, 280, 900));
    expect(v?.kind).toBe("reread");
    expect(v?.note).toBe("Note: you read lines 100-280 of /w/api.ts 1 call ago and it hasn't changed since.");
  });

  it("counts a range covered by several earlier reads together, overlaps counted once", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts", 1, 40), shaped("/w/a.ts", 1, 40, 300));
    w.record(read("/w/a.ts", 30, 51), shaped("/w/a.ts", 30, 80, 300));
    // 1-80 is shown: 40 of the 80 lines of 41-120 is exactly the share.
    expect(w.record(read("/w/a.ts", 41, 80), shaped("/w/a.ts", 41, 120, 300))?.kind).toBe("reread");
    // 39 of 80 is under it.
    const v = new ProgressWatch();
    v.record(read("/w/a.ts", 1, 40), shaped("/w/a.ts", 1, 40, 300));
    v.record(read("/w/a.ts", 30, 50), shaped("/w/a.ts", 30, 79, 300));
    expect(v.record(read("/w/a.ts", 41, 80), shaped("/w/a.ts", 41, 120, 300))).toBeNull();
  });

  it("counts a ranged read after a whole-file read, and a whole-file read after ranges that cover it", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), shaped("/w/a.ts", 1, 300, 300));
    expect(w.record(read("/w/a.ts", 200, 20), shaped("/w/a.ts", 200, 219, 300))?.kind).toBe("reread");
    const v = new ProgressWatch();
    v.record(read("/w/a.ts", 1, 200), shaped("/w/a.ts", 1, 200, 300));
    expect(v.record(read("/w/a.ts"), shaped("/w/a.ts", 1, 300, 300))?.kind).toBe("reread");
  });

  it("starts the lines over after a write of the file", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts", 1, 120), shaped("/w/a.ts", 1, 120, 300));
    w.record(edit("/w/a.ts"), "Edited.");
    expect(w.record(read("/w/a.ts", 1, 120), shaped("/w/a.ts", 1, 120, 300))).toBeNull();
    // That read is in view now, so the same range once more is a reread.
    expect(w.record(read("/w/a.ts", 1, 120), shaped("/w/a.ts", 1, 120, 300))?.kind).toBe("reread");
  });

  it("takes a dropped read's lines out, and keeps the lines of reads still in view", () => {
    const w = new ProgressWatch();
    const first = read("/w/a.ts", 1, 120);
    w.record(first, shaped("/w/a.ts", 1, 120, 300));
    w.record(read("/w/a.ts", 200, 50), shaped("/w/a.ts", 200, 249, 300));
    w.forgetCall(first);
    expect(w.record(read("/w/a.ts", 1, 100), shaped("/w/a.ts", 1, 100, 300))).toBeNull();
    expect(w.record(read("/w/a.ts", 210, 30), shaped("/w/a.ts", 210, 239, 300))?.kind).toBe("reread");
    // Dropping every read of the path clears them all.
    w.forgetRead("/w/a.ts");
    expect(w.record(read("/w/a.ts", 210, 30), shaped("/w/a.ts", 210, 239, 300))?.kind).not.toBe("reread");
  });

  it("counts an exact repeat of a ranged read as a reread, not a same-call", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts", 40, 81), shaped("/w/a.ts", 40, 120, 300));
    expect(w.record(read("/w/a.ts", 40, 81), shaped("/w/a.ts", 40, 120, 300))?.kind).toBe("reread");
  });

  it("counts the same range 5 calls later, but not 25 calls later (chat 6cef571c)", () => {
    // The earlier read, then `others` reads of other files, then the same range again.
    const after = (others: number, start = 40) => {
      const w = new ProgressWatch();
      w.record(read("/w/a.ts", 40, 81), shaped("/w/a.ts", 40, 120, 300));
      for (let i = 0; i < others; i++) w.record(read(`/w/other${i}.ts`), shaped(`/w/other${i}.ts`, 1, 10, 10));
      return w.record(read("/w/a.ts", start, 81), shaped("/w/a.ts", start, start + 80, 300));
    };
    const v = after(4);
    expect(v?.kind).toBe("reread");
    expect(v?.note).toContain("lines 40-120 of /w/a.ts 5 calls ago");
    // Nearly the same lines (80 of 81) by a call that is not an exact repeat.
    expect(after(4, 41)?.kind).toBe("reread");
    expect(after(24, 41)).toBeNull();
    // An exact repeat is still the same call made again, which has no window.
    expect(after(24)?.kind).toBe("same-call");
  });

  it("counts a recent read's overlap with an old read's lines left out", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts", 1, 60), shaped("/w/a.ts", 1, 60, 300));
    for (let i = 0; i < 24; i++) w.record(read(`/w/other${i}.ts`), shaped(`/w/other${i}.ts`, 1, 10, 10));
    w.record(read("/w/a.ts", 61, 20), shaped("/w/a.ts", 61, 80, 300));
    // 41-120: lines 61-80 are recent (20 of 80, under the share); 41-60 are old.
    expect(w.record(read("/w/a.ts", 41, 80), shaped("/w/a.ts", 41, 120, 300))).toBeNull();
    // That read is recent now, so lines inside it are a reread.
    expect(w.record(read("/w/a.ts", 61, 40), shaped("/w/a.ts", 61, 100, 300))?.kind).toBe("reread");
  });

  it("doesn't count a read after one cut at the 2000-line limit, nor a repeat of it", () => {
    const w = new ProgressWatch();
    expect(w.record(read("/w/a.ts"), shaped("/w/a.ts", 1, 2000, 5000))).toBeNull();
    expect(w.record(read("/w/a.ts", 1500, 100), shaped("/w/a.ts", 1500, 1599, 5000))).toBeNull();
    const v = new ProgressWatch();
    v.record(read("/w/a.ts"), shaped("/w/a.ts", 1, 2000, 5000));
    expect(v.record(read("/w/a.ts"), shaped("/w/a.ts", 1, 2000, 5000))).toBeNull();
    // Asking for more than the limit is capped the same way.
    const u = new ProgressWatch();
    u.record(read("/w/a.ts", 1, 3000), shaped("/w/a.ts", 1, 2000, 5000));
    expect(u.record(read("/w/a.ts", 1, 3000), shaped("/w/a.ts", 1, 2000, 5000))).toBeNull();
  });

  it("doesn't count a read after one cut by '(output cut at', nor a repeat of it", () => {
    const cut = clipped(shaped("/w/a.ts", 1, 300, 300), 500);
    const w = new ProgressWatch();
    expect(w.record(read("/w/a.ts"), cut)).toBeNull();
    expect(w.record(read("/w/a.ts"), cut)).toBeNull();
    expect(w.record(read("/w/a.ts", 40, 81), shaped("/w/a.ts", 40, 120, 300))).toBeNull();
    // That last read came back whole, so a mostly overlapping one is a reread again.
    expect(w.record(read("/w/a.ts", 60, 80), shaped("/w/a.ts", 60, 139, 300))?.kind).toBe("reread");
  });
});

describe("the same-call kind", () => {
  const run = (command: string) => call("run_command", { command });

  it("catches the second identical call, however the JSON was spaced, and states the fact only", () => {
    const w = new ProgressWatch();
    expect(w.record(call("grep", { pattern: "x", path: "/w" }), "a:1: x")).toBeNull();
    const again: ToolCall = { id: "z1", name: "grep", arguments: '{ "pattern" : "x",  "path": "/w" }' };
    expect(w.record(again, "a:1: x")).toEqual({
      kind: "same-call",
      note: "Note: this exact call already ran, with nothing changed on disk since.",
      subject: 'grep { "pattern" : "x", "path": "/w" }',
    });
  });

  it("counts a call the repeat guard refused, but not a repeat of one whose last run failed", () => {
    const w = new ProgressWatch();
    w.record(call("web_search", { query: "q" }), "results");
    w.record(call("web_search", { query: "q" }), "results");
    expect(w.record(call("web_search", { query: "q" }), "Error: this exact call already ran 2 times", { ran: false })?.kind).toBe("same-call");
    const v = new ProgressWatch();
    v.record(call("web_search", { query: "q" }), "Error: offline");
    expect(v.record(call("web_search", { query: "q" }), "results")).toBeNull();
  });

  it("starts again after a successful disk-changing call", () => {
    const w = new ProgressWatch();
    w.record(call("grep", { pattern: "x", path: "/w" }), "a:1: x");
    w.record(run("npm test"), "$ npm test\nok\n[exit code 0]");
    expect(w.record(call("grep", { pattern: "x", path: "/w" }), "a:1: x")).toBeNull();
    // A failed disk change doesn't reset it.
    w.record(edit("/w/a.ts"), "Error: old_text not found");
    expect(w.record(call("grep", { pattern: "x", path: "/w" }), "a:1: x")?.kind).toBe("same-call");
  });

  it("treats any command that ran as a disk change, as the repeat guard does", () => {
    const w = new ProgressWatch();
    w.record(run("ls"), "$ ls\nboom\n[exit code 1]");
    // It ran (exit code aside), so it may have changed the disk: not a
    // same-call. Its failure coming back is a same-failure.
    expect(w.record(run("ls"), "$ ls\nboom\n[exit code 1]")?.kind).toBe("same-failure");
    // A command that succeeded counts as a disk change too, so running it
    // again is not a same-call.
    w.record(run("cat f"), "$ cat f\nhello\n[exit code 0]");
    expect(w.record(run("cat f"), "$ cat f\nhello\n[exit code 0]")?.kind).not.toBe("same-call");
  });

  it("counts an exact repeat read once, as a reread", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts", 1, 10), "x");
    const v = w.record(read("/w/a.ts", 1, 10), "x");
    expect(v?.kind).toBe("reread");
    expect(v?.note).toContain("/w/a.ts");
  });

  it("is a same-call when an exact repeat read isn't a reread (its earlier result was dropped)", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    w.forgetRead("/w/a.ts");
    expect(w.record(read("/w/a.ts"), "x")?.kind).toBe("same-call");
  });

  it("never counts a note", () => {
    const w = new ProgressWatch();
    w.record(call("add_idea", { text: "t" }), "Noted.");
    expect(w.record(call("add_idea", { text: "t" }), "Noted.")).toBeNull();
  });
});

describe("check-ins from violations", () => {
  const grep = (pattern: string) => call("grep", { pattern, path: "/w" });
  // One round of calls and results, then whether a check-in is due.
  const round = (w: ProgressWatch, ...pairs: [ToolCall, string][]) => {
    for (const [c, r] of pairs) w.record(c, r, { ran: !r.startsWith("Error: this exact call") });
    w.endRound();
    return w.checkInDue();
  };

  it(`gives the first ${FEEDBACK_NOTE_HITS} of a kind a reminder only, and the next a check-in`, () => {
    const w = new ProgressWatch();
    expect(round(w, [read("/w/a.ts"), "x"])).toBe(false);
    expect(round(w, [read("/w/a.ts", 10), "x"])).toBe(false);
    expect(round(w, [read("/w/a.ts", 20), "x"])).toBe(false);
    expect(round(w, [read("/w/a.ts", 30), "x"])).toBe(true);
    expect(w.digest().violations).toEqual({ reread: { count: 3, involved: ["/w/a.ts"] } });
  });

  it("starts the counts again once the check-in is answered", () => {
    const w = new ProgressWatch();
    for (let i = 0; i < 4; i++) round(w, [read("/w/a.ts", i + 1), "x"]);
    expect(w.checkInDue()).toBe(true);
    w.startCheckIn();
    w.markCheckIn("Looking elsewhere.");
    expect(w.digest().violations).toEqual({});
    // The read is still visible, so this is a reread again, but only the first since the check-in.
    expect(round(w, [read("/w/a.ts", 50), "x"])).toBe(false);
    expect(round(w, [read("/w/a.ts", 60), "x"])).toBe(false);
    expect(round(w, [read("/w/a.ts", 70), "x"])).toBe(true);
  });

  it("counts each kind on its own", () => {
    const w = new ProgressWatch();
    round(w, [read("/w/a.ts"), "x"], [grep("x"), "a:1"]);
    expect(round(w, [read("/w/a.ts", 5), "x"], [grep("x"), "a:1"])).toBe(false);
    // Two of each, across two paths for the rereads: still no check-in.
    expect(round(w, [read("/w/b.ts"), "y"], [read("/w/b.ts", 2), "y"], [grep("x"), "a:1"])).toBe(false);
    expect(w.digest().violations).toEqual({
      reread: { count: 2, involved: ["/w/a.ts", "/w/b.ts"] },
      "same-call": { count: 2, involved: [`grep ${JSON.stringify({ pattern: "x", path: "/w" })}`] },
    });
    // A third same-call is one.
    expect(round(w, [grep("x"), "Error: this exact call already ran 2 times"])).toBe(true);
  });
});

describe("signal scores and feedback levels", () => {
  const grep = (pattern: string) => call("grep", { pattern, path: "/w" });
  // A read of a new file each time: never a signal.
  let fresh = 0;
  const quiet = (w: ProgressWatch, times: number) => {
    for (let i = 0; i < times; i++) w.record(read(`/w/new${++fresh}.ts`), "n");
  };
  // A reread of a.ts (it must have been read once before), and its note.
  const reread = (w: ProgressWatch, at: number) => {
    const v = w.record(read("/w/a.ts", at), "x");
    expect(v?.kind).toBe("reread");
    return w.noteFor(v!);
  };

  it(`scores +1 per hit: a check-in after ${FEEDBACK_NOTE_HITS}, and the score keeps rising until it is answered`, () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    expect(w.score("reread")).toBe(0);
    expect(reread(w, 2)).toContain("Note: you read /w/a.ts");
    expect(w.score("reread")).toBe(1);
    expect(w.checkInDue()).toBe(false);
    expect(reread(w, 3)).toContain("Note:");
    expect(w.checkInDue()).toBe(false);
    // The third hit counts at once: no note, the check-in says it instead.
    expect(reread(w, 4)).toBeNull();
    expect(w.score("reread")).toBe(3);
    expect(w.checkInDue()).toBe(true);
    reread(w, 5);
    expect(w.score("reread")).toBe(4);
  });

  it("keeps a same-failure's note to its first hits too", () => {
    const w = new ProgressWatch();
    const fail = (i: number) => {
      const v = w.record(call("run_command", { command: `t # ${i}` }), `$ t # ${i}\nFAIL x\n[exit code 1]`);
      return v && w.noteFor(v);
    };
    fail(0);
    expect(fail(1)).toContain("Note:");
    expect(fail(2)).toContain("Note:");
    expect(fail(3)).toBeNull();
  });

  it(`goes back to 0 after ${FEEDBACK_DECAY_CALLS} calls with no hit, and not one call sooner`, () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    reread(w, 2);
    reread(w, 3);
    // One call short of the decay: the next hit is the third, a check-in.
    quiet(w, FEEDBACK_DECAY_CALLS - 1);
    expect(w.score("reread")).toBe(2);
    expect(reread(w, 4)).toBeNull();
    expect(w.checkInDue()).toBe(true);

    const v = new ProgressWatch();
    v.record(read("/w/a.ts"), "x");
    reread(v, 2);
    reread(v, 3);
    quiet(v, FEEDBACK_DECAY_CALLS);
    expect(v.score("reread")).toBe(0);
    // A note again: the score started over at 1.
    expect(reread(v, 4)).toContain("Note:");
    expect(v.score("reread")).toBe(1);
    expect(v.checkInDue()).toBe(false);
  });

  it("decays each kind on its own: a hit of one doesn't keep another up", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    reread(w, 2);
    reread(w, 3);
    w.record(grep("x"), "a:1");
    for (let i = 0; i < FEEDBACK_DECAY_CALLS; i++) {
      // Every other call a same-call; never a reread.
      if (i % 2) w.record(grep("x"), "a:1");
      else quiet(w, 1);
    }
    expect(w.score("reread")).toBe(0);
    expect(w.score("same-call")).toBeGreaterThan(0);
  });

  it("puts the due signal's fact, count, subjects and request in the check-in's facts", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    w.record(read("/w/b.ts"), "y");
    reread(w, 2);
    w.record(read("/w/b.ts", 2), "y");
    expect(w.digest().due).toEqual([]);
    reread(w, 3);
    const reread3 = VIOLATIONS.find((k) => k.name === "reread")!;
    expect(w.digest().due).toEqual([{ kind: "reread", fact: reread3.fact, request: reread3.request, hits: 3, involved: ["/w/a.ts", "/w/b.ts"] }]);
  });

  it("sets only the signals the check-in was about back to 0", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    w.record(grep("x"), "a:1");
    w.record(grep("x"), "a:1");
    reread(w, 2);
    reread(w, 3);
    reread(w, 4);
    expect(w.startCheckIn().due.map((s) => s.kind)).toEqual(["reread"]);
    w.markCheckIn("Reading b.ts instead.");
    expect(w.score("reread")).toBe(0);
    expect(w.score("same-call")).toBe(1);
  });

  it("quotes the answer at the last check-in about the same signal, and only that signal", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    for (const at of [2, 3, 4]) reread(w, at);
    expect(w.startCheckIn().due[0].previous).toBeUndefined();
    w.markCheckIn("  I will read b.ts instead.\n");
    // Back to the notes, then the next check-in for it quotes the answer.
    expect(reread(w, 5)).toContain("Note:");
    reread(w, 6);
    reread(w, 7);
    const d = w.startCheckIn();
    expect(d.due).toHaveLength(1);
    expect(d.due[0].previous).toBe("I will read b.ts instead.");
    // An empty answer keeps the one before.
    w.markCheckIn("");
    for (const at of [8, 9, 10]) reread(w, at);
    expect(w.startCheckIn().due[0].previous).toBe("I will read b.ts instead.");
    w.markCheckIn("Second answer.");
    // Another kind has no answer of its own to quote.
    w.record(grep("q"), "a");
    for (let i = 0; i < 3; i++) w.record(grep("q"), "a");
    expect(w.startCheckIn().due).toEqual([expect.objectContaining({ kind: "same-call" })]);
    expect(w.digest().due[0].previous).toBeUndefined();
  });

  it("never stops anything: a signal far past its check-in level only keeps the check-in due", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    for (let at = 2; at < 40; at++) reread(w, at);
    expect(w.score("reread")).toBe(38);
    expect(w.checkInDue()).toBe(true);
  });
});

describe("the same-failure kind", () => {
  // What the server returns for run_command: "$ <command>", the output, then "[exit code N]".
  const printed = (command: string, output: string, code = 1) => `$ ${command}\n${output}\n[exit code ${code}]`;
  const run = (command: string) => call("run_command", { command });
  const test = (command: string, output: string, code = 1) => [run(command), printed(command, output, code)] as const;

  it("matches a failure that differs only by timings and numbers, whatever the command", () => {
    const w = new ProgressWatch();
    expect(w.record(...test("npx vitest run a", "FAIL a.test.ts > b\nexpected 1 to be 2 at a.ts:12:5 (31ms)\nDuration 1.2s"))).toBeNull();
    const v = w.record(...test("npx vitest run a 2>&1 | tail -40", "FAIL a.test.ts > b\nexpected 1 to be 2 at a.ts:19:5 (480ms)\nDuration 3.4s"));
    expect(v?.kind).toBe("same-failure");
    expect(v?.note).toContain("same output as an earlier run");
    expect(v?.subject).toContain("npx vitest run a 2>&1");
    // An Error: result of another tool counts too.
    const w2 = new ProgressWatch();
    w2.record(call("edit_file", { path: "/w/a.ts", old_text: "x1", new_text: "y" }), "Error: old_text isn't in /w/a.ts");
    expect(w2.record(call("edit_file", { path: "/w/a.ts", old_text: "x2", new_text: "y" }), "Error: old_text isn't in /w/a.ts")?.kind).toBe("same-failure");
  });

  it("doesn't match a different failure, or the first one", () => {
    const w = new ProgressWatch();
    expect(w.record(...test("t 1", "FAIL a.test.ts\nexpected 1 to be 2"))).toBeNull();
    expect(w.record(...test("t 2", "FAIL a.test.ts\nTypeError: x is undefined"))).toBeNull();
    expect(w.record(...test("t 3", "FAIL b.test.ts\nexpected 1 to be 2"))).toBeNull();
    // Silent failures of different commands are different failures.
    expect(w.record(...test("grep foo f", "(no output)"))).toBeNull();
    expect(w.record(...test("grep bar f", "(no output)"))).toBeNull();
  });

  it("doesn't count a success, or a call the turn loop refused before it ran", () => {
    const w = new ProgressWatch();
    w.record(...test("t 1", "FAIL x"));
    expect(w.record(...test("t 2", "FAIL x", 0))).toBeNull();
    expect(w.record(run("t 3"), "Error: FAIL x", { ran: false })).toBeNull();
  });

  it("is reset by a pass of the call that gave it", () => {
    const w = new ProgressWatch();
    w.record(...test("npx vitest run a", "FAIL x (3ms)"));
    expect(w.record(...test("npx vitest run a --reporter=dot", "FAIL x (5ms)"))?.kind).toBe("same-failure");
    // A fix, and that command passes now: the failure is cleared.
    w.record(edit("/w/a.ts"), "Edited.");
    expect(w.record(...test("npx vitest run a", "1 passed (4ms)", 0))).toBeNull();
    expect(w.record(...test("npx vitest run a --bail", "FAIL x (9ms)"))).toBeNull();
    // ...and counts again once it comes back.
    expect(w.record(...test("npx vitest run a # again", "FAIL x (2ms)"))?.kind).toBe("same-failure");
  });

  it("takes an exact repeat of a failed call (a failed result asks no why, so it is no same-call)", () => {
    const w = new ProgressWatch();
    const g = () => call("grep", { pattern: "x", path: "/nope" });
    w.record(g(), "Error: no such folder");
    expect(w.record(g(), "Error: no such folder")?.kind).toBe("same-failure");
  });

  it(`gives the note ${FEEDBACK_NOTE_HITS} times, then a check-in with its request`, () => {
    const w = new ProgressWatch();
    w.record(...test("t # 0", "FAIL x"));
    const lines = [1, 2, 3].map((i) => {
      const v = w.record(...test(`t # ${i}`, "FAIL x"));
      return v && w.noteFor(v);
    });
    expect(lines[0]).toContain("Note:");
    expect(lines[1]).toContain("Note:");
    expect(lines[2]).toBeNull();
    expect(w.checkInDue()).toBe(true);
    const due = w.startCheckIn().due;
    expect(due).toEqual([expect.objectContaining({ kind: "same-failure", hits: 3 })]);
    expect(due[0].request).toBe("Before running it again, write one guess at the cause and the result that would disprove it.");
  });
});

describe("detectViolation", () => {
  const state = (over: Partial<ViolationState> = {}): ViolationState => ({
    call: read("/w/a.ts"),
    key: "read_file {}",
    result: "x",
    path: "/w/a.ts",
    failed: false,
    failure: null,
    failures: new Map(),
    versions: new Map(),
    lines: { start: 1, end: 100 },
    seenLines: new Map([["/w/a.ts", [{ start: 1, end: 100, ago: 3 }]]]),
    calledSince: new Set(),
    usable: new Set(),
    stale: 0,
    edit: null,
    failedEditBatches: new Map(),
    editedSinceRun: new Set(),
    oldTexts: new Map(),
    ...over,
  });
  const kind = (name: string, hit: boolean): ViolationKind => ({ name, detect: () => hit, note: () => `${name}!`, subject: (s) => s.path, fact: name, request: name });

  it("gives the first kind that matches, and only one", () => {
    expect(detectViolation(state(), [kind("a", false), kind("b", true), kind("c", true)])).toEqual({ kind: "b", note: "b!", subject: "/w/a.ts" });
  });

  it("gives null when none match", () => {
    expect(detectViolation(state(), [kind("a", false)])).toBeNull();
    expect(detectViolation(state({ seenLines: new Map() }))).toBeNull();
  });

  it("counts a reread only when at least half its lines are already in view", () => {
    expect(detectViolation(state({ seenLines: new Map([["/w/a.ts", [{ start: 1, end: 49, ago: 3 }]]]) }))).toBeNull();
    expect(
      detectViolation(state({ seenLines: new Map([["/w/a.ts", [{ start: 1, end: 30, ago: 3 }, { start: 81, end: 100, ago: 5 }]]]) }))?.kind,
    ).toBe("reread");
  });

  it("counts only lines read within REREAD_RECENT_CALLS calls", () => {
    const seen = (ago: number) => state({ seenLines: new Map([["/w/a.ts", [{ start: 1, end: 100, ago }]]]) });
    expect(detectViolation(seen(REREAD_RECENT_CALLS))?.kind).toBe("reread");
    expect(detectViolation(seen(REREAD_RECENT_CALLS + 1))).toBeNull();
    // An old read doesn't add to a recent one's share.
    const mixed = state({ seenLines: new Map([["/w/a.ts", [{ start: 1, end: 30, ago: 2 }, { start: 31, end: 100, ago: 40 }]]]) });
    expect(detectViolation(mixed)).toBeNull();
  });

  it("says which lines were read and how many calls ago", () => {
    expect(detectViolation(state())?.note).toBe("Note: you read lines 1-100 of /w/a.ts 3 calls ago and it hasn't changed since.");
    expect(detectViolation(state({ seenLines: new Map([["/w/a.ts", [{ start: 1, end: 100, ago: 1 }]]]) }))?.note).toContain("lines 1-100 of /w/a.ts 1 call ago");
    // A whole file of unknown length is named without lines.
    const whole = { start: 1, end: Infinity };
    expect(detectViolation(state({ lines: whole, seenLines: new Map([["/w/a.ts", [{ ...whole, ago: 2 }]]]) }))?.note).toBe(
      "Note: you read /w/a.ts 2 calls ago and it hasn't changed since.",
    );
  });
});

describe("reminders and dropped reads in the watch", () => {
  it("counts calls ago from the read the model can still see", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    w.record(call("grep", { pattern: "q", path: "/w" }), "none");
    expect(w.record(read("/w/a.ts", 5), "x")?.note).toContain("/w/a.ts 2 calls ago");
    // The reread is now the latest read.
    expect(w.record(read("/w/a.ts", 9), "x")?.note).toContain("/w/a.ts 1 call ago");
  });

  it("notes the first rereads and makes the check-in due on the third, with nothing waiting on the model's text", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    const lines = [10, 20, 30].map((at) => {
      const v = w.record(read("/w/a.ts", at), "x");
      return v && w.noteFor(v);
    });
    expect(lines[0]).toBe("Note: you read /w/a.ts 1 call ago and it hasn't changed since.");
    expect(lines[1]).toContain("Note:");
    expect(lines[2]).toBeNull();
    w.endRound();
    expect(w.checkInDue()).toBe(true);
    // As the turn loop does: the check-in is asked, then answered.
    w.startCheckIn();
    w.markCheckIn();
    const v = w.record(read("/w/a.ts", 40), "x");
    expect(v && w.noteFor(v)).toContain("/w/a.ts");
  });

  it("notes a same-call with the fact only", () => {
    const w = new ProgressWatch();
    w.record(call("grep", { pattern: "x", path: "/w" }), "a:1");
    const v = w.record(call("grep", { pattern: "x", path: "/w" }), "a:1");
    expect(v && w.noteFor(v)).toBe("Note: this exact call already ran, with nothing changed on disk since.");
    expect(w.score("same-call")).toBe(1);
  });

  it("forgets a dropped read only when it is the latest read of that path", () => {
    const w = new ProgressWatch();
    const first = read("/w/a.ts");
    w.record(first, "x");
    w.record(edit("/w/a.ts"), "Edited.");
    w.record(read("/w/a.ts", 2), "y");
    // The old read's result is dropped; the newer one is still seen.
    w.forgetCall(first);
    expect(w.record(read("/w/a.ts", 3), "y")?.kind).toBe("reread");
    const latest = read("/w/b.ts");
    w.record(latest, "z");
    w.forgetCall(latest);
    expect(w.record(read("/w/b.ts", 4), "z")).toBeNull();
    // Other tools are not reads to forget.
    const g = call("grep", { pattern: "k", path: "/w/c.ts" });
    w.record(read("/w/c.ts"), "c");
    w.forgetCall(g);
    expect(w.record(read("/w/c.ts", 2), "c")?.kind).toBe("reread");
  });

  it("an exact repeat of a call whose result was dropped is no same-call, and the guard may run it", () => {
    const w = new ProgressWatch();
    const first = read("/w/a.ts");
    w.record(first, "x");
    expect(w.canUse(callKey(first))).toBe(true);
    w.forgetCall(first);
    expect(w.canUse(callKey(first))).toBe(false);
    expect(w.record({ ...first, id: "again" }, "x")).toBeNull();
    // Its new result is in view again.
    expect(w.canUse(callKey(first))).toBe(true);
    // A grep the same way.
    const g = call("grep", { pattern: "k", path: "/w" });
    w.record(g, "a:1");
    w.forgetCall(g);
    expect(w.record({ ...g, id: "g2" }, "a:1")).toBeNull();
  });
});

describe("which rereads and repeated calls count", () => {
  const grep = () => call("grep", { pattern: "x", path: "/w" });
  const run = (command: string) => call("run_command", { command });

  it("doesn't count when the earlier result was cut off, empty or failed", () => {
    const w = new ProgressWatch();
    // A read cut off for length: reading again is no reread.
    w.record(read("/w/a.ts"), "line 1\n… (120 more lines; continue with start_line=2001)");
    expect(w.record(read("/w/a.ts"), "line 1\n… (120 more lines; continue with start_line=2001)")).toBeNull();
    // An empty read.
    w.record(read("/w/e.ts"), "");
    expect(w.record(read("/w/e.ts"), "")).toBeNull();
    // A cut-off or empty grep is no same-call.
    w.record(call("grep", { pattern: "y", path: "/w" }), "a:1\n… (output cut)");
    expect(w.record(call("grep", { pattern: "y", path: "/w" }), "a:1")).toBeNull();
    w.record(call("grep", { pattern: "z", path: "/w" }), "  ");
    expect(w.record(call("grep", { pattern: "z", path: "/w" }), "a:2")).toBeNull();
    // A failed call: a repeat of it is no same-call either.
    w.record(call("web_fetch", { url: "u" }), "Error: timed out");
    expect(w.record(call("web_fetch", { url: "u" }), "page")).toBeNull();
    expect(w.digest().violations).toEqual({});
    expect(w.score("reread") + w.score("same-call")).toBe(0);
  });

  it("counts again once the result came back whole", () => {
    const w = new ProgressWatch();
    w.record(grep(), "\n");
    w.record(grep(), "a:1");
    expect(w.record(grep(), "a:1")?.kind).toBe("same-call");
  });

  it("knows an empty command result, and one printing only its status line", () => {
    expect(resultUnusable(run("true"), "$ true\n(no output)\n[exit code 0]")).toBe(true);
    expect(resultUnusable(run("ls"), "$ ls\na.ts\n[exit code 0]")).toBe(false);
    expect(resultUnusable(run("ls"), "$ ls\na.ts\n[exit code 2]")).toBe(true);
    expect(resultUnusable(read("/w/a.ts"), "x")).toBe(false);
  });

  it("counts a hit as soon as it is recorded, with nothing waiting on the model's text", () => {
    const w = new ProgressWatch();
    w.record(read("/w/a.ts"), "x");
    w.record(grep(), "a:1");
    expect(w.record(read("/w/a.ts", 2), "x")?.kind).toBe("reread");
    expect(w.record(grep(), "a:1")?.kind).toBe("same-call");
    expect(w.score("reread")).toBe(1);
    expect(w.score("same-call")).toBe(1);
    expect(w.digest().violations).toEqual({
      reread: { count: 1, involved: ["/w/a.ts"] },
      "same-call": { count: 1, involved: [`grep ${JSON.stringify({ pattern: "x", path: "/w" })}`] },
    });
  });
});
