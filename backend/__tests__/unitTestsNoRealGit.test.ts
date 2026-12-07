// Guard: unit tests never start a real program: not git, a shell, Chrome or
// anything else. They fake it (fakeGit, fakeShell, fakeBrowser in support/, or
// vi.mock("node:child_process", ...) with useFakeChildProcess()); a test that
// needs the real program belongs in backend/__tests__/integration/, which
// `npm run test:integration` runs with longer limits. A unit test file that
// starts git itself, calls useRealGit(), useRealShell(), useRealBrowser() or
// useRealPrograms(), or loads node's child_process for real fails here.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const INTEGRATION = path.join("backend", "__tests__", "integration");

// Files allowed to name the calls, each for a reason that starts nothing.
const EXEMPT = new Map([
  // Check the opt-ins themselves, with node's starters mocked so nothing starts.
  ["backend/__tests__/noRealGit.test.ts", "tests useRealGit with execFile mocked"],
  ["backend/__tests__/noRealPrograms.test.ts", "tests each useReal… call with child_process mocked"],
  // Defines the opt-ins, and useFakeChildProcess loads child_process to check it is faked.
  ["backend/__tests__/support/noRealPrograms.ts", "defines the useReal… calls and useFakeChildProcess"],
  // Hold the rules' own examples as text.
  ["backend/__tests__/gitWrapperOnly.test.ts", "examples of the wrapper rule"],
  ["backend/__tests__/auditCoverage.test.ts", "examples of the raw-exec rule"],
  ["backend/__tests__/unitTestsNoRealGit.test.ts", "examples of this rule"],
]);

// Every file in a __tests__ folder outside the integration tests, as [name, text].
function unitTestFiles(): [string, string][] {
  const out: [string, string][] = [];
  const walk = (dir: string, inTests: boolean) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".") || entry.name === "genfiles") continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(ROOT, full);
      if (entry.isDirectory()) {
        if (rel !== INTEGRATION) walk(full, inTests || entry.name === "__tests__");
      } else if (inTests && /\.tsx?$/.test(entry.name)) out.push([rel.split(path.sep).join("/"), fs.readFileSync(full, "utf8")]);
    }
  };
  for (const top of ["backend", "frontend", "shared"]) walk(path.join(ROOT, top), false);
  return out;
}

// A call that starts git as the program; a call of an opt-in (not its
// definition, and not vitest's useRealTimers); or node's child_process loaded
// by import or require. Mocking it with vi.mock("node:child_process", ...) is
// faking, so it passes.
const STARTS_GIT = /\b(execFile|execFileSync|spawn|spawnSync|exec|execSync)\(\s*["'`]git\b/;
const USES_REAL = /(?<!function )\buseReal(Git|Shell|Browser|Programs)\(/;
const LOADS_CHILD_PROCESS = /(\bfrom\s+|\brequire\(\s*|\bimport\(\s*)["'](node:)?child_process["']/;

export function runsRealProgram(text: string): boolean {
  const code = text.replace(/\/\/.*$/gm, "");
  return STARTS_GIT.test(code) || USES_REAL.test(code) || LOADS_CHILD_PROCESS.test(code);
}

describe("unit tests never run a real program", () => {
  it("has no unit test file start git, call a useReal… opt-in or load child_process", () => {
    const files = unitTestFiles();
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter(([file, text]) => !EXEMPT.has(file) && runsRealProgram(text)).map(([file]) => file);
    expect(
      offenders,
      `These unit test files run a real program: ${offenders.join(", ")}. ` +
        `Fake it with fakeGit, fakeShell or fakeBrowser from backend/__tests__/support/, ` +
        `or vi.mock("node:child_process", ...) with useFakeChildProcess(), ` +
        `or move the file to backend/__tests__/integration/ (npm run test:integration).`,
    ).toEqual([]);
  });

  it("catches each kind of call (the rule itself works)", () => {
    expect(runsRealProgram('execFileSync("git", ["init"], { cwd });')).toBe(true);
    expect(runsRealProgram("execSync('git status')")).toBe(true);
    expect(runsRealProgram("spawn(`git`, args)")).toBe(true);
    expect(runsRealProgram("useRealGit();")).toBe(true);
    expect(runsRealProgram("useRealShell();")).toBe(true);
    expect(runsRealProgram("useRealBrowser();")).toBe(true);
    expect(runsRealProgram("useRealPrograms();")).toBe(true);
    expect(runsRealProgram('import { spawnSync } from "node:child_process";')).toBe(true);
    expect(runsRealProgram("import { execFile } from 'child_process';")).toBe(true);
    expect(runsRealProgram('const cp = require("child_process");')).toBe(true);
    expect(runsRealProgram('const cp = await import("node:child_process");')).toBe(true);
    expect(runsRealProgram("export function useRealGit(): void {")).toBe(false);
    expect(runsRealProgram("export function useRealPrograms(): void {")).toBe(false);
    expect(runsRealProgram('import { useRealGit } from "./support/noRealPrograms.ts";')).toBe(false);
    expect(runsRealProgram("vi.useRealTimers();")).toBe(false);
    expect(runsRealProgram('vi.mock("node:child_process", () => ({ spawn }));')).toBe(false);
    expect(runsRealProgram("useFakeChildProcess();")).toBe(false);
    expect(runsRealProgram('// execFileSync("git") used to be here')).toBe(false);
    expect(runsRealProgram('fakeGit([{ args: ["status"], stdout: "" }]);')).toBe(false);
  });
});
