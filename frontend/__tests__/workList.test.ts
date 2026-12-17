import { describe, expect, it } from "vitest";
import type { WorkEntry } from "../../shared/api";
import {
  DEFAULT_DOT_COLOR,
  bucketCounts,
  bucketLook,
  bucketOf,
  defaultBuckets,
  matchesBuckets,
  workBuckets,
  workState,
} from "../state/workList";

const entry = (over: Partial<WorkEntry>): WorkEntry => ({
  kind: "worktree",
  name: "w",
  branch: "llama/w",
  folder: "/tmp/w",
  uncommitted: 0,
  unmerged: 1,
  files: [],
  filesTotal: 0,
  lastCommitSubject: "Do it",
  lastCommitTime: null,
  merged: false,
  purpose: "Make the thing",
  source: "abc123",
  ...over,
});

describe("workState", () => {
  it("names the state from the entry's kind and files", () => {
    expect(workState(entry({ kind: "loose" }))).toBe("Has uncommitted files");
    expect(workState(entry({ uncommitted: 2 }))).toBe("Has uncommitted files");
    expect(workState(entry({ merged: true }))).toBe("Merged");
    expect(workState(entry({ merged: true, uncommitted: 11 }))).toBe("Has uncommitted files");
    expect(workState(entry({}))).toBe("Finished and committed");
    expect(workState(entry({ kind: "branch" }))).toBe("Needs a decision");
  });
});

describe("work buckets", () => {
  it("puts each entry in its own state's bucket", () => {
    expect(bucketOf(entry({ kind: "branch" }))).toBe("Needs a decision");
    expect(bucketOf(entry({}))).toBe("Finished and committed");
  });

  it("lists the buckets the entries sit in, known states in registry order", () => {
    const entries = [
      entry({ merged: true }), // Merged
      entry({ kind: "loose" }), // Has uncommitted files
      entry({ kind: "branch" }), // Needs a decision
      entry({}), // Finished and committed
    ];
    expect(workBuckets(entries)).toEqual(["Needs a decision", "Has uncommitted files", "Finished and committed", "Merged"]);
  });

  it("lists a bucket once and leaves out buckets with no entry", () => {
    const entries = [entry({}), entry({})];
    expect(workBuckets(entries)).toEqual(["Finished and committed"]);
    expect(workBuckets([])).toEqual([]);
  });

  it("counts entries per bucket", () => {
    const counts = bucketCounts([entry({ kind: "branch" }), entry({}), entry({ kind: "branch" })]);
    expect(counts["Needs a decision"]).toBe(2);
    expect(counts["Finished and committed"]).toBe(1);
    expect(counts["Merged"]).toBeUndefined();
  });

  it("shows an entry under any checked bucket holding it, and nothing under none", () => {
    const e = entry({ kind: "branch" });
    expect(matchesBuckets(e, ["Needs a decision"])).toBe(true);
    expect(matchesBuckets(e, ["Merged", "Needs a decision"])).toBe(true);
    expect(matchesBuckets(e, ["Merged"])).toBe(false);
    expect(matchesBuckets(e, [])).toBe(false);
  });

  it("checks every bucket present by default, so a new type shows without touching the filter", () => {
    const entries = [entry({ kind: "branch" }), entry({ merged: true })];
    expect(defaultBuckets(entries)).toEqual(workBuckets(entries));
    for (const b of defaultBuckets(entries)) expect(matchesBuckets(entries.find((e) => bucketOf(e) === b)!, defaultBuckets(entries))).toBe(true);
  });
});

describe("bucket look", () => {
  it("gives known states their registry label and colour", () => {
    expect(bucketLook("Needs a decision")).toEqual({ label: "Needs a decision", color: "warning" });
    expect(bucketLook("Has uncommitted files")).toEqual({ label: "Has uncommitted files", color: "warning" });
    expect(bucketLook("Finished and committed")).toEqual({ label: "Finished and committed", color: "success" });
    expect(bucketLook("Merged")).toEqual({ label: "Merged", color: "grey" });
  });

  it("falls back to the state's own name and the default colour for an unknown one", () => {
    expect(bucketLook("Awaiting review")).toEqual({ label: "Awaiting review", color: DEFAULT_DOT_COLOR });
    expect(DEFAULT_DOT_COLOR).toBe("grey");
  });
});