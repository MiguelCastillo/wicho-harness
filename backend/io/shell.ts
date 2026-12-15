// The one way app code starts a shell. There are four kinds of call: run a
// command and stream its output until it ends (run_command), start a command
// and leave it running in the background with its output going to a file (a
// background job), run a command to the end like execFile (a merge check), and
// read the login shell's environment. The real runner starts the shell through
// spawn and execFile (exec.ts), so every run is audited as before.
//
// The runner is a named, replaceable setting so tests can swap in a fake
// (setShellRunner) and put the real one back (resetShellRunner) without
// starting a shell at all.

import { closeSync, openSync } from "node:fs";
import { execFile, spawn } from "./exec.ts";

// A command run in its own process group with stdin closed, stdout and stderr
// taken together as they arrive.
export interface ShellRun {
  shell: string;
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  // A short constant naming the reason, as in exec.ts, e.g. 'terminal.run'.
  why: string;
  // Time limit in ms; the shell and all it started are killed then.
  timeoutMs: number;
  // Output beyond this many chars is dropped and `cut` is set.
  maxOutputChars: number;
  // Aborting kills the shell and all it started at once.
  signal?: AbortSignal;
}

export interface ShellRunResult {
  output: string;
  cut: boolean;
  code: number | null;
  // The signal that ended the shell, if one did.
  killedBy: string | null;
  timedOut: boolean;
  aborted: boolean;
}

// A command started and left running, in its own process group with stdin
// closed; stdout and stderr both go to the end of `outputFile` (made if
// missing, readable only by the user), so its output is kept whoever reads it.
// There is no time limit: it runs until it ends or is killed.
export interface ShellStart {
  shell: string;
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  // A short constant naming the reason, as in exec.ts, e.g. 'jobs.start'.
  why: string;
  outputFile: string;
}

// How a started command ended.
export interface ShellEnd {
  code: number | null;
  // The signal that ended the shell, if one did.
  killedBy: string | null;
}

export interface StartedShell {
  pid: number;
  // Resolves when the shell ends, however it ended; never rejects.
  ended: Promise<ShellEnd>;
  // Sends `signal` to the shell and everything it started (its process
  // group). Does nothing once it has ended.
  kill(signal: NodeJS.Signals): void;
}

// A command run to the end, like promisify(execFile)(shell, ["-c", command]).
export interface ShellExec {
  shell: string;
  command: string;
  cwd: string;
  why: string;
  timeout: number;
  maxBuffer?: number;
}

export interface LoginEnvCall {
  shell: string;
  why: string;
  timeoutMs: number;
}

// How reading the login environment ended.
export type LoginEnvResult =
  | { ok: true; env: NodeJS.ProcessEnv }
  | { ok: false; timedOut: true }
  | { ok: false; startError: string }
  | { ok: false; code: number | null };

export interface ShellRunner {
  // Resolves when the shell ends, however it ended; rejects only when it
  // couldn't start.
  stream(call: ShellRun): Promise<ShellRunResult>;
  // Resolves once the shell has started, without waiting for it to end;
  // rejects only when it couldn't start.
  start(call: ShellStart): Promise<StartedShell>;
  // Resolves with what it printed; rejects with node's own error (code,
  // stdout, stderr) when it fails.
  exec(call: ShellExec): Promise<{ stdout: string; stderr: string }>;
  loginEnv(call: LoginEnvCall): Promise<LoginEnvResult>;
}

