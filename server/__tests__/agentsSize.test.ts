import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// AGENTS.md is loaded whole into every chat in this folder, so it has a size
// limit. These tests only read two files in the repo; they never touch the data folder.
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
const guide = readFileSync(join(root, "docs", "guide.md"), "utf8");

const LIMIT = 20000;

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

// Every "Details: docs/guide.md, ..." pointer, and the quoted section names in it.
// A pointer runs to the next blank line, bullet or heading.
function pointedHeadings(): string[] {
  const names: string[] = [];
  const lines = agents.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const at = lines[i].indexOf("Details: docs/guide.md");
    if (at < 0) continue;
    let text = lines[i].slice(at);
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*$/.test(lines[j]) || /^(\s*- |#)/.test(lines[j])) break;
      text += " " + lines[j];
    }
    for (const m of text.matchAll(/"([^"]+)"/g)) names.push(squash(m[1]));
  }
  return names;
}

describe("AGENTS.md stays short", () => {
  it(`is at most ${LIMIT} characters`, () => {
    expect(
      agents.length,
      `AGENTS.md is ${agents.length} characters, over its ${LIMIT} limit. Move detail into docs/guide.md and leave a short stub with a "Details: docs/guide.md" pointer instead.`,
    ).toBeLessThanOrEqual(LIMIT);
  });

  it("points only at guide headings that exist", () => {
    const headings = guide
      .split("\n")
      .filter((l) => /^#{1,6}\s/.test(l))
      .map((l) => squash(l.replace(/^#{1,6}\s+/, "")));
    const names = pointedHeadings();
    expect(names.length, "found no 'Details: docs/guide.md' pointers in AGENTS.md").toBeGreaterThan(0);
    const missing = names.filter((n) => !headings.includes(n));
    expect(
      missing,
      `AGENTS.md points at guide sections that don't exist: ${missing.join("; ")}. Add the section to docs/guide.md or fix the pointer.`,
    ).toEqual([]);
  });
});
