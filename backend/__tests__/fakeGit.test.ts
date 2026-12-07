import { afterEach, describe, expect, it, vi } from "vitest";

// execFile is replaced so a call that slips past the fake can't start git.
const execFile = vi.hoisted(() => vi.fn());
vi.mock("../io/exec.ts", () => ({ execFile }));

const { resetGitRunner, runGit, setGitRunner } = await import("../io/git.ts");
const { fakeGit, UnmockedGitError } = await import("./support/fakeGit.ts");

const opts = { why: "git.status", quiet: true, timeout: 10_000 };

afterEach(() => {
  resetGitRunner();
  execFile.mockReset();
});

describe("fakeGit", () => {
  it("answers a call from the first handler whose args and folder match", async () => {
    const git = fakeGit([
      { args: ["rev-parse", "HEAD"], cwd: "/other", stdout: "wrong\n" },
      { args: ["rev-parse", /^HEAD$/], cwd: "/repo", stdout: "abc123\n" },
      { args: ["rev-parse", "HEAD"], stdout: "later\n" },
    ]);
    expect(await runGit("/repo", ["rev-parse", "HEAD"], opts)).toBe("abc123\n");
    expect(await runGit("/elsewhere", ["rev-parse", "HEAD"], opts)).toBe("later\n");
    expect(execFile).not.toHaveBeenCalled();
    git.restore();
  });

  it("matches the whole argument list, or a test of it", async () => {
    fakeGit([
      { args: ["status"], stdout: "exact" },
      { args: (args) => args[0] === "status", stdout: "tested" },
    ]);
    expect(await runGit("/repo", ["status"], opts)).toBe("exact");
    expect(await runGit("/repo", ["status", "--porcelain"], opts)).toBe("tested");
  });

  it("lets a function answer each call in turn", async () => {
    let n = 0;
    fakeGit([{ args: ["log"], stdout: (call) => `${call.cwd} ${++n}` }]);
    expect(await runGit("/repo", ["log"], opts)).toBe("/repo 1");
    expect(await runGit("/repo", ["log"], opts)).toBe("/repo 2");
  });

  it("fails with an error shaped like node's execFile error", async () => {
    fakeGit([{ args: ["merge", "x"], fail: { code: 128, stderr: "fatal: bad\n", stdout: "partial" } }]);
    const err = await runGit("/repo", ["merge", "x"], opts).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).toMatchObject({ code: 128, stderr: "fatal: bad\n", stdout: "partial", killed: false, signal: null, cmd: "git merge x" });
    expect(err.message).toBe("Command failed: git merge x\nfatal: bad\n");
  });

  it("fails like a timeout when given a signal", async () => {
    fakeGit([{ args: ["fetch"], fail: { signal: "SIGTERM" } }]);
    await expect(runGit("/repo", ["fetch"], opts)).rejects.toMatchObject({ code: null, killed: true, signal: "SIGTERM", stderr: "", stdout: "" });
  });

  it("refuses an unmatched call with the args, the folder, the test name and the fix", async () => {
    fakeGit([{ args: ["status"], stdout: "" }]);
    const err = await runGit("/repo/x", ["worktree", "list"], opts).catch((e) => e);
    expect(err).toBeInstanceOf(UnmockedGitError);
    expect(err.message).toContain("git worktree list");
    expect(err.message).toContain("in folder: /repo/x");
    expect(err.message).toContain("refuses an unmatched call");
    expect(err.message).toContain("fakeGit(...)");
    expect(err.message).toContain("integration tests");
    expect(execFile).not.toHaveBeenCalled();
  });

  it("records every call in order, matched or not, with the full call", async () => {
    const git = fakeGit([{ args: ["status"], stdout: "" }]);
    await runGit("/a", ["status"], { ...opts, env: { GIT_OPTIONAL_LOCKS: "0" } });
    await runGit("/b", ["nope"], opts).catch(() => {});
    expect(git.calls.map((c) => [c.cwd, c.args])).toEqual([
      ["/a", ["status"]],
      ["/b", ["nope"]],
    ]);
    expect(git.calls[0]).toMatchObject({ why: "git.status", quiet: true, timeout: 10_000, env: { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } });
  });

  it("restore puts back the runner that was there before, not always the real one", async () => {
    setGitRunner(async () => "before");
    const git = fakeGit([{ args: ["status"], stdout: "fake" }]);
    expect(await runGit("/repo", ["status"], opts)).toBe("fake");
    git.restore();
    expect(await runGit("/repo", ["status"], opts)).toBe("before");
    expect(execFile).not.toHaveBeenCalled();
  });
});
