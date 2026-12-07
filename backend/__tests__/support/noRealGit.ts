// Test setup (vitest setupFiles): no test runs the real git unless it asks.
// Before each test the git runner in io/git.ts is replaced by one that
// refuses every call with the same message fakeGit gives a call no handler
// matches: the git arguments, the folder, the test's name and the fix. A test
// that needs answers installs fakeGit(...) over it; fakeGit's restore puts the
// refusal back, and the next test starts refused again whatever the last one
// left behind.
//
// Integration tests, which check the real git on purpose, call useRealGit()
// once at the top of the file.
//
// io/git.ts and fakeGit.ts are imported inside the hooks, not at the top: this
// file runs before the test file, and loading them here would load exec.ts
// before the test file's vi.mock of it, so the test would get the real one.

import { beforeEach } from "vitest";

beforeEach(async () => {
  const { setGitRunner } = await import("../../io/git.ts");
  const { UnmockedGitError } = await import("./fakeGit.ts");
  setGitRunner(async (call) => {
    throw new UnmockedGitError(call);
  });
});

// For integration test files only: every test in the file runs the real git.
// Call it at the top level of the file; its hook runs after the refusal above.
export function useRealGit(): void {
  beforeEach(async () => {
    const { realGitRunner, setGitRunner } = await import("../../io/git.ts");
    setGitRunner(realGitRunner);
  });
}
