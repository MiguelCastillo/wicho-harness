// A fake shell for unit tests. fakeShell(handlers) swaps the runner in
// io/shell.ts for one that answers each call from a list of handlers, so no
// test starts a real shell.
//
// A command (a streamed run or one run to the end) is matched against the
// command handlers in order; the first whose command (and shell and cwd, when
// given) match answers it. Reading the login environment is answered by the
// first loginEnv handler (for that shell, when given). A handler answers with
// output, fails (exit code, output, a timeout or a signal), or, for a streamed
// run, runs until its signal aborts. A command started in the background is
// matched the same way: its output is appended to the call's output file at
// once, and it ends on the next tick (exit code 0, or as `fail` says), or,
// with untilKilled, only when it is sent a signal it doesn't ignore; the test
// can also write more output and end it by hand (FakeShell.started). Taking
// over a command another server started needs no handler (FakeShell.adopted).
// A call no
// handler matches is refused with a message naming the command, the folder,
// the test and the fix.
//
// Every call is recorded in order, matched or not, for assertions.

import { appendFileSync } from "node:fs";
import { expect } from "vitest";

import {
  setShellRunner,
  type AdoptedShell,
  type LoginEnvCall,
  type ShellAdopt,
  type LoginEnvResult,
  type ShellEnd,
  type ShellExec,
  type ShellRun,
  type ShellRunner,
  type ShellRunResult,
  type ShellStart,
  type StartedShell,
} from "../../io/shell.ts";

// A command matches by equality (a string), a pattern (a RegExp) or a test.
export type ShellCommandMatch = string | RegExp | ((command: string) => boolean);

// How a command fails. timedOut means the time limit killed it; killedBy
// means a signal ended it; otherwise it exits with code (default 1).
export interface ShellFailure {
  code?: number;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
  killedBy?: NodeJS.Signals;
}

export interface ShellCommandHandler {
  command: ShellCommandMatch;
  // Only calls through this shell, when given.
  shell?: string;
  // Only calls in this folder, when given.
  cwd?: string;
  // What the command prints (stdout and stderr together for a streamed run);
  // a function sees the call, e.g. to answer in turn.
  output?: string | ((call: ShellCommandCall) => string);
  // What it prints on stderr when run to the end.
  stderr?: string;
  // Fail instead of answering.
  fail?: ShellFailure;
  // A streamed run that only ends when its signal aborts (Stop everything).
  untilAborted?: boolean;
  // A started command that only ends when it is sent a signal (or the test
  // ends it).
  untilKilled?: boolean;
  // Signals a started command takes no notice of (one that ignores SIGTERM).
  ignores?: NodeJS.Signals[];
}

export interface ShellLoginEnvHandler {
  // How reading the login environment ends.
  loginEnv: LoginEnvResult;
  // Only for this shell, when given.
  shell?: string;
}

export type ShellHandler = ShellCommandHandler | ShellLoginEnvHandler;

export type ShellCommandCall = ({ kind: "stream" } & ShellRun) | ({ kind: "start" } & ShellStart) | ({ kind: "exec" } & ShellExec);
export type ShellCall = ShellCommandCall | ({ kind: "loginEnv" } & LoginEnvCall) | ({ kind: "adopt" } & ShellAdopt);

// A command another server left running that the code under test took over.
// It never polls: it ends when it is sent a signal (with that signal) or when
// the test ends it (`null`: gone with no end file).
export interface FakeAdopted {
  call: ShellAdopt;
  signals: NodeJS.Signals[];
  released: boolean;
  end(how: ShellEnd | null): void;
  ended: boolean;
}

// A command the fake started in the background, for the test to drive.
export interface FakeStarted {
  call: ShellStart;
  pid: number;
  // The signals it was sent, in order.
  signals: NodeJS.Signals[];
  // Appends text to its output file, as the command printing more.
  write(text: string): void;
  // Ends it now (if it hasn't ended).
  end(how: ShellEnd): void;
  ended: boolean;
}

export interface FakeShell {
  // Every call the fake saw, in order.
  calls: ShellCall[];
  // The commands started in the background, in order.
  started: FakeStarted[];
  // The commands taken over, in order. Every take-over is answered.
  adopted: FakeAdopted[];
  // Puts back the runner that was there before fakeShell.
  restore: () => void;
}

