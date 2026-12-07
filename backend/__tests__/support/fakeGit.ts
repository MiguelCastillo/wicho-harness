// A fake git for unit tests. fakeGit(handlers) swaps the runner in io/git.ts
// for one that answers each call from a list of handlers, so no test starts
// the real git or builds a repository.
//
// Each call is matched against the handlers in order; the first whose args
// (and cwd, when given) match answers it. A handler answers with stdout, or
// fails with an error shaped like node's execFile error (message, code,
// stdout, stderr, killed, signal), which is what app code reads today. A call
// no handler matches is refused with the same message the test setup gives an
// unmocked call, so a missing handler says what to add.
//
// Every call is recorded in order, matched or not, for assertions.

import { expect } from "vitest";

import { setGitRunner, type GitCall } from "../../io/git.ts";

// One argument matches by equality (a string) or by a pattern (a RegExp).
export type GitArgMatch = string | RegExp;

// How git fails: exit code and output, as node reports them. signal set
// means the run was stopped (a timeout gives signal "SIGTERM", code null).
export interface GitFailure {
  code?: number | string | null;
  stderr?: string;
  stdout?: string;
  signal?: NodeJS.Signals;
}

export interface GitHandler {
  // The whole argument list, one matcher per argument; or a test of the list.
  args: readonly GitArgMatch[] | ((args: readonly string[]) => boolean);
  // Only calls in this folder, when given.
  cwd?: string;
  // What git prints; a function sees the call, e.g. to answer in turn.
  stdout?: string | ((call: GitCall) => string);
  // Fail instead of answering.
  fail?: GitFailure;
}

export interface FakeGit {
  // Every call the fake saw, in order.
  calls: GitCall[];
  // Puts back the runner that was there before fakeGit.
  restore: () => void;
}

// The message for a git call no fake answers: what was called, where, from
// which test, and how to fix it.
export function unmockedGitMessage(call: Pick<GitCall, "cwd" | "args">): string {
  const test = expect.getState().currentTestName ?? "(outside a test)";
  return (
    `Unit tests don't run the real git. This call has no fake:\n` +
    `  git ${call.args.join(" ")}\n` +
    `  in folder: ${call.cwd}\n` +
    `  test: ${test}\n` +
    `Give this test a fake with fakeGit(...) (backend/__tests__/support/fakeGit.ts) or move it to the integration tests.`
  );
}

export class UnmockedGitError extends Error {
  constructor(call: Pick<GitCall, "cwd" | "args">) {
    super(unmockedGitMessage(call));
    this.name = "UnmockedGitError";
  }
}

// node's execFile error for a failed git run.
export function gitFailure(args: readonly string[], fail: GitFailure): Error {
  const stderr = fail.stderr ?? "";
  const cmd = ["git", ...args].join(" ");
  return Object.assign(new Error(`Command failed: ${cmd}\n${stderr}`), {
    code: fail.signal ? null : (fail.code ?? 1),
    killed: Boolean(fail.signal),
    signal: fail.signal ?? null,
    cmd,
    stdout: fail.stdout ?? "",
    stderr,
  });
}

function matches(handler: GitHandler, call: GitCall): boolean {
  if (handler.cwd !== undefined && handler.cwd !== call.cwd) return false;
  if (typeof handler.args === "function") return handler.args(call.args);
  const want = handler.args;
  return want.length === call.args.length && want.every((m, i) => (typeof m === "string" ? m === call.args[i] : m.test(call.args[i])));
}

export function fakeGit(handlers: readonly GitHandler[]): FakeGit {
  const calls: GitCall[] = [];
  const previous = setGitRunner(async (call) => {
    calls.push(call);
    const handler = handlers.find((h) => matches(h, call));
    if (!handler) throw new UnmockedGitError(call);
    if (handler.fail) throw gitFailure(call.args, handler.fail);
    return typeof handler.stdout === "function" ? handler.stdout(call) : (handler.stdout ?? "");
  });
  return { calls, restore: () => void setGitRunner(previous) };
}
