// Guard: loading the work list costs a fixed number of git calls, so a new
// per-worktree command shows up here. If this fails because you added a git
// call, the new number must be justified in the commit (AGENTS.md, "Git load").

import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useRealGit } from "../support/noRealPrograms.ts";

// Home is a temp folder before anything loads: never the real the data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

// Counts every program the work list starts, and still runs it.
const spy = vi.hoisted(() => ({ calls: [] as string[][] }));
vi.mock("../../io/exec.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../io/exec.ts")>();
  return {
    ...actual,
    execFile: (program: string, args: string[], ...rest: unknown[]) => {
      spy.calls.push([program, ...args]);
      return (actual.execFile as (...a: unknown[]) => unknown)(program, args, ...rest);
    },
  };
});

const { workInProgress } = await import("../../work/workInProgress.ts");
const { clearListCache, listSettings, workInProgressRoutes } = await import("../../api/workInProgressRoutes.ts");

// The current cost. Change these only with a stated reason.
const BASE_CALLS = 5;
const CALLS_PER_WORKTREE = 4;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });

function makeRepo(worktrees: number): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "wip-count-")));
  const repo = path.join(root, "repo");
  git(root, "init", "-b", "main", repo);
  writeFileSync(path.join(repo, "a.txt"), "a\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "first");
  for (let i = 0; i < worktrees; i++) {
    const wt = path.join(root, `feat${i}`);
    git(repo, "worktree", "add", "-b", `feat${i}`, wt);
    writeFileSync(path.join(wt, "b.txt"), `b${i}\n`);
    git(wt, "add", "-A");
    git(wt, "commit", "-m", `add b${i}`);
    writeFileSync(path.join(wt, "c.txt"), "c\n");
  }
  return repo;
}

// Builds real repositories, so every test here runs the real git.
useRealGit();

describe("work list git cost", () => {
  beforeEach(() => {
    spy.calls = [];
    clearListCache();
    listSettings.load = workInProgress;
    listSettings.now = () => 1000;
  });

  it("costs a base number of calls plus a fixed number per worktree", async () => {
    const counts: number[] = [];
    for (const n of [1, 3]) {
      const repo = makeRepo(n);
      spy.calls = [];
      const list = await workInProgress(repo);
      expect(list.length, "the list must really have run git").toBeGreaterThan(0);
      counts.push(spy.calls.length);
      expect(
        spy.calls.length,
        `${n} worktrees:\n${spy.calls.map((c) => c.join(" ")).join("\n")}`,
      ).toBe(BASE_CALLS + CALLS_PER_WORKTREE * n);
    }
    expect(counts[1] - counts[0]).toBe(CALLS_PER_WORKTREE * 2);
  });

  it("makes no git calls for a second load inside the cache window", async () => {
    const repo = makeRepo(2);
    const load = () => {
      let text = "";
      const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t.toString()) };
      const req = { headers: {}, [Symbol.asyncIterator]: async function* () {} };
      return workInProgressRoutes({
        req: req as never,
        res: res as never,
        parts: ["work-in-progress"],
        method: "GET",
        search: `?dir=${encodeURIComponent(repo)}`,
      }).then(() => text);
    };
    await load();
    expect(spy.calls.length).toBeGreaterThan(0);
    spy.calls = [];
    await load();
    expect(spy.calls.length).toBe(0);
  });
});
