// Guard: app code reaches git only through runGit in backend/io/git.ts, the one
// place tests can swap for a fake. A file outside backend/io/ that starts git
// itself fails here.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SERVER = path.resolve(__dirname, "..");

// Production source files in backend/ outside io/ (tests excluded), as [name, text].
function sources(): [string, string][] {
  const out: [string, string][] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(SERVER, full);
      if (entry.isDirectory()) {
        if (rel !== "io") walk(full);
      } else if (/\.tsx?$/.test(entry.name)) out.push([rel, fs.readFileSync(full, "utf8")]);
    }
  };
  walk(SERVER);
  return out;
}

// A call that starts a program with "git" as the program name.
const STARTS_GIT = /\b(execFile|execFileSync|spawn|spawnSync|exec|execSync)\(\s*["'`]git\b/;

export function startsGit(text: string): boolean {
  return STARTS_GIT.test(text.replace(/\/\/.*$/gm, ""));
}

describe("git goes through the one wrapper", () => {
  it("has no file outside backend/io/ start git itself", () => {
    const offenders = sources()
      .filter(([, text]) => startsGit(text))
      .map(([file]) => file);
    expect(
      offenders,
      `These files start git themselves, so tests can't fake it: ${offenders.join(", ")}. ` +
        `Use runGit from backend/io/git.ts (import { runGit } from "../io/git.ts") with a \`why\`.`,
    ).toEqual([]);
  });

  it("catches each kind of call (the rule itself works)", () => {
    expect(startsGit('await execFile("git", ["status"], {}, { why: "x" });')).toBe(true);
    expect(startsGit("spawn('git', args)")).toBe(true);
    expect(startsGit("execFileSync(\n  `git`, [])")).toBe(true);
    expect(startsGit('await execFile("sh", ["-c", "git status"]);')).toBe(false);
    expect(startsGit('// execFile("git") used to be here')).toBe(false);
    expect(startsGit('await runGit(dir, ["status"], { timeout: 1, why: "x" });')).toBe(false);
  });
});
