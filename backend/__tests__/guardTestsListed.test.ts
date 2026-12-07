// Guard: every unit test file that reads the repo's files as text is in the list
// npm run test:affected always runs (scripts/guardTests.ts). Vitest's
// --since-last-run sees only imported files, so an unlisted guard would be
// skipped after an edit that breaks it.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { guardTests } from "../../scripts/guardTests.ts";

const ROOT = path.resolve(__dirname, "../..");
const INTEGRATION = "backend/__tests__/integration/";

// Every unit test file, as [name, text].
function unitTestFiles(): [string, string][] {
  const out: [string, string][] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".") || entry.name === "genfiles") continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(ROOT, full).split(path.sep).join("/");
      if (entry.isDirectory()) walk(full);
      else if (/\.test\.tsx?$/.test(entry.name) && !rel.startsWith(INTEGRATION)) out.push([rel, fs.readFileSync(full, "utf8")]);
    }
  };
  for (const top of ["backend", "frontend", "shared"]) walk(path.join(ROOT, top));
  return out;
}

// Reads with fs, and points at the repo: from its own folder, or a path that
// starts at one of the repo's top folders.
const READS = /\b(readFileSync|readFile|readdirSync|readdir)\(/;
const REPO_PATH = /__dirname|import\.meta\.(url|dirname)|["'`](\.\/)?(backend|frontend|shared|docs|content|scripts)\//;

export function readsRepoText(text: string): boolean {
  const code = text.replace(/\/\/.*$/gm, "");
  return READS.test(code) && REPO_PATH.test(code);
}

describe("guard tests are listed for test:affected", () => {
  it("lists every unit test file that reads the repo as text", () => {
    const files = unitTestFiles();
    expect(files.length).toBeGreaterThan(100);
    const missing = files.filter(([file, text]) => readsRepoText(text) && !guardTests.includes(file)).map(([file]) => file);
    expect(
      missing,
      `These test files read repo files with fs but aren't in scripts/guardTests.ts: ${missing.join(", ")}. ` +
        `Add them there so npm run test:affected always runs them.`,
    ).toEqual([]);
  });

  it("lists only files that exist", () => {
    const gone = guardTests.filter((file) => !fs.existsSync(path.join(ROOT, file)));
    expect(gone, `Remove these from scripts/guardTests.ts: ${gone.join(", ")}`).toEqual([]);
  });

  it("catches each kind of read (the rule itself works)", () => {
    expect(readsRepoText('readFileSync(path.join(__dirname, "../x.ts"), "utf8")')).toBe(true);
    expect(readsRepoText('readFileSync(new URL("../x.tsx", import.meta.url), "utf8")')).toBe(true);
    expect(readsRepoText('readFileSync("frontend/components/chat/Chat.tsx", "utf8")')).toBe(true);
    expect(readsRepoText('await readFile(path.join(home, "session.json"), "utf8")')).toBe(false);
    expect(readsRepoText('// readFileSync(__dirname) used to be here')).toBe(false);
  });
});
