import { afterEach, describe, expect, it, vi } from "vitest";

// execFile is replaced so no test here starts git.
const execFile = vi.hoisted(() => vi.fn());
vi.mock("../io/exec.ts", () => ({ execFile }));

const { realGitRunner, resetGitRunner, runGit, setGitRunner } = await import("../io/git.ts");

afterEach(() => {
  resetGitRunner();
  execFile.mockReset();
});

describe("io.git: runGit", () => {
  it("hands a swapped runner the call, with GIT_TERMINAL_PROMPT=0 on top of the extra env", async () => {
    const seen: unknown[] = [];
    setGitRunner(async (call) => {
      seen.push(call);
      return "abc123\n";
    });
    const out = await runGit("/repo", ["rev-parse", "HEAD"], { why: "git.status", quiet: true, timeout: 10_000, maxBuffer: 8, env: { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "1" } });
    expect(out).toBe("abc123\n");
    expect(seen).toEqual([
      { cwd: "/repo", args: ["rev-parse", "HEAD"], why: "git.status", quiet: true, timeout: 10_000, maxBuffer: 8, env: { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } },
    ]);
    expect(execFile).not.toHaveBeenCalled();
  });

  it("rejects with the runner's error unchanged", async () => {
    const err = Object.assign(new Error("Command failed: git status"), { code: 128, stderr: "fatal: not a git repository" });
    setGitRunner(async () => {
      throw err;
    });
    await expect(runGit("/nowhere", ["status"], { why: "git.status", timeout: 1_000 })).rejects.toBe(err);
  });

  it("hands back the runner it replaced", () => {
    // The test setup starts every test with a refusing runner; begin from the real one.
    resetGitRunner();
    const first = async () => "first";
    expect(setGitRunner(first)).toBe(realGitRunner);
    expect(setGitRunner(async () => "second")).toBe(first);
  });

  it("goes back to the real runner after reset", async () => {
    setGitRunner(async () => "fake");
    resetGitRunner();
    execFile.mockResolvedValue({ stdout: "real\n", stderr: "" });
    expect(await runGit("/repo", ["status"], { why: "git.worktree", timeout: 30_000 })).toBe("real\n");
    expect(execFile).toHaveBeenCalledTimes(1);
  });
});

describe("io.git: the real runner", () => {
  it("starts git through execFile with the process env, the limits and the audit's why", async () => {
    execFile.mockResolvedValue({ stdout: "out\n", stderr: "" });
    const out = await realGitRunner({ cwd: "/repo", args: ["log"], why: "git.merge", timeout: 60_000, maxBuffer: 8, env: { GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true" } });
    expect(out).toBe("out\n");
    const [program, args, options, why] = execFile.mock.calls[0];
    expect(program).toBe("git");
    expect(args).toEqual(["log"]);
    expect(options).toMatchObject({ cwd: "/repo", timeout: 60_000, maxBuffer: 8, env: { GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true" } });
    expect(options.env.PATH).toBe(process.env.PATH);
    expect(why).toEqual({ why: "git.merge" });
  });

  it("passes quiet through and leaves maxBuffer to node when not given", async () => {
    execFile.mockResolvedValue({ stdout: "", stderr: "" });
    await realGitRunner({ cwd: "/repo", args: ["status"], why: "git.status", quiet: true, timeout: 10_000, env: { GIT_TERMINAL_PROMPT: "0" } });
    const [, , options, why] = execFile.mock.calls[0];
    expect("maxBuffer" in options).toBe(false);
    expect(why).toEqual({ why: "git.status", quiet: true });
  });

  it("rejects with execFile's error unchanged", async () => {
    const err = Object.assign(new Error("Command failed"), { code: 1, stdout: "", stderr: "boom" });
    execFile.mockRejectedValue(err);
    await expect(realGitRunner({ cwd: "/repo", args: ["merge"], why: "git.merge", timeout: 1_000, env: {} })).rejects.toBe(err);
  });
});
