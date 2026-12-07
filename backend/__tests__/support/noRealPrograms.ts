// Test setup (vitest setupFiles): no test starts a real program unless it asks.
// Before each test:
// - the git runner in io/git.ts refuses every call with the same message
//   fakeGit gives a call no handler matches;
// - the shell runner in io/shell.ts and the browser runner in io/browser.ts
//   refuse every call the same way (fakeShell, fakeBrowser);
// - a gate in io/exec.ts refuses any other program started through spawn or
//   execFile (UnmockedProgramError).
// Each refusal names what was started, the folder, the test's name and the
// fix. A test that needs answers installs a fake over it; the fake's restore
// puts the refusal back, and the next test starts refused again whatever the
// last one left behind.
//
// Integration tests, which check real programs on purpose, call useRealGit(),
// useRealShell(), useRealBrowser() or useRealPrograms() once at the top of the
// file. A unit test of io/exec.ts's own audit lines fakes node's starters and
// calls useFakeChildProcess() instead.
//
// The io modules and the refusals are imported inside the hooks, not at the
// top: this file runs before the test file, and loading them here would load
// exec.ts before the test file's vi.mock of it, so the test would get the real
// one. A test that mocks one of them with a factory may leave out the setter,
// so a missing one is skipped (the mock starts nothing either way).

import { beforeEach, vi } from "vitest";

import type { GitCall } from "../../io/git.ts";
import type { ProgramStart } from "../../io/exec.ts";

// The programs the gate lets through for this test: every one, or by name
// ("shell" stands for any shell).
let allowed: "all" | Set<string> = new Set();

const SHELLS = new Set(["sh", "bash", "zsh"]);

function isAllowed(program: string): boolean {
  if (allowed === "all") return true;
  if (allowed.has(program)) return true;
  // A shell is named by path ($SHELL) as often as by name.
  if (allowed.has("shell")) return program === process.env.SHELL || SHELLS.has(program.split("/").pop() ?? "");
  return false;
}

// Calls mod[name](value) when the module (maybe a test's mock) has it.
function setIfPresent(mod: object, name: string, value: unknown): void {
  if (!(name in mod)) return;
  const set = (mod as Record<string, unknown>)[name];
  if (typeof set === "function") set(value);
}

beforeEach(async () => {
  allowed = new Set();
  const [git, shell, browser, exec, { UnmockedGitError }, { refusingShellRunner }, { refusingBrowserRunner }, { UnmockedProgramError }] = await Promise.all([
    import("../../io/git.ts"),
    import("../../io/shell.ts"),
    import("../../io/browser.ts"),
    import("../../io/exec.ts"),
    import("./fakeGit.ts"),
    import("./fakeShell.ts"),
    import("./fakeBrowser.ts"),
    import("./unmockedProgram.ts"),
  ]);
  setIfPresent(git, "setGitRunner", async (call: GitCall) => {
    throw new UnmockedGitError(call);
  });
  setIfPresent(shell, "setShellRunner", refusingShellRunner);
  setIfPresent(browser, "setBrowserRunner", refusingBrowserRunner);
  setIfPresent(exec, "setProgramGate", (start: ProgramStart) => {
    if (!isAllowed(start.program)) throw new UnmockedProgramError(start);
  });
});

// For integration test files only: every test in the file runs the real git.
// Call it at the top level of the file; its hook runs after the refusal above.
export function useRealGit(): void {
  beforeEach(async () => {
    const { realGitRunner, setGitRunner } = await import("../../io/git.ts");
    setGitRunner(realGitRunner);
    if (allowed !== "all") allowed.add("git");
  });
}

// For integration test files only: every test in the file runs real shells
// (sh, bash, zsh or $SHELL), through the shell runner or io/exec.ts.
export function useRealShell(): void {
  beforeEach(async () => {
    const { realShellRunner, setShellRunner } = await import("../../io/shell.ts");
    setShellRunner(realShellRunner);
    if (allowed !== "all") allowed.add("shell");
  });
}

// For integration test files only: every test in the file opens pages in the
// real Chrome.
export function useRealBrowser(): void {
  beforeEach(async () => {
    const { realBrowserRunner, setBrowserRunner } = await import("../../io/browser.ts");
    setBrowserRunner(realBrowserRunner);
  });
}

// For a unit test of io/exec.ts's own work (its audit lines), with node's
// spawn and execFile faked by vi.mock("node:child_process", ...) in the test
// file: the gate lets every program through and the real shell runner is put
// back, since what they reach starts nothing. Fails the test when node's
// starters aren't faked, so it can't open the way to a real program.
export function useFakeChildProcess(): void {
  beforeEach(async () => {
    const child = await import("node:child_process");
    if (!vi.isMockFunction(child.spawn) || !vi.isMockFunction(child.execFile)) {
      throw new Error(
        'useFakeChildProcess() needs node\'s spawn and execFile faked first: add vi.mock("node:child_process", ...) to the test file, ' +
          "or fake what starts the program (fakeGit, fakeShell, fakeBrowser).",
      );
    }
    const { realShellRunner, setShellRunner } = await import("../../io/shell.ts");
    setShellRunner(realShellRunner);
    allowed = "all";
  });
}

// For integration test files only: every test in the file may start any real
// program: git, shells, Chrome and anything else io/exec.ts starts.
export function useRealPrograms(): void {
  useRealGit();
  useRealShell();
  useRealBrowser();
  beforeEach(() => {
    allowed = "all";
  });
}
