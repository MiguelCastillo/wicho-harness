import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { fakeShell, type FakeShell, type ShellCommandHandler, UnmockedShellError } from "./support/fakeShell.ts";
import type { ToolContext } from "../tools/toolkit.ts";

// The shell is faked (fakeShell), so these check what terminal.ts makes of
// each answer. What a real shell does with a profile that prompts or hangs is
// in integration/terminal.test.ts.
process.env.SHELL = "/bin/test-shell";
const { exec, readLoginEnv, TERMINAL_TOOLS, TIMEOUT_MS, STEP_TIMEOUT_MS } = await import("../tools/terminal.ts");

// exec reads the login environment once per module; every fake gives the same.
const LOGIN = { PATH: "/from/profile", FROM_PROFILE: "yes" };
let shell: FakeShell | null = null;
const withShell = (...commands: ShellCommandHandler[]) => {
  shell = fakeShell([{ loginEnv: { ok: true, env: LOGIN } }, ...commands]);
  return shell;
};
afterEach(() => {
  shell?.restore();
  shell = null;
});

describe("readLoginEnv", () => {
  it("returns the environment the profile sets, with no fallback", async () => {
    const fake = withShell();
    const { env, fallback } = await readLoginEnv("/bin/zsh", 5000);
    expect(fallback).toBeNull();
    expect(env).toEqual(LOGIN);
    expect(fake.calls).toEqual([{ kind: "loginEnv", shell: "/bin/zsh", why: "terminal.login-env", timeoutMs: 5000 }]);
  });

  it("falls back to the server's environment when the profile takes too long", async () => {
    shell = fakeShell([{ loginEnv: { ok: false, timedOut: true } }]);
    const { env, fallback } = await readLoginEnv("/bin/zsh", 300);
    expect(fallback).toBe("the login profile took longer than 0.3 seconds");
    expect(env).toBe(process.env);
  });

  it("falls back when the login shell doesn't start", async () => {
    shell = fakeShell([{ loginEnv: { ok: false, startError: "spawn /nope ENOENT" } }]);
    const { env, fallback } = await readLoginEnv("/nope", 5000);
    expect(fallback).toBe("the login shell didn't start: spawn /nope ENOENT");
    expect(env).toBe(process.env);
  });

  it("falls back when the login shell fails", async () => {
    shell = fakeShell([{ loginEnv: { ok: false, code: 3 } }]);
    const { env, fallback } = await readLoginEnv("/bin/zsh", 5000);
    expect(fallback).toBe("the login shell exited with code 3");
    expect(env).toBe(process.env);
  });
});

