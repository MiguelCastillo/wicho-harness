import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// disk.ts reads the home folder when it loads, so it's pointed at a temp one
// first: these tests must never touch the real data folder.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  const home = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home, default: { ...actual, homedir: () => home } };
});

const { DISK_TOOLS } = await import("../tools/disk.ts");
const { MAX_OUTLINE_CHARS, fileOutline, matchOutline } = await import("../tools/outline.ts");
type Ctx = import("../tools/toolkit.ts").ToolContext;

const tool = (name: string) => DISK_TOOLS.find((t) => t.name === name)!;
const tmp = async (name: string) => realpath(await mkdtemp(path.join(os.tmpdir(), `wicho-${name}-`)));
const run = (name: string, root: string, args: Record<string, unknown>) => {
  const ctx = { store: {}, chatId: "chat", attachments: [root], approved: null } as unknown as Ctx;
  return tool(name).run(ctx, args) as Promise<string | { text?: string; outline?: string }>;
};

describe("the outline of a file", () => {
  it("is the first line and the names and line numbers of its declarations", () => {
    const out = fileOutline(["// the runs", "import x from 'y';", "export const liveRuns = new Map();", "", "export async function start() {}", "class Box {}"], 1);
    expect(out).toBe("First line: // the runs. Declarations: liveRuns (const, line 3); start (function, line 5); Box (class, line 6)");
  });

  it("counts lines from where the read began", () => {
    expect(fileOutline(["function a() {}"], 101)).toContain("a (function, line 101)");
  });

  it("lists markdown headings", () => {
    expect(fileOutline(["# Guide", "text", "## Part one"], 1)).toContain("# Guide (line 1); ## Part one (line 3)");
  });

  it("leaves out indented declarations and is only the first line when there are none", () => {
    expect(fileOutline(["plain text", "  const inner = 1;"], 1)).toBe("First line: plain text");
  });

  it("is capped: a long first line, at most 30 declarations, and a total length", () => {
    const many = Array.from({ length: 80 }, (_, i) => `export function fn${i}() {}`);
    const out = fileOutline(["z".repeat(500), ...many], 1)!;
    expect(out.length).toBeLessThanOrEqual(MAX_OUTLINE_CHARS);
    expect(out).toContain("First line: " + "z".repeat(99) + "…");
    // Only the declarations that fit are listed; the rest are counted, never cut off mid-way.
    const counted = fileOutline(many, 1)!;
    const listed = counted.match(/fn\d+ \(function/g)!.length;
    expect(listed).toBeLessThanOrEqual(30);
    expect(counted).toContain(`and ${80 - listed} more`);
    expect(counted.length).toBeLessThanOrEqual(MAX_OUTLINE_CHARS);
  });

  it("is nothing for an empty read", () => {
    expect(fileOutline([], 1)).toBeUndefined();
  });
});

describe("the outline of a search", () => {
  it("is the match count and the files, each with its count", () => {
    expect(matchOutline({ matches: 7, files: 3 }, [{ file: "/a.ts", count: 4 }, { file: "/b.ts", count: 2 }, { file: "/c.ts", count: 1 }])).toBe(
      "7 matches in 3 files: /a.ts (4); /b.ts (2); /c.ts (1)",
    );
  });

  it("lists at most 10 files and says how many more there are", () => {
    const files = Array.from({ length: 10 }, (_, i) => ({ file: `/f${i}.ts`, count: 1 }));
    const out = matchOutline({ matches: 25, files: 25 }, files)!;
    expect(out).toContain("25 matches in 25 files");
    expect(out).toContain("; and 15 more files");
    expect(out.split(";").length).toBe(11);
  });

  it("is nothing when nothing matched", () => {
    expect(matchOutline({ matches: 0, files: 0 }, [])).toBeUndefined();
  });
});

describe("read_file and grep supply their outline", () => {
  it("read_file answers with its text and an outline of the lines it returned", async () => {
    const root = await tmp("outline-read");
    const file = path.join(root, "a.ts");
    await writeFile(file, "// top\nexport const one = 1;\nexport function two() {}\n");
    const out = (await run("read_file", root, { path: file })) as { text: string; outline: string };
    expect(out.text).toContain("export const one = 1;");
    expect(out.outline).toBe("First line: // top. Declarations: one (const, line 2); two (function, line 3)");
    const part = (await run("read_file", root, { path: file, start_line: 3 })) as { outline: string };
    expect(part.outline).toBe("First line: export function two() {}. Declarations: two (function, line 3)");
  });

  it("grep answers with its text and the count and files", async () => {
    const root = await tmp("outline-grep");
    await writeFile(path.join(root, "a.txt"), "needle\nneedle\n");
    await writeFile(path.join(root, "b.txt"), "needle\n");
    const out = (await run("grep", root, { pattern: "needle" })) as { text: string; outline: string };
    expect(out.text.split("\n")[0]).toBe("3 matches in 2 files");
    expect(out.outline).toBe(`3 matches in 2 files: ${path.join(root, "a.txt")} (2); ${path.join(root, "b.txt")} (1)`);
  });

  it("a grep that finds nothing is plain text, with no outline", async () => {
    const root = await tmp("outline-none");
    await writeFile(path.join(root, "a.txt"), "x\n");
    expect(typeof (await run("grep", root, { pattern: "needle" }))).toBe("string");
  });
});