export const realShellRunner: ShellRunner = {
  stream: ({ shell, command, cwd, env, why, timeoutMs, maxOutputChars, signal }) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        shell,
        ["-c", command],
        {
          cwd,
          stdio: ["ignore", "pipe", "pipe"],
          env,
          // Own process group, so the timeout kills what the command started too.
          detached: true,
        },
        { why, timeoutMs },
      );
      let output = "";
      let cut = false;
      const take = (chunk: Buffer) => {
        if (output.length < maxOutputChars) output += chunk.toString("utf8");
        else cut = true;
      };
      child.stdout.on("data", take);
      child.stderr.on("data", take);
      const killGroup = () => {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {
          // Already gone.
        }
      };
      signal?.addEventListener("abort", killGroup, { once: true });
      child.on("error", (e) => {
        signal?.removeEventListener("abort", killGroup);
        reject(e);
      });
      child.on("close", (code, killedBy) => {
        signal?.removeEventListener("abort", killGroup);
        resolve({ output, cut, code, killedBy, timedOut: child.timedOut, aborted: Boolean(signal?.aborted) });
      });
    }),

  // The output file is opened here and handed to the shell as its stdout and
  // stderr, then closed on this side: the shell writes it directly, so nothing
  // in the server has to stay alive to keep the output. The child is unref'd,
  // so a job left running never holds the server open.
  start: ({ shell, command, cwd, env, why, outputFile }) =>
    new Promise((resolve, reject) => {
      const fd = openSync(outputFile, "a", 0o600);
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(shell, ["-c", command], { cwd, stdio: ["ignore", fd, fd], env, detached: true }, { why });
      } finally {
        closeSync(fd);
      }
      let over = false;
      const ended = new Promise<ShellEnd>((done) =>
        child.once("exit", (code, killedBy) => {
          over = true;
          done({ code, killedBy });
        }),
      );
      child.once("error", (e) => {
        over = true;
        reject(e);
      });
      child.once("spawn", () => {
        child.unref();
        resolve({
          pid: child.pid!,
          ended,
          kill: (signal) => {
            if (over) return;
            try {
              process.kill(-child.pid!, signal);
            } catch {
              // Already gone.
            }
          },
        });
      });
    }),

  exec: ({ shell, command, cwd, why, timeout, maxBuffer }) =>
    execFile(shell, ["-c", command], { cwd, timeout, ...(maxBuffer !== undefined ? { maxBuffer } : {}) }, { why }),

  // The shell runs detached, in a session of its own with no terminal, so
  // nothing in the profile can stop to ask for input, and ssh-add is told not
  // to show a window. At the time limit the wrapper kills the shell and all it
  // started and says so with a 'timeout' event; we don't wait for its output
  // to close.
  loginEnv: ({ shell, why, timeoutMs }) =>
    new Promise((resolve) => {
      let settled = false;
      const done = (result: LoginEnvResult) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const child = spawn(
        shell,
        ["-lc", "env -0"],
        {
          stdio: ["ignore", "pipe", "ignore"],
          detached: true,
          env: { ...process.env, SSH_ASKPASS_REQUIRE: "never" },
        },
        { why, timeoutMs },
      );
      child.once("timeout", () => done({ ok: false, timedOut: true }));
      let out = "";
      child.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
      child.on("error", (e) => done({ ok: false, startError: e.message }));
      child.on("close", (code) => {
        if (code !== 0) return done({ ok: false, code });
        const env: NodeJS.ProcessEnv = {};
        for (const entry of out.split("\0")) {
          const eq = entry.indexOf("=");
          if (eq > 0) env[entry.slice(0, eq)] = entry.slice(eq + 1);
        }
        done({ ok: true, env });
      });
    }),
};

let runner: ShellRunner = realShellRunner;

// Returns the runner it replaced, so a fake can put back whatever was there
// before it (the test setup's own runner, not always the real one).
export function setShellRunner(next: ShellRunner): ShellRunner {
  const previous = runner;
  runner = next;
  return previous;
}

export function resetShellRunner(): void {
  runner = realShellRunner;
}

export function runShell(call: ShellRun): Promise<ShellRunResult> {
  return runner.stream(call);
}

export function startShell(call: ShellStart): Promise<StartedShell> {
  return runner.start(call);
}

export function execShell(call: ShellExec): Promise<{ stdout: string; stderr: string }> {
  return runner.exec(call);
}

export function readShellLoginEnv(call: LoginEnvCall): Promise<LoginEnvResult> {
  return runner.loginEnv(call);
}