describe("exec", () => {
  // First in the file on purpose: exec keeps the login environment once read,
  // so only the first command reads it.
  it("passes a refused login environment read on, and reads it again next time", async () => {
    shell = fakeShell([{ command: "echo hi", output: "hi\n" }]);
    await expect(exec("echo hi", "/repo")).rejects.toBeInstanceOf(UnmockedShellError);
    shell.restore();
    const fake = withShell({ command: "echo hi", output: "hi\n" });
    expect(await exec("echo hi", "/repo")).toBe("$ echo hi\nhi\n[exit code 0]");
    expect(fake.calls.map((c) => c.kind)).toEqual(["loginEnv", "stream"]);
  });

  it("runs the command in the user's shell with the login environment and git told not to prompt", async () => {
    const fake = withShell({ command: "echo hi", output: "hi\n" });
    await exec("echo hi", "/repo");
    expect(fake.calls).toEqual([
      expect.objectContaining({
        kind: "stream",
        shell: "/bin/test-shell",
        command: "echo hi",
        cwd: "/repo",
        env: { ...LOGIN, GIT_TERMINAL_PROMPT: "0" },
        why: "terminal.run",
        timeoutMs: 120_000,
        maxOutputChars: 50_000,
      }),
    ]);
  });

  it("names the reason it was given", async () => {
    const fake = withShell({ command: "npm test", output: "" });
    await exec("npm test", "/repo", undefined, "check.run");
    expect(fake.calls[0]).toMatchObject({ why: "check.run" });
  });

  it("says how a command ended: exit code, time limit or signal", async () => {
    withShell(
      { command: "exit 3", fail: { code: 3, stderr: "bad\n" } },
      { command: "sleep 999", fail: { timedOut: true } },
      { command: "kill -TERM $$", fail: { killedBy: "SIGTERM" } },
    );
    expect(await exec("exit 3", "/repo")).toBe("$ exit 3\nbad\n[exit code 3]");
    expect(await exec("sleep 999", "/repo")).toBe("$ sleep 999\n(no output)\n[killed after 120 seconds]");
    expect(await exec("kill -TERM $$", "/repo")).toBe("$ kill -TERM $$\n(no output)\n[killed by SIGTERM]");
  });

  it("says when the output was cut", async () => {
    withShell({ command: "yes", output: "y\n".repeat(30_000) });
    const out = await exec("yes", "/repo");
    expect(out).toContain("\n… (output cut)\n[exit code 0]");
    expect(out.length).toBeLessThan(50_100);
  });

  it("stops a command at once when the caller gives up (Stop everything)", async () => {
    withShell({ command: "sleep 30", untilAborted: true });
    const c = new AbortController();
    const running = exec("sleep 30", "/repo", c.signal);
    setTimeout(() => c.abort(), 5);
    await expect(running).rejects.toThrow("Stopped by the user");
  });

  it("kills after the limit it was given, and names that limit", async () => {
    const fake = withShell({ command: "sleep 999", fail: { timedOut: true } });
    expect(await exec("sleep 999", "/repo", undefined, "terminal.run", 300_000)).toBe(
      "$ sleep 999\n(no output)\n[killed after 300 seconds]",
    );
    expect(fake.calls[0]).toMatchObject({ kind: "stream", timeoutMs: 300_000 });
  });

  it("doesn't start a command that was given up on already", async () => {
    const fake = withShell({ command: "echo never", output: "never\n" });
    const c = new AbortController();
    c.abort();
    await expect(exec("echo never", "/repo", c.signal)).rejects.toThrow("Stopped by the user");
    expect(fake.calls).toEqual([]);
  });
});

// run_command's time limit: 5 minutes for a call a plan step made (the tool
// route sets ctx.inStep, see toolCallInStep.test.ts), 2 minutes otherwise.
describe("run_command's time limit", () => {
  const run = TERMINAL_TOOLS.find((t) => t.name === "run_command")!;
  const dir = realpathSync(tmpdir());
  const approval = JSON.stringify({ type: "command", command: "sleep 999", cwd: dir });
  const ctx = (extra: Partial<ToolContext> = {}) =>
    ({ chatId: "limit-chat", workingDir: dir, attachments: [], approved: approval, todos: [], ...extra }) as ToolContext;

  for (const [label, extra, ms] of [
    ["a chat reply's call", {}, 120_000],
    ["a call with inStep false", { inStep: false }, 120_000],
    ["a plan step's call", { inStep: true }, 300_000],
  ] as const) {
    it(`kills ${label} after ${ms / 1000} seconds and says so`, async () => {
      const fake = withShell({ command: "sleep 999", fail: { timedOut: true } });
      const noted: Record<string, unknown> = {};
      const out = await run.run(ctx({ ...extra, noted }), { command: "sleep 999" });
      expect(out).toBe(`$ sleep 999\n(no output)\n[killed after ${ms / 1000} seconds]`);
      expect(fake.calls).toEqual([expect.objectContaining({ kind: "stream", timeoutMs: ms, why: "terminal.run" })]);
      expect(noted).toEqual({ exit: null, ended: "timeout" });
    });
  }

  it("keeps the chat definition as it was: 2 minutes, whoever calls", () => {
    expect(TIMEOUT_MS).toBe(120_000);
    expect(STEP_TIMEOUT_MS).toBe(300_000);
    expect(run.summary).toBe("Run a shell command after you approve it, for up to 2 minutes.");
    expect(run.definition.function.description).toContain("is stopped after 2 minutes.");
  });
});
