// The one way app code runs git. A call names the folder, the arguments and
// how it is run (why, quiet, time limit, output limit, extra environment); the
// runner below starts git through execFile (exec.ts), so every run is audited
// as before. git never prompts: GIT_TERMINAL_PROMPT=0 is always set.
//
// The runner is a named, replaceable setting so tests can swap in a fake
// (setGitRunner) and put the real one back (resetGitRunner) without starting
// git at all.

import { execFile } from "./exec.ts";

export interface GitOptions {
  // A short constant naming the reason, as in exec.ts, e.g. 'git.status'.
  why: string;
  // Skips the audit line; only for polled, read-only checks (see exec.ts).
  quiet?: boolean;
  // Time limit in ms.
  timeout: number;
  // Most bytes of output before the run fails; node's default when missing.
  maxBuffer?: number;
  // Added to the environment on top of GIT_TERMINAL_PROMPT=0.
  env?: Record<string, string>;
}

// What a runner is handed: the call with its git-only environment (not the
// whole process environment, which the real runner adds itself).
export interface GitCall {
  cwd: string;
  args: readonly string[];
  why: string;
  quiet?: boolean;
  timeout: number;
  maxBuffer?: number;
  env: Record<string, string>;
}

// Resolves with what git printed on stdout; rejects with node's own error
// (code, stdout, stderr) when git fails.
export type GitRunner = (call: GitCall) => Promise<string>;

export const realGitRunner: GitRunner = async ({ cwd, args, why, quiet, timeout, maxBuffer, env }) => {
  const { stdout } = await execFile(
    "git",
    args,
    {
      cwd,
      env: { ...process.env, ...env },
      timeout,
      ...(maxBuffer !== undefined ? { maxBuffer } : {}),
    },
    { why, ...(quiet ? { quiet } : {}) },
  );
  return stdout;
};

let runner: GitRunner = realGitRunner;

// Returns the runner it replaced, so a fake can put back whatever was there
// before it (the test setup's own runner, not always the real one).
export function setGitRunner(next: GitRunner): GitRunner {
  const previous = runner;
  runner = next;
  return previous;
}

export function resetGitRunner(): void {
  runner = realGitRunner;
}

export function runGit(cwd: string, args: readonly string[], { why, quiet, timeout, maxBuffer, env }: GitOptions): Promise<string> {
  return runner({ cwd, args, why, quiet, timeout, maxBuffer, env: { ...env, GIT_TERMINAL_PROMPT: "0" } });
}
