// The one way app code starts a shell. There are five kinds of call: run a
// command and stream its output until it ends (run_command), start a command
// and leave it running in the background with its output going to a file (a
// background job), watch and signal such a command another server started (a
// job taken over after a restart), run a command to the end like execFile (a
// merge check), and read the login shell's environment. The real runner starts the shell through
// spawn and execFile (exec.ts), so every run is audited as before.
//
// The runner is a named, replaceable setting so tests can swap in a fake
// (setShellRunner) and put the real one back (resetShellRunner) without
// starting a shell at all.

import { closeSync, openSync } from "node:fs";
import { readFile } from "node:fs/promises";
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
// There is no time limit: it runs until it ends or is killed. When it ends,
// how it ended is written to `endFile` (see START_WRAPPER).
export interface ShellStart {
  shell: string;
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  // A short constant naming the reason, as in exec.ts, e.g. 'jobs.start'.
  why: string;
  outputFile: string;
  endFile: string;
}

// The /bin/sh script a started command runs under, as the process group's
// leader: it runs `$2 -c "$3"` and, once that ends, writes how it ended to
// "$4" as one line, `exit <code>` or `signal SIG<name>` (parseShellEnd), from
// inside the job's own processes, so the end is kept even with no server
// watching. The file is written beside it and renamed, so a reader never sees
// half a line. Signals sent to the group (HUP, INT, TERM) are caught here only
// to wait for the command, which gets them as usual; the script then ends the
// same way the command did, so whoever waits on the shell sees the same end.
// A status above 128 is read as a signal, as shells report it. Not written:
// SIGKILL to the whole group, which ends this script too.
const START_WRAPPER = `trap : HUP INT TERM
"$1" -c "$2"
code=$?
name=
if [ "$code" -gt 128 ]; then name=$(kill -l $((code - 128)) 2>/dev/null) || name=; fi
umask 077
if [ -n "$name" ]; then printf 'signal SIG%s\\n' "$name"; else printf 'exit %s\\n' "$code"; fi >"$3.tmp" && mv -f "$3.tmp" "$3"
if [ -n "$name" ]; then trap - "$name" 2>/dev/null; kill -s "$name" $$; fi
exit "$code"`;

// How a started command ended, from what START_WRAPPER wrote to its end file;
// null for anything else (an empty or partial file). Pure.
export function parseShellEnd(text: string): ShellEnd | null {
  const m = /^(?:exit (\d+)|signal (SIG[A-Z0-9]+))\n?$/.exec(text);
  if (!m) return null;
  return m[1] !== undefined ? { code: Number(m[1]), killedBy: null } : { code: null, killedBy: m[2] };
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

// A started command left running by another server (one that went down),
// taken over by this one. This server isn't its parent, so it can't wait on
// it: it asks `stillRunning` every `pollMs` and, once that says no, reads how
// it ended from `endFile`.
export interface ShellAdopt {
  // The shell's pid, which is also its process group's id.
  pid: number;
  endFile: string;
  // Whether the process is still the job's own (alive, same start time).
  stillRunning: () => Promise<boolean>;
  pollMs: number;
}

export interface AdoptedShell {
  pid: number;
  // Resolves once the process is gone, with what its end file says, or null
  // when there is none to read (SIGKILL to the whole group); never rejects.
  ended: Promise<ShellEnd | null>;
  // Sends `signal` to its process group. Does nothing once it has ended.
  kill(signal: NodeJS.Signals): void;
  // Stops watching it, leaving it running; `ended` then never resolves.
  release(): void;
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
  // Starts watching a started command another server left running.
  adopt(call: ShellAdopt): AdoptedShell;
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
  start: ({ shell, command, cwd, env, why, outputFile, endFile }) =>
    new Promise((resolve, reject) => {
      const fd = openSync(outputFile, "a", 0o600);
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(
          "/bin/sh",
          ["-c", START_WRAPPER, "wicho-job", shell, command, endFile],
          { cwd, stdio: ["ignore", fd, fd], env, detached: true },
          { why },
        );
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

  // The poll is unref'd, so a watched job never holds the server open. A poll
  // that runs while the last one is still asking is skipped.
  adopt: ({ pid, endFile, stillRunning, pollMs }) => {
    let over = false;
    let asking = false;
    let timer: ReturnType<typeof setInterval>;
    const ended = new Promise<ShellEnd | null>((done) => {
      timer = setInterval(async () => {
        if (over || asking) return;
        asking = true;
        const running = await stillRunning().catch(() => true);
        asking = false;
        if (running || over) return;
        over = true;
        clearInterval(timer);
        done(parseShellEnd(await readFile(endFile, "utf8").catch(() => "")));
      }, pollMs);
      timer.unref();
    });
    return {
      pid,
      ended,
      kill: (signal) => {
        if (over) return;
        try {
          process.kill(-pid, signal);
        } catch {
          // Already gone.
        }
      },
      release: () => {
        over = true;
        clearInterval(timer);
      },
    };
  },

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

export function adoptShell(call: ShellAdopt): AdoptedShell {
  return runner.adopt(call);
}

export function execShell(call: ShellExec): Promise<{ stdout: string; stderr: string }> {
  return runner.exec(call);
}

export function readShellLoginEnv(call: LoginEnvCall): Promise<LoginEnvResult> {
  return runner.loginEnv(call);
}
