import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

// node's execFile and spawn are replaced so a call that slips past a refusal
// can't start anything; they record what would have started.
const nodeExecFile = vi.hoisted(() =>
  vi.fn((_program: string, _args: string[], _options: unknown, done: (err: Error | null, stdout: string, stderr: string) => void) => done(null, "real\n", "")),
);
const nodeSpawn = vi.hoisted(() => vi.fn(() => Object.assign(new EventEmitter(), { pid: undefined })));
vi.mock("node:child_process", () => ({ execFile: nodeExecFile, spawn: nodeSpawn }));

// The real browser runner's first step after loading puppeteer is a temp
// profile; failing it here shows the real runner was reached, with no Chrome.
vi.mock("../io/fs.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../io/fs.ts")>()),
  makeTempDir: vi.fn(async () => {
    throw new Error("reached the real browser runner");
  }),
}));

const { execFile, spawn } = await import("../io/exec.ts");
const { execShell, readShellLoginEnv, runShell } = await import("../io/shell.ts");
const { visitPage } = await import("../io/browser.ts");
const { UnmockedShellError } = await import("./support/fakeShell.ts");
const { UnmockedBrowserError } = await import("./support/fakeBrowser.ts");
const { UnmockedProgramError } = await import("./support/unmockedProgram.ts");
const { useRealBrowser, useRealGit, useRealPrograms, useRealShell } = await import("./support/noRealPrograms.ts");

const shellRun = {
  shell: "/bin/zsh",
  command: "npm test",
  cwd: "/repo",
  env: {},
  why: "terminal.run",
  timeoutMs: 1000,
  maxOutputChars: 1000,
};
const visit = { chrome: "/Applications/Chrome", url: "http://localhost:5173/", why: "inspect.profile", timeoutMs: 1000, scripts: [] };

describe("the test setup refuses programs", () => {
  it("refuses a streamed shell run with the command, the folder, the test name and the fix", async () => {
    const err = await runShell(shellRun).catch((e) => e);
    expect(err).toBeInstanceOf(UnmockedShellError);
    expect(err.message).toContain("/bin/zsh -c npm test");
    expect(err.message).toContain("in folder: /repo");
    expect(err.message).toContain("test: the test setup refuses programs > refuses a streamed shell run");
    expect(err.message).toContain("Give this test a fake with fakeShell(...)");
    expect(err.message).toContain("or move it to the integration tests");
    expect(nodeSpawn).not.toHaveBeenCalled();
  });

  it("refuses a shell run to the end and a login environment read", async () => {
    const run = await execShell({ shell: "sh", command: "git merge-tree x", cwd: "/repo", why: "git.merge.check", timeout: 1000 }).catch((e) => e);
    expect(run).toBeInstanceOf(UnmockedShellError);
    expect(run.message).toContain("sh -c git merge-tree x");
    const env = await readShellLoginEnv({ shell: "/bin/zsh", why: "terminal.login-env", timeoutMs: 1000 }).catch((e) => e);
    expect(env).toBeInstanceOf(UnmockedShellError);
    expect(env.message).toContain("/bin/zsh -lc 'env -0' (reading the login environment)");
    expect(nodeExecFile).not.toHaveBeenCalled();
    expect(nodeSpawn).not.toHaveBeenCalled();
  });

  it("refuses a page visit with the URL, the browser, the test name and the fix", async () => {
    const err = await visitPage(visit).catch((e) => e);
    expect(err).toBeInstanceOf(UnmockedBrowserError);
    expect(err.message).toContain("open http://localhost:5173/");
    expect(err.message).toContain("with: /Applications/Chrome");
    expect(err.message).toContain("test: the test setup refuses programs > refuses a page visit");
    expect(err.message).toContain("Give this test a fake with fakeBrowser(...)");
  });

  it("refuses any program started through execFile, with the program, args, folder, test name and fix", async () => {
    const err = await execFile("osascript", ["-e", "choose folder"], { cwd: "/Users/me" }, { why: "file.pick" }).catch((e) => e);
    expect(err).toBeInstanceOf(UnmockedProgramError);
    expect(err.message).toContain("Unit tests don't start real programs");
    expect(err.message).toContain("osascript -e choose folder");
    expect(err.message).toContain("in folder: /Users/me");
    expect(err.message).toContain("why: file.pick");
    expect(err.message).toContain("test: the test setup refuses programs > refuses any program started through execFile");
    expect(err.message).toContain("Fake what starts it (fakeGit, fakeShell, fakeBrowser");
    expect(err.message).toContain("or move it to the integration tests");
    expect(nodeExecFile).not.toHaveBeenCalled();
  });

  it("refuses any program started through spawn, before it starts", () => {
    let err: unknown;
    try {
      spawn("whisper-cli", ["-f", "a.wav"], { stdio: "pipe" }, { why: "voice.transcribe" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(UnmockedProgramError);
    expect((err as Error).message).toContain("whisper-cli -f a.wav");
    expect((err as Error).message).toContain("in folder: (the server's own)");
    expect(nodeSpawn).not.toHaveBeenCalled();
  });

  it("refuses git and shells straight through execFile too", async () => {
    await expect(execFile("git", ["status"], { cwd: "/repo" }, { why: "git.status" })).rejects.toBeInstanceOf(UnmockedProgramError);
    await expect(execFile("/bin/sh", ["-c", "true"], {}, { why: "x" })).rejects.toBeInstanceOf(UnmockedProgramError);
    expect(nodeExecFile).not.toHaveBeenCalled();
  });
});

// Each useReal… applies to the suite it is called in; here a describe stands
// in for an integration file, with child_process still mocked so nothing starts.
describe("useRealGit", () => {
  useRealGit();

  it("lets git through the gate, and nothing else", async () => {
    expect(await execFile("git", ["status"], { cwd: "/repo" }, { why: "git.status", quiet: true })).toEqual({ stdout: "real\n", stderr: "" });
    await expect(execFile("sh", ["-c", "true"], {}, { why: "x" })).rejects.toBeInstanceOf(UnmockedProgramError);
  });
});

describe("useRealShell", () => {
  useRealShell();

  it("puts the real shell runner in place and lets shells through the gate", async () => {
    expect(await execShell({ shell: "sh", command: "true", cwd: "/repo", why: "git.merge.check", timeout: 1000 })).toEqual({ stdout: "real\n", stderr: "" });
    expect(nodeExecFile).toHaveBeenCalledWith("sh", ["-c", "true"], expect.objectContaining({ cwd: "/repo" }), expect.any(Function));
    await execFile("/bin/zsh", ["-c", "true"], {}, { why: "x", quiet: true });
    await execFile("bash", ["-c", "true"], {}, { why: "x", quiet: true });
  });

  it("still refuses other programs", async () => {
    await expect(execFile("git", ["status"], {}, { why: "git.status" })).rejects.toBeInstanceOf(UnmockedProgramError);
  });
});

describe("useRealBrowser", () => {
  useRealBrowser();

  it("puts the real browser runner in place", async () => {
    await expect(visitPage(visit)).rejects.toThrow("reached the real browser runner");
  });
});

describe("useRealPrograms", () => {
  useRealPrograms();

  it("lets every program through and puts every real runner in place", async () => {
    expect(await execFile("osascript", ["-e", "x"], {}, { why: "file.pick", quiet: true })).toEqual({ stdout: "real\n", stderr: "" });
    expect(await execShell({ shell: "sh", command: "true", cwd: "/repo", why: "git.merge.check", timeout: 1000 })).toEqual({ stdout: "real\n", stderr: "" });
    await expect(visitPage(visit)).rejects.toThrow("reached the real browser runner");
  });
});
