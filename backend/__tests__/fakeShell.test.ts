import { afterEach, describe, expect, it, vi } from "vitest";

// spawn and execFile are replaced so a call that slips past the fake can't
// start a shell.
const spawn = vi.hoisted(() => vi.fn());
const execFile = vi.hoisted(() => vi.fn());
vi.mock("../io/exec.ts", () => ({ spawn, execFile }));

const { execShell, readShellLoginEnv, resetShellRunner, runShell, setShellRunner } = await import("../io/shell.ts");
const { fakeShell, refusingShellRunner, UnmockedShellError } = await import("./support/fakeShell.ts");

const run = { shell: "/bin/zsh", cwd: "/repo", env: {}, why: "terminal.run", timeoutMs: 120_000, maxOutputChars: 1000 };
const exec = { shell: "sh", cwd: "/repo", why: "git.merge.check", timeout: 60_000 };

afterEach(() => {
  resetShellRunner();
  spawn.mockReset();
  execFile.mockReset();
});

describe("fakeShell", () => {
  it("answers a command from the first handler whose command, shell and folder match", async () => {
    const shell = fakeShell([
      { command: "ls", cwd: "/other", output: "wrong" },
      { command: "ls", shell: "bash", output: "wrong shell" },
      { command: /^l/, cwd: "/repo", output: "a\nb\n" },
      { command: "ls", output: "later" },
    ]);
    expect(await runShell({ ...run, command: "ls" })).toEqual({ output: "a\nb\n", cut: false, code: 0, killedBy: null, timedOut: false, aborted: false });
    expect((await runShell({ ...run, command: "ls", cwd: "/elsewhere" })).output).toBe("later");
    expect(spawn).not.toHaveBeenCalled();
    shell.restore();
  });

  it("matches a command by a test of it, and lets a function answer each call in turn", async () => {
    let n = 0;
    fakeShell([{ command: (c) => c.startsWith("npm "), output: (call) => `${call.kind} ${call.cwd} ${++n}` }]);
    expect((await runShell({ ...run, command: "npm test" })).output).toBe("stream /repo 1");
    expect(await execShell({ ...exec, command: "npm run build" })).toEqual({ stdout: "exec /repo 2", stderr: "" });
  });

  it("says how a streamed run failed: exit code, time limit or signal", async () => {
    fakeShell([
      { command: "false", fail: { code: 3, stdout: "out ", stderr: "err" } },
      { command: "slow", fail: { timedOut: true } },
      { command: "killed", fail: { killedBy: "SIGTERM" } },
    ]);
    expect(await runShell({ ...run, command: "false" })).toEqual({ output: "out err", cut: false, code: 3, killedBy: null, timedOut: false, aborted: false });
    expect(await runShell({ ...run, command: "slow" })).toMatchObject({ code: null, killedBy: "SIGKILL", timedOut: true, aborted: false });
    expect(await runShell({ ...run, command: "killed" })).toMatchObject({ code: null, killedBy: "SIGTERM", timedOut: false });
  });

  it("cuts streamed output at the call's limit", async () => {
    fakeShell([{ command: "yes", output: "y".repeat(50) }]);
    expect(await runShell({ ...run, command: "yes", maxOutputChars: 10 })).toMatchObject({ output: "y".repeat(10), cut: true });
  });

  it("runs a command until its signal aborts, and stops one aborted already", async () => {
    fakeShell([{ command: "sleep 100", untilAborted: true, output: "partial" }]);
    const c = new AbortController();
    const pending = runShell({ ...run, command: "sleep 100", signal: c.signal });
    c.abort();
    expect(await pending).toEqual({ output: "partial", cut: false, code: null, killedBy: "SIGKILL", timedOut: false, aborted: true });
    expect(await runShell({ ...run, command: "sleep 100", signal: c.signal })).toMatchObject({ aborted: true });
    await expect(runShell({ ...run, command: "sleep 100" })).rejects.toThrow("has no signal");
  });

  it("fails a run to the end with an error shaped like node's execFile error", async () => {
    fakeShell([
      { command: "npm test", fail: { code: 2, stdout: "1 failed", stderr: "boom\n" } },
      { command: "slow", fail: { timedOut: true } },
      { command: "ok", output: "fine", stderr: "warn" },
    ]);
    const err = await execShell({ ...exec, command: "npm test" }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).toMatchObject({ code: 2, stdout: "1 failed", stderr: "boom\n", killed: false, signal: null, cmd: "sh -c npm test" });
    expect(err.message).toBe("Command failed: sh -c npm test\nboom\n");
    await expect(execShell({ ...exec, command: "slow" })).rejects.toMatchObject({ code: null, killed: true, signal: "SIGTERM" });
    expect(await execShell({ ...exec, command: "ok" })).toEqual({ stdout: "fine", stderr: "warn" });
    expect(execFile).not.toHaveBeenCalled();
  });

  it("answers the login environment from a loginEnv handler, for its shell when given", async () => {
    fakeShell([
      { loginEnv: { ok: false, code: 1 }, shell: "/bin/bash" },
      { loginEnv: { ok: true, env: { PATH: "/opt/bin" } } },
    ]);
    expect(await readShellLoginEnv({ shell: "/bin/bash", why: "terminal.login-env", timeoutMs: 5000 })).toEqual({ ok: false, code: 1 });
    expect(await readShellLoginEnv({ shell: "/bin/zsh", why: "terminal.login-env", timeoutMs: 5000 })).toEqual({ ok: true, env: { PATH: "/opt/bin" } });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("refuses an unmatched call with the command, the folder, the test name and the fix", async () => {
    fakeShell([{ command: "ls", output: "" }]);
    const err = await runShell({ ...run, command: "rm -rf build", cwd: "/repo/x" }).catch((e) => e);
    expect(err).toBeInstanceOf(UnmockedShellError);
    expect(err.message).toContain("/bin/zsh -c rm -rf build");
    expect(err.message).toContain("in folder: /repo/x");
    expect(err.message).toContain("refuses an unmatched call");
    expect(err.message).toContain("fakeShell(...)");
    expect(err.message).toContain("integration tests");
    await expect(execShell({ ...exec, command: "make" })).rejects.toThrow("sh -c make");
    await expect(readShellLoginEnv({ shell: "/bin/zsh", why: "terminal.login-env", timeoutMs: 5000 })).rejects.toThrow("reading the login environment");
    expect(spawn).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });

  it("has a runner that refuses every kind of call, for the test setup", async () => {
    setShellRunner(refusingShellRunner);
    await expect(runShell({ ...run, command: "ls" })).rejects.toBeInstanceOf(UnmockedShellError);
    await expect(execShell({ ...exec, command: "ls" })).rejects.toBeInstanceOf(UnmockedShellError);
    await expect(readShellLoginEnv({ shell: "/bin/zsh", why: "terminal.login-env", timeoutMs: 5000 })).rejects.toBeInstanceOf(UnmockedShellError);
  });

  it("records every call in order, matched or not, with the full call", async () => {
    const shell = fakeShell([{ command: "ls", output: "" }]);
    await runShell({ ...run, command: "ls" });
    await execShell({ ...exec, command: "nope" }).catch(() => {});
    await readShellLoginEnv({ shell: "/bin/zsh", why: "terminal.login-env", timeoutMs: 5000 }).catch(() => {});
    expect(shell.calls.map((c) => c.kind)).toEqual(["stream", "exec", "loginEnv"]);
    expect(shell.calls[0]).toMatchObject({ command: "ls", cwd: "/repo", why: "terminal.run", timeoutMs: 120_000 });
    expect(shell.calls[1]).toMatchObject({ shell: "sh", command: "nope", why: "git.merge.check", timeout: 60_000 });
  });

  it("restore puts back the runner that was there before, not always the real one", async () => {
    setShellRunner({ ...refusingShellRunner, exec: async () => ({ stdout: "before", stderr: "" }) });
    const shell = fakeShell([{ command: "ls", output: "fake" }]);
    expect((await execShell({ ...exec, command: "ls" })).stdout).toBe("fake");
    shell.restore();
    expect((await execShell({ ...exec, command: "ls" })).stdout).toBe("before");
    expect(execFile).not.toHaveBeenCalled();
  });
});
