import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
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
type Ctx = import("../tools/toolkit.ts").ToolContext;

const grepTool = DISK_TOOLS.find((t) => t.name === "grep")!;
const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "wicho-grep-")));
// Each case attaches only what it searches.
const grep = (args: Record<string, unknown>) => {
  const ctx = { store: {}, chatId: "chat", attachments: [String(args.path)], approved: null } as unknown as Ctx;
  // The tool answers with text, or text and an outline; these tests read the text.
  return grepTool.run(ctx, args).then((r) => (typeof r === "string" ? r : (r.text ?? "")));
};

const one = path.join(dir, "one.txt");
await writeFile(one, "hello\nworld\n");
const many = path.join(dir, "many");
await mkdir(many);
for (const n of ["a", "b", "c"]) await writeFile(path.join(many, `${n}.txt`), `${n} line\n`);
const huge = path.join(dir, "huge");
await mkdir(huge);
await Promise.all(Array.from({ length: 5001 }, (_, i) => writeFile(path.join(huge, `f${i}.txt`), "x\n")));

describe("grep says how far an empty search reached", () => {
  it("names the file when the search was one file", async () => {
    expect(await grep({ pattern: "zzz", path: one })).toBe(`No lines match /zzz/. 1 file was searched: ${one}`);
  });

  it("counts the files when the search was a folder", async () => {
    expect(await grep({ pattern: "zzz", path: many })).toBe("No lines match /zzz/. 3 files were searched.");
  });

  it("says no files were searched when the include filter leaves none", async () => {
    const out = await grep({ pattern: "zzz", path: many, include: "*.ts" });
    expect(out).toContain("No lines match /zzz/.");
    expect(out).toContain("No files were searched");
  });

  it("keeps the narrow-the-path note when the walk was capped, and still counts", async () => {
    const out = await grep({ pattern: "zzz", path: huge });
    expect(out).toBe("No lines match /zzz/ in the first 5000 files; narrow the path. 5000 files were searched.");
  });

  it("leaves matches line by line, with no extra reach note", async () => {
    expect(await grep({ pattern: "hello", path: one })).toBe(`1 match in 1 file\n${one}:1: hello`);
  });
});
