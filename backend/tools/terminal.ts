// run_command: runs a shell command the model suggests, once the user has
// approved that exact command and folder. It runs as the user, with their
// login PATH, network and credentials, which is the point: the model can't reach
// GitHub, but `git push` run here can.

import { stat } from "node:fs/promises";
import { resolveAllowed } from "./disk.ts";
import { folderProblemMessage, folderProblems } from "../sessions/folderProblems.ts";
import { readShellLoginEnv, runShell } from "../io/shell.ts";
import { log } from "../platform/log.ts";
import { type ToolContext, ToolError, type ToolSpec, fn, note, reasonOf, requireApproval, textFact } from "./toolkit.ts";

// How long run_command lets a command run before killing it. start_job's
// description names TIMEOUT_MS as the length past which to use a job. A call
// from a plan step (ToolContext.inStep) gets STEP_TIMEOUT_MS instead: a step
// gets no next message, so it waits for a result in the call itself.
export const TIMEOUT_MS = 2 * 60 * 1000;
export const STEP_TIMEOUT_MS = 5 * 60 * 1000;

// The limit that applies to a run_command call: only a call the tool route
// marked as a plan step's (inStep true) gets the longer one.
export const commandTimeoutMs = (ctx: Pick<ToolContext, "inStep">): number => (ctx.inStep === true ? STEP_TIMEOUT_MS : TIMEOUT_MS);
const MAX_OUTPUT_CHARS = 50_000;

// The folder to run in: the one the model named, or else the chat's working
// directory. An attached folder is never the default. Shared with start_job
// (jobTools.ts), so a job runs only where a command may.
export async function workingDir(ctx: ToolContext, raw: unknown): Promise<string> {
  // A folder of the chat that is gone or unreadable stops every command, before
  // any approval is asked: nothing runs in another folder in its place.
  const problems = await folderProblems(ctx);
  if (problems.length) throw new ToolError(folderProblemMessage(problems));
  if (raw) {
    const dir = await resolveAllowed(ctx, raw);
    if (!(await stat(dir)).isDirectory()) throw new ToolError(`${dir} is a file; cwd must be a folder`);
    return dir;
  }
  if (!ctx.workingDir) throw new ToolError("There's no working directory; pass cwd, the folder to run in");
  return ctx.workingDir;
}

export const SHELL = process.env.SHELL || "/bin/zsh";

// How long the login profile gets to run before its environment is given up on.
const LOGIN_ENV_TIMEOUT_MS = 5000;

// Reads the environment of the user's login shell (PATH with Homebrew and the
// like). The shell runs detached, in a session of its own with no terminal, so
// nothing in the profile can stop to ask for input: a prompt that opens
// /dev/tty (ssh-add asking for a passphrase) fails at once instead of waiting
// on the terminal the server was started from, and ssh-add is told not to show
// a window instead (see readShellLoginEnv). A profile that still takes longer
// than the time limit, or fails, is killed with all it started, and the
// server's own environment is used: a command then can't find a tool at worst,
// and nothing hangs.
export async function readLoginEnv(shell: string, timeoutMs: number): Promise<{ env: NodeJS.ProcessEnv; fallback: string | null }> {
  const r = await readShellLoginEnv({ shell, why: "terminal.login-env", timeoutMs });
  if (r.ok) return { env: r.env, fallback: null };
  if ("timedOut" in r) return { env: process.env, fallback: `the login profile took longer than ${timeoutMs / 1000} seconds` };
  if ("startError" in r) return { env: process.env, fallback: `the login shell didn't start: ${r.startError}` };
  return { env: process.env, fallback: `the login shell exited with code ${r.code}` };
}

// Read once per server, starting when the server does (prepareLoginEnv), so a
// slow or broken profile shows up in the log at startup rather than in a chat.
// Commands then run with it in a plain shell, so whatever the login profile
// prints (ssh-add's "Identity added", say) doesn't land in every result.
let loginEnvPromise: Promise<NodeJS.ProcessEnv> | null = null;
function loginEnv(): Promise<NodeJS.ProcessEnv> {
  if (!loginEnvPromise) {
    const started = Date.now();
    loginEnvPromise = readLoginEnv(SHELL, LOGIN_ENV_TIMEOUT_MS).then(
      ({ env, fallback }) => {
        if (fallback) log("terminal.loginEnvFallback", { reason: fallback, ms: Date.now() - started });
        else log("terminal.loginEnv", { ms: Date.now() - started });
        return env;
      },
      // The real read never fails (it falls back instead); a runner that
      // refuses it (a test with no fake) is passed on, and not kept, so the
      // next command asks again.
      (e) => {
        loginEnvPromise = null;
        throw e;
      },
    );
  }
  return loginEnvPromise;
}

// Called once the server starts (see whenServing in plugin.ts): reads the
// login environment in the background. A command that comes before it is done
// waits for it, at most the time limit.
export function prepareLoginEnv(): void {
  void loginEnv();
}

// The message when the caller gave up on a command (Stop everything).
const STOPPED = "Stopped by the user before it finished";

