import { describe, expect, it, vi } from "vitest";

// execFile is replaced so a call that slips past the refusal can't start git.
const execFile = vi.hoisted(() => vi.fn(async () => ({ stdout: "real\n", stderr: "" })));
vi.mock("../io/exec.ts", () => ({ execFile }));

const { runGit } = await import("../io/git.ts");
const { fakeGit, UnmockedGitError } = await import("./support/fakeGit.ts");
const { useRealGit } = await import("./support/noRealPrograms.ts");

const opts = { why: "git.status", quiet: true, timeout: 10_000 };

describe("the test setup refuses git", () => {
  it("refuses an unfaked call with the args, the folder, the test name and the fix", async () => {
    const err = await runGit("/repo/sub", ["status", "--porcelain"], opts).catch((e) => e);
    expect(err).toBeInstanceOf(UnmockedGitError);
    expect(err.message).toContain("git status --porcelain");
    expect(err.message).toContain("in folder: /repo/sub");
    expect(err.message).toContain("test: the test setup refuses git > refuses an unfaked call");
    expect(err.message).toContain("Give this test a fake with fakeGit(...)");
    expect(err.message).toContain("or move it to the integration tests");
    expect(execFile).not.toHaveBeenCalled();
  });

  it("a fake answers over the refusal, and its restore puts the refusal back", async () => {
    const git = fakeGit([{ args: ["status"], stdout: "faked" }]);
    expect(await runGit("/repo", ["status"], opts)).toBe("faked");
    git.restore();
    await expect(runGit("/repo", ["status"], opts)).rejects.toBeInstanceOf(UnmockedGitError);
  });

  it("starts each test refused, whatever the last test left installed", async () => {
    fakeGit([{ args: ["status"], stdout: "left behind" }]);
    expect(await runGit("/repo", ["status"], opts)).toBe("left behind");
  });

  it("(the test after) is refused again", async () => {
    await expect(runGit("/repo", ["status"], opts)).rejects.toBeInstanceOf(UnmockedGitError);
    expect(execFile).not.toHaveBeenCalled();
  });
});

// useRealGit applies to the suite it is called in; here a describe stands in
// for an integration file, with execFile still mocked so nothing starts.
describe("useRealGit", () => {
  useRealGit();

  it("puts the real runner in place, which reaches execFile", async () => {
    expect(await runGit("/repo", ["status"], opts)).toBe("real\n");
    expect(execFile).toHaveBeenCalledWith("git", ["status"], expect.objectContaining({ cwd: "/repo" }), { why: "git.status", quiet: true });
  });
});