// The message for a shell call no fake answers: what was run, where, from
// which test, and how to fix it.
export function unmockedShellMessage(call: ShellCall): string {
  const test = expect.getState().currentTestName ?? "(outside a test)";
  const what =
    call.kind === "adopt"
      ? `process ${call.pid} (taking over a job another server started)`
      : call.kind === "loginEnv"
        ? `${call.shell} -lc 'env -0' (reading the login environment)`
        : `${call.shell} -c ${call.command}`;
  const folder = call.kind === "loginEnv" || call.kind === "adopt" ? "(none)" : call.cwd;
  return (
    `Unit tests don't run a real shell. This call has no fake:\n` +
    `  ${what}\n` +
    `  in folder: ${folder}\n` +
    `  test: ${test}\n` +
    `Give this test a fake with fakeShell(...) (backend/__tests__/support/fakeShell.ts) or move it to the integration tests.`
  );
}

export class UnmockedShellError extends Error {
  constructor(call: ShellCall) {
    super(unmockedShellMessage(call));
    this.name = "UnmockedShellError";
  }
}

// A runner that refuses every call, for the test setup.
export const refusingShellRunner: ShellRunner = {
  stream: async (call) => {
    throw new UnmockedShellError({ kind: "stream", ...call });
  },
  start: async (call) => {
    throw new UnmockedShellError({ kind: "start", ...call });
  },
  adopt: (call) => {
    throw new UnmockedShellError({ kind: "adopt", ...call });
  },
  exec: async (call) => {
    throw new UnmockedShellError({ kind: "exec", ...call });
  },
  loginEnv: async (call) => {
    throw new UnmockedShellError({ kind: "loginEnv", ...call });
  },
};

// node's execFile error for a failed run to the end. A timeout is killed with
// SIGTERM, as execFile does.
export function shellFailure(call: Pick<ShellExec, "shell" | "command">, fail: ShellFailure): Error {
  const stderr = fail.stderr ?? "";
  const signal = fail.timedOut ? "SIGTERM" : (fail.killedBy ?? null);
  const cmd = `${call.shell} -c ${call.command}`;
  return Object.assign(new Error(`Command failed: ${cmd}\n${stderr}`), {
    code: signal ? null : (fail.code ?? 1),
    killed: Boolean(signal),
    signal,
    cmd,
    stdout: fail.stdout ?? "",
    stderr,
  });
}

function matchesCommand(handler: ShellHandler, call: ShellCommandCall): handler is ShellCommandHandler {
  if (!("command" in handler)) return false;
  if (handler.shell !== undefined && handler.shell !== call.shell) return false;
  if (handler.cwd !== undefined && handler.cwd !== call.cwd) return false;
  const want = handler.command;
  if (typeof want === "string") return want === call.command;
  if (want instanceof RegExp) return want.test(call.command);
  return want(call.command);
}

function matchesLoginEnv(handler: ShellHandler, call: LoginEnvCall): handler is ShellLoginEnvHandler {
  return "loginEnv" in handler && (handler.shell === undefined || handler.shell === call.shell);
}

function outputOf(handler: ShellCommandHandler, call: ShellCommandCall): string {
  return typeof handler.output === "function" ? handler.output(call) : (handler.output ?? "");
}

// The streamed result, with output past the call's limit cut as the real
// runner does. A timeout is killed with SIGKILL, as spawn's time limit does.
function streamResult(call: ShellRun, output: string, end: Pick<ShellRunResult, "code" | "killedBy" | "timedOut" | "aborted">): ShellRunResult {
  const cut = output.length > call.maxOutputChars;
  return { output: cut ? output.slice(0, call.maxOutputChars) : output, cut, ...end };
}

function stream(handler: ShellCommandHandler, call: ShellRun & { kind: "stream" }): Promise<ShellRunResult> {
  const aborted = () => streamResult(call, outputOf(handler, call), { code: null, killedBy: "SIGKILL", timedOut: false, aborted: true });
  if (call.signal?.aborted) return Promise.resolve(aborted());
  if (handler.untilAborted) {
    const signal = call.signal;
    if (!signal) return Promise.reject(new Error(`fakeShell: '${call.command}' runs until aborted, but the run has no signal to abort it.`));
    return new Promise((resolve) => signal.addEventListener("abort", () => resolve(aborted()), { once: true }));
  }
  const fail = handler.fail;
  if (!fail) return Promise.resolve(streamResult(call, outputOf(handler, call), { code: 0, killedBy: null, timedOut: false, aborted: false }));
  const output = (fail.stdout ?? "") + (fail.stderr ?? "");
  if (fail.timedOut) return Promise.resolve(streamResult(call, output, { code: null, killedBy: "SIGKILL", timedOut: true, aborted: false }));
  if (fail.killedBy) return Promise.resolve(streamResult(call, output, { code: null, killedBy: fail.killedBy, timedOut: false, aborted: false }));
  return Promise.resolve(streamResult(call, output, { code: fail.code ?? 1, killedBy: null, timedOut: false, aborted: false }));
}

