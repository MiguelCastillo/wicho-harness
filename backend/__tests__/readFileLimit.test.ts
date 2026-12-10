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

const { DISK_TOOLS, READ_LINE_LIMIT } = await import("../tools/disk.ts");
type Ctx = import("../tools/toolkit.ts").ToolContext;

const readTool = DISK_TOOLS.find((t) => t.name === "read_file")!;
const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "wicho-read-")));
const ctx = { store: {}, chatId: "chat", attachments: [dir], approved: null } as unknown as Ctx;
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");
const read = (file: string, args: Record<string, unknown> = {}) => readTool.run(ctx, { path: file, ...args }).then((r) => (typeof r === "string" ? r : (r.text ?? "")));

const big = path.join(dir, "big.txt");
const small = path.join(dir, "small.txt");
await writeFile(big, lines(5000));
await writeFile(small, lines(30));

describe("read_file's line limit", () => {
  it("is 2000 lines", () => {
    expect(READ_LINE_LIMIT).toBe(2000);
  });

  it("is quoted to the model, with the advice to read only the part it needs", () => {
    const text = JSON.stringify(readTool.definition);
    expect(text).toContain("up to 2000 lines at a time");
    expect(text).toContain("default and most: 2000");
    expect(text).toContain("If you already know which part of the file you need, read only that part");
    expect(text).not.toContain("400");
  });

  it("returns the first 2000 lines of a long file when no size is given, and says how to continue", async () => {
    const out = await read(big);
    expect(out).toContain(`${big} (lines 1-2000 of 5000)`);
    expect(out).toContain("line 2000\n");
    expect(out).not.toContain("line 2001");
    expect(out).toContain("3000 more lines; continue with start_line=2001");
  });

  it("cuts a larger max_lines to 2000", async () => {
    const out = await read(big, { max_lines: 10000 });
    expect(out).toContain("(lines 1-2000 of 5000)");
    expect(out).toContain("continue with start_line=2001");
  });

  it("honours a smaller max_lines and a start_line", async () => {
    const out = await read(big, { start_line: 1200, max_lines: 50 });
    expect(out).toContain("(lines 1200-1249 of 5000)");
    expect(out).toContain("line 1200\n");
    expect(out).toContain("line 1249\n");
    expect(out).toContain("continue with start_line=1250");
  });

  it("carries on from the continue hint", async () => {
    const out = await read(big, { start_line: 2001 });
    expect(out).toContain("(lines 2001-4000 of 5000)");
  });

  it("returns a short file whole, with no continue hint", async () => {
    const out = await read(small);
    expect(out).toContain("(lines 1-30 of 30)");
    expect(out).not.toContain("more lines");
  });
});