// The environment a command runs with: the login environment, with git told
// not to prompt. Shared with background jobs (backend/work/jobs.ts), so a job
// finds the same tools a command does. An aborted signal gives up waiting for
// the login environment at once.
export async function commandEnv(signal?: AbortSignal): Promise<NodeJS.ProcessEnv> {
  if (signal?.aborted) throw new ToolError(STOPPED);
  const baseEnv = await new Promise<NodeJS.ProcessEnv>((resolve, reject) => {
    const onAbort = () => reject(new ToolError(STOPPED));
    signal?.addEventListener("abort", onAbort, { once: true });
    loginEnv().then(
      (env) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(env);
      },
      (e) => {
        signal?.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
  if (signal?.aborted) throw new ToolError(STOPPED);
  return { ...baseEnv, GIT_TERMINAL_PROMPT: "0" };
}

// stdin is closed and git is told not to prompt, so a command waiting for
// input fails instead of hanging until the timeout. An aborted signal stops
// it, and everything it started, at once, including while the login
// environment is still being read. timeoutMs is the limit after which it is
// killed, named in the result when it applies.
export async function exec(
  command: string,
  cwd: string,
  signal?: AbortSignal,
  why = "terminal.run",
  timeoutMs = TIMEOUT_MS,
): Promise<string> {
  const env = await commandEnv(signal);
  const { output, cut, code, killedBy, timedOut, aborted } = await runShell({
    shell: SHELL,
    command,
    cwd,
    env,
    why,
    timeoutMs,
    maxOutputChars: MAX_OUTPUT_CHARS,
    signal,
  });
  if (aborted) throw new ToolError(STOPPED);
  const body = output.length > MAX_OUTPUT_CHARS || cut ? `${output.slice(0, MAX_OUTPUT_CHARS)}\n… (output cut)` : output;
  const status = timedOut ? `killed after ${timeoutMs / 1000} seconds` : killedBy ? `killed by ${killedBy}` : `exit code ${code}`;
  return `$ ${command}\n${body.trimEnd() || "(no output)"}\n[${status}]`;
}

const runCommandParameters = {
  type: "object",
  properties: {
    command: { type: "string", description: "The command, as you'd type it in a terminal." },
    cwd: {
      type: "string",
      description: "Folder to run in, absolute or relative to the working directory. Defaults to the working directory.",
    },
    reason: {
      type: "string",
      description:
        "One plain sentence on why this is needed, in terms of what the user asked for. Don't repeat the command.",
    },
    read_only: {
      type: "boolean",
      description:
        "True only if the command just looks and changes nothing (git log, git status, ls, grep, cat). " +
        "False if it changes files, branches, packages or the network.",
    },
  },
  required: ["command"],
};

// The opening both definitions share: what the tool does and how it runs.
const RUN_COMMAND_OPENING =
  "Run a shell command on the user's computer, for example git, gh, npm or ls. The user sees the command and " +
  "approves it before it runs. It runs non-interactively (no input, no password prompts) and is stopped ";

const runCommand: ToolSpec = {
  name: "run_command",
  group: "terminal",
  // The read_only argument is only the model's claim: every command counts.
  effect: "change",
  label: "Run commands",
  summary: `Run a shell command after you approve it, for up to ${TIMEOUT_MS / 60000} minutes.`,
  definition: fn(
    "run_command",
    RUN_COMMAND_OPENING +
      `after ${TIMEOUT_MS / 60000} minutes. Returns the combined output and exit code. For anything that may ` +
      "take longer (a test suite, a batch run), use start_job instead of repeated sleep-and-check commands.",
    runCommandParameters,
  ),
  // A plan step's calls get STEP_TIMEOUT_MS (commandTimeoutMs), and a step
  // gets no next message, so a command whose result it needs runs here, not
  // as a background job it then waits on.
  stepDefinition: fn(
    "run_command",
    RUN_COMMAND_OPENING +
      `after ${STEP_TIMEOUT_MS / 60000} minutes. Returns the combined output and exit code. If you need a ` +
      "command's result, a test suite included, use this, not start_job: background jobs are for something " +
      "that must keep running while you go on working.",
    runCommandParameters,
  ),
  async run(ctx, args) {
    const command = String(args.command ?? "").trim();
    if (!command) throw new ToolError("command is required");
    const cwd = await workingDir(ctx, args.cwd);
    const reason = reasonOf(args);
    // Only a real boolean counts; anything else leaves the key out, so the same
    // arguments always give the same Approval.
    const readOnly = typeof args.read_only === "boolean" ? args.read_only : undefined;
    requireApproval(ctx, {
      type: "command",
      command,
      cwd,
      ...(reason ? { reason } : {}),
      ...(readOnly === undefined ? {} : { readOnly }),
    });
    const out = await exec(command, cwd, ctx.signal, "terminal.run", commandTimeoutMs(ctx));
    // exec ends its text with "[exit code N]", "[killed after N seconds]" or "[killed by SIGNAL]".
    const status = /\[([^\]\n]*)\]$/.exec(out)?.[1] ?? "";
    const exit = /^exit code (\d+)$/.exec(status);
    note(ctx, exit ? { exit: Number(exit[1]) } : { exit: null, ended: status.startsWith("killed after") ? "timeout" : status });
    return out;
  },
  audit: (args) => ({
    command: textFact(args.command, 1000),
    cwd: textFact(args.cwd),
    ...(typeof args.read_only === "boolean" ? { readOnlyClaim: args.read_only } : {}),
  }),
};

export const TERMINAL_TOOLS = [runCommand];
