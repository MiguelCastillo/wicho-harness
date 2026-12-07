// Guard: the work list and the per-chat worktree status are polled, so every git
// call they make must be read-only, quiet and lock-free (AGENTS.md, "Git load").
// This reads the source of both helpers and fails when one stops being so.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const files = ["work/workInProgress.ts", "work/worktreeStatus.ts"];
const source = (f: string) => readFileSync(path.join(__dirname, "..", f), "utf8");

// Subcommands the polled helpers may run; every one only reads.
const ALLOWED = new Set(["status", "rev-parse", "symbolic-ref", "worktree", "cherry", "rev-list", "diff", "log", "branch"]);

// The text inside the parentheses of a call starting at `open` (the "(" index).
function callArgs(src: string, open: number): string {
  let depth = 0;
  let quote = "";
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error("unbalanced call");
}

// Each call of the file's own git helper, as its literal arguments after the folder.
function gitCalls(src: string): string[][] {
  const calls: string[][] = [];
  for (const m of src.matchAll(/(?<!function )(?<![\w.])git\(/g)) {
    const args = callArgs(src, m.index! + m[0].length - 1);
    // Drop the folder argument, keep the rest as raw argument texts.
    const rest = args.slice(args.indexOf(",") + 1);
    calls.push([...rest.matchAll(/"([^"]*)"|`([^`]*)`/g)].map((x) => x[1] ?? x[2]));
  }
  return calls;
}

// The subcommand: the first literal that isn't a "-c name=value" pair.
function subcommand(args: string[]): string {
  let i = 0;
  while (args[i] === "-c") i += 2;
  return args[i];
}

describe.each(files)("%s git helper", (f) => {
  const src = source(f);
  const helper = src.slice(src.indexOf("async function git("), src.indexOf("\n}\n", src.indexOf("async function git(")));

  it("is lock-free, quiet and tagged git.status", () => {
    expect(helper).toContain('GIT_OPTIONAL_LOCKS: "0"');
    expect(helper).toMatch(/why:\s*"git\.status",\s*quiet:\s*true\b/);
  });

  it("does not run git any other way", () => {
    expect(src.match(/runGit\(/g)?.length).toBe(1);
    expect(src).not.toMatch(/execFile|spawn/);
    expect(src).not.toMatch(/node:child_process/);
  });

  it("only runs read-only subcommands", () => {
    const calls = gitCalls(src);
    expect(calls.length).toBeGreaterThan(0);
    for (const args of calls) {
      const sub = subcommand(args);
      expect(ALLOWED.has(sub), `git ${args.join(" ")}`).toBe(true);
      if (sub === "worktree") expect(args[args.indexOf("worktree") + 1], `git ${args.join(" ")}`).toBe("list");
    }
  });

  it("turns the file-system monitor off on every status call", () => {
    const statuses = gitCalls(src).filter((a) => subcommand(a) === "status");
    expect(statuses.length).toBeGreaterThan(0);
    for (const args of statuses) {
      expect(args.slice(0, 2), `git ${args.join(" ")}`).toEqual(["-c", "core.fsmonitor=false"]);
    }
  });
});
