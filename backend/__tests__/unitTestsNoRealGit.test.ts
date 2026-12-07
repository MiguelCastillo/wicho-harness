// Guard: unit tests never start the real git. They fake it with fakeGit(...)
// (support/fakeGit.ts); a test that needs a real repository belongs in
// backend/__tests__/integration/, which `npm run test:integration` runs with
// longer limits. A unit test file that starts git itself or calls useRealGit()
// fails here.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const INTEGRATION = path.join("backend", "__tests__", "integration");

// Files allowed to name the calls, each for a reason that starts no git.
const EXEMPT = new Map([
  // Checks useRealGit itself, with execFile mocked so nothing starts.
  ["backend/__tests__/noRealGit.test.ts", "tests useRealGit with execFile mocked"],
  // Hold the rules' own examples as text.
  ["backend/__tests__/gitWrapperOnly.test.ts", "examples of the wrapper rule"],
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

// A call that starts git as the program, or a call of useRealGit (not its definition).
const STARTS_GIT = /\b(execFile|execFileSync|spawn|spawnSync|exec|execSync)\(\s*["'`]git\b/;
const USES_REAL_GIT = /(?<!function )\buseRealGit\(/;

export function runsRealGit(text: string): boolean {
  const code = text.replace(/\/\/.*$/gm, "");
  return STARTS_GIT.test(code) || USES_REAL_GIT.test(code);
}

describe("unit tests never run the real git", () => {
  it("has no unit test file start git or call useRealGit", () => {
    const files = unitTestFiles();
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter(([file, text]) => !EXEMPT.has(file) && runsRealGit(text)).map(([file]) => file);
    expect(
      offenders,
      `These unit test files run the real git: ${offenders.join(", ")}. ` +
        `Fake it with fakeGit(...) from backend/__tests__/support/fakeGit.ts, ` +
        `or move the file to backend/__tests__/integration/ (npm run test:integration).`,
    ).toEqual([]);
  });

  it("catches each kind of call (the rule itself works)", () => {
    expect(runsRealGit('execFileSync("git", ["init"], { cwd });')).toBe(true);
    expect(runsRealGit("execSync('git status')")).toBe(true);
    expect(runsRealGit("spawn(`git`, args)")).toBe(true);
    expect(runsRealGit("useRealGit();")).toBe(true);
    expect(runsRealGit("export function useRealGit(): void {")).toBe(false);
    expect(runsRealGit('import { useRealGit } from "./support/noRealGit.ts";')).toBe(false);
    expect(runsRealGit('// execFileSync("git") used to be here')).toBe(false);
    expect(runsRealGit('fakeGit([{ args: ["status"], stdout: "" }]);')).toBe(false);
  });
});
