import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The names of the data folder and the config folder are written once, in
// shared/lib/dataNames.ts, and the code builds its paths and patterns from them (the
// server through dataDir()/configDir(), page code through the shared names).
// This test fails when one of the folder names is written out anywhere else in
// the code, comments included, so a rename touches one file.

const ROOT = path.join(__dirname, "../..");

// Where to look: whole folders, and single files.
const SCAN = ["backend", "frontend", "shared", "scripts", "vite.config.ts"];
const CODE = /\.(ts|tsx|js|mjs|cjs)$/;
const SKIP_FOLDERS = new Set(["node_modules", ".git", "__snapshots__"]);

// The only files allowed to write a folder name out, each with the reason.
// Keep this short: a new entry needs a real reason.
const ALLOWED: Record<string, string> = {
  "shared/lib/dataNames.ts": "the one place the names are written",
  "backend/platform/dataDir.ts": "builds the real paths and the one-time move; its comment shows the layout",
  "backend/__tests__/dataDir.test.ts": "its point is that the folders have exactly these names",
  "backend/__tests__/dataNames.test.ts": "its point is that the shared names have exactly these values",
  "backend/__tests__/dangerousSetting.test.ts": "its point is that the old name, now a link, is still guarded",
  "shared/__tests__/dangerousCommands.test.ts": "its point is that commands naming the old folder are still caught",
  "backend/prompt/skills.ts": "reads a project's own skills folder, which is named .wicho to mirror the user's folder",
  "backend/__tests__/skills.test.ts": "its point is that a project's skills folder is .wicho/skills",
  "backend/__tests__/dataNamesOnlyInOnePlace.test.ts": "this test names what it looks for",
};

// What counts as writing a folder name out: the data folder names, the config
// folder under .config, and the config folder joined piece by piece.
const PATTERNS: RegExp[] = [
  /\.wicho/,
  /\.llama-mui/,
  /\.config\/(wicho|llama-mui)/,
  /["'`]\.config["'`]\s*,\s*["'`](wicho|llama-mui)["'`]/,
  /["'`]Roaming["'`]\s*,\s*["'`](wicho|llama-mui)["'`]/,
];

// The 1-based line numbers of a text that write a folder name out.
export function linesWithNames(text: string): number[] {
  const found: number[] = [];
  text.split("\n").forEach((line, i) => {
    if (PATTERNS.some((p) => p.test(line))) found.push(i + 1);
  });
  return found;
}

function codeFiles(rel: string): string[] {
  const full = path.join(ROOT, rel);
  if (!existsSync(full)) return [];
  if (statSync(full).isFile()) return CODE.test(rel) ? [rel] : [];
  const out: string[] = [];
  for (const entry of readdirSync(full, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIP_FOLDERS.has(entry.name)) continue;
    out.push(...codeFiles(path.posix.join(rel.split(path.sep).join("/"), entry.name)));
  }
  return out;
}

describe("the data folder names are written in one place", () => {
  it("the checker finds each way of writing a name out, and ignores other text", () => {
    expect(linesWithNames("a\nconst d = '~/.wicho/x';\nb")).toEqual([2]);
    expect(linesWithNames("// moved from ~/.llama-mui")).toEqual([1]);
    expect(linesWithNames("cp k ~/.config/wicho/secret.key")).toEqual([1]);
    expect(linesWithNames('path.join(home, ".config", "llama-mui")')).toEqual([1]);
    expect(linesWithNames('path.join(home, "AppData", "Roaming", "wicho")')).toEqual([1]);
    expect(linesWithNames('const name = "wicho"; // the app')).toEqual([]);
    expect(linesWithNames("dataDir(home)")).toEqual([]);
  });

  it("every allowed file exists, so the list never goes stale", () => {
    for (const file of Object.keys(ALLOWED)) {
      expect(existsSync(path.join(ROOT, file)), `${file} is in the allowed list but is missing: remove it from the list`).toBe(true);
    }
  });

  it("no other code file writes a folder name out", () => {
    const problems: string[] = [];
    for (const file of SCAN.flatMap(codeFiles)) {
      if (file in ALLOWED) continue;
      const text = readFileSync(path.join(ROOT, file), "utf8");
      for (const line of linesWithNames(text)) {
        problems.push(`${file}:${line} writes out the name of the data or config folder: use the shared names (shared/lib/dataNames.ts, or dataDir()/configDir() on the server), or say "the data folder" in a comment`);
      }
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
