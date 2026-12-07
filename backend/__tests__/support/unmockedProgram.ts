// The refusal the test setup gives any program a unit test tries to start
// through io/exec.ts (spawn or execFile) with no fake in front of it: the
// program and its arguments, the folder, the test's name and the fix, the
// same shape as fakeGit's, fakeShell's and fakeBrowser's refusals.

import { expect } from "vitest";

import type { ProgramStart } from "../../io/exec.ts";

export function unmockedProgramMessage(start: Pick<ProgramStart, "program" | "args" | "cwd" | "why">): string {
  const test = expect.getState().currentTestName ?? "(outside a test)";
  return (
    `Unit tests don't start real programs. This call has no fake:\n` +
    `  ${[start.program, ...start.args].join(" ")}\n` +
    `  in folder: ${start.cwd ?? "(the server's own)"}\n` +
    `  why: ${start.why}\n` +
    `  test: ${test}\n` +
    `Fake what starts it (fakeGit, fakeShell, fakeBrowser in backend/__tests__/support/, or vi.mock of the module that calls io/exec.ts) or move it to the integration tests.`
  );
}

export class UnmockedProgramError extends Error {
  constructor(start: Pick<ProgramStart, "program" | "args" | "cwd" | "why">) {
    super(unmockedProgramMessage(start));
    this.name = "UnmockedProgramError";
  }
}
