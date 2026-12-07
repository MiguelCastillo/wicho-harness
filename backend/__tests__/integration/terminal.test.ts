import { describe, expect, it } from "vitest";
import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { useRealPrograms } from "../support/noRealPrograms.ts";

// What real shells do: a profile that prompts or hangs, and a command stopped
// part way. The unit tests (../terminal.test.ts) check the rest with a fake.
// The stand-in shells below are scripts with their own names, so every
// program is let through, not only the usual shells.
useRealPrograms();

// exec reads the login shell's environment once. A plain sh with a temp home
// is used here, so no profile of the real user's runs (one that waits for a
// passphrase would hang the test).
const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "wicho-terminal-")));
process.env.SHELL = "/bin/sh";
process.env.HOME = dir;
const { exec, readLoginEnv } = await import("../../tools/terminal.ts");

// A stand-in for the user's shell: a script that ignores its arguments and runs
// `body` as its "profile".
function standInShell(name: string, body: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

describe("readLoginEnv with a real shell", () => {
  it("reads the environment the profile sets", async () => {
    const shell = standInShell("plain.sh", "FROM_PROFILE=yes exec /usr/bin/env -0");
    const { env, fallback } = await readLoginEnv(shell, 5000);
    expect(fallback).toBeNull();
    expect(env.FROM_PROFILE).toBe("yes");
  });

  it("gives a profile no terminal to prompt on, so a prompt fails instead of waiting", async () => {
    // What ssh-add does when it wants a passphrase: read it from /dev/tty.
    const shell = standInShell(
      "prompt.sh",
      "if read answer < /dev/tty; then PROMPTED=yes; else PROMPTED=no; fi\nPROMPTED=$PROMPTED exec /usr/bin/env -0",
    );
    const { env, fallback } = await readLoginEnv(shell, 5000);
    expect(fallback).toBeNull();
    expect(env.PROMPTED).toBe("no");
  });

  it("gives up on a profile that hangs, kills it, and falls back to the server's environment", async () => {
    const shell = standInShell("hang.sh", "exec /bin/sleep 30");
    const started = Date.now();
    const { env, fallback } = await readLoginEnv(shell, 300);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(fallback).toMatch(/took longer/);
    expect(env).toBe(process.env);
  });

  it("falls back when the login shell fails", async () => {
    const shell = standInShell("fail.sh", "exit 3");
    const { env, fallback } = await readLoginEnv(shell, 5000);
    expect(fallback).toMatch(/code 3/);
    expect(env).toBe(process.env);
  });
});

describe("exec with a real shell", () => {
  it("runs a command and says how it ended", async () => {
    expect(await exec("echo hi", dir)).toBe("$ echo hi\nhi\n[exit code 0]");
  });

  it("stops a command and all it started at once when the caller gives up", async () => {
    const c = new AbortController();
    const started = Date.now();
    const running = exec("sleep 30", dir, c.signal);
    setTimeout(() => c.abort(), 200);
    await expect(running).rejects.toThrow("Stopped by the user");
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