let nextPid = 90_000;

// Starts a fake background command: its output written at once, then ended on
// the next tick unless the handler says to wait for a signal.
function start(handler: ShellCommandHandler, call: ShellStart): { fake: FakeStarted; shell: StartedShell } {
  let finish!: (end: ShellEnd) => void;
  const ended = new Promise<ShellEnd>((resolve) => (finish = resolve));
  const fake: FakeStarted = {
    call,
    pid: nextPid++,
    signals: [],
    ended: false,
    write: (text) => appendFileSync(call.outputFile, text),
    end: (how) => {
      if (fake.ended) return;
      fake.ended = true;
      finish(how);
    },
  };
  const fail = handler.fail;
  fake.write(fail ? (fail.stdout ?? "") + (fail.stderr ?? "") : outputOf(handler, { kind: "start", ...call }));
  if (!handler.untilKilled) {
    const end: ShellEnd = fail?.killedBy ? { code: null, killedBy: fail.killedBy } : { code: fail ? (fail.code ?? 1) : 0, killedBy: null };
    setImmediate(() => fake.end(end));
  }
  const shell: StartedShell = {
    pid: fake.pid,
    ended,
    kill: (signal) => {
      if (fake.ended) return;
      fake.signals.push(signal);
      if (!handler.ignores?.includes(signal)) fake.end({ code: null, killedBy: signal });
    },
  };
  return { fake, shell };
}

function adopt(call: ShellAdopt): { fake: FakeAdopted; shell: AdoptedShell } {
  let finish!: (end: ShellEnd | null) => void;
  const ended = new Promise<ShellEnd | null>((resolve) => (finish = resolve));
  const fake: FakeAdopted = {
    call,
    signals: [],
    released: false,
    ended: false,
    end: (how) => {
      if (fake.ended || fake.released) return;
      fake.ended = true;
      finish(how);
    },
  };
  const shell: AdoptedShell = {
    pid: call.pid,
    ended,
    kill: (signal) => {
      if (fake.ended) return;
      fake.signals.push(signal);
      fake.end({ code: null, killedBy: signal });
    },
    release: () => void (fake.released = true),
  };
  return { fake, shell };
}

export function fakeShell(handlers: readonly ShellHandler[]): FakeShell {
  const calls: ShellCall[] = [];
  const started: FakeStarted[] = [];
  const adopted: FakeAdopted[] = [];
  const previous = setShellRunner({
    stream: async (run) => {
      const call = { kind: "stream" as const, ...run };
      calls.push(call);
      const handler = handlers.find((h) => matchesCommand(h, call));
      if (!handler) throw new UnmockedShellError(call);
      return stream(handler as ShellCommandHandler, call);
    },
    start: async (run) => {
      const call = { kind: "start" as const, ...run };
      calls.push(call);
      const handler = handlers.find((h) => matchesCommand(h, call)) as ShellCommandHandler | undefined;
      if (!handler) throw new UnmockedShellError(call);
      const { fake, shell } = start(handler, run);
      started.push(fake);
      return shell;
    },
    adopt: (run) => {
      calls.push({ kind: "adopt", ...run });
      const { fake, shell } = adopt(run);
      adopted.push(fake);
      return shell;
    },
    exec: async (run) => {
      const call = { kind: "exec" as const, ...run };
      calls.push(call);
      const handler = handlers.find((h) => matchesCommand(h, call)) as ShellCommandHandler | undefined;
      if (!handler) throw new UnmockedShellError(call);
      if (handler.fail) throw shellFailure(call, handler.fail);
      return { stdout: outputOf(handler, call), stderr: handler.stderr ?? "" };
    },
    loginEnv: async (run) => {
      const call = { kind: "loginEnv" as const, ...run };
      calls.push(call);
      const handler = handlers.find((h) => matchesLoginEnv(h, call)) as ShellLoginEnvHandler | undefined;
      if (!handler) throw new UnmockedShellError(call);
      return handler.loginEnv;
    },
  });
  return { calls, started, adopted, restore: () => void setShellRunner(previous) };
}
