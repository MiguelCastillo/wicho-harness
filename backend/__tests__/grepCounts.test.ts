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
type Ctx = import("../tools/toolkit.ts").ToolContext;

const grepTool = DISK_TOOLS.find((t) => t.name === "grep")!;
const tmp = async (name: string) => realpath(await mkdtemp(path.join(os.tmpdir(), `wicho-${name}-`)));
const grepIn = (root: string, args: Record<string, unknown>) => {
  const ctx = { store: {}, chatId: "chat", attachments: [root], approved: null } as unknown as Ctx;
  // The tool answers with text, or text and an outline; these tests read the text.
  return grepTool.run(ctx, args).then((r) => (typeof r === "string" ? r : (r.text ?? "")));
};

// Three files: 2, 1 and 0 matching lines.
const small = await tmp("counts-small");
await writeFile(path.join(small, "a.txt"), "needle\nx\nneedle\n");
await writeFile(path.join(small, "b.txt"), "needle\n");
await writeFile(path.join(small, "c.txt"), "x\n");

// 60 files with 2 matches each: 120 matches, more than the list shows.
const big = await tmp("counts-big");
for (let i = 0; i < 60; i++) await writeFile(path.join(big, `f${String(i).padStart(2, "0")}.txt`), "needle\nneedle\n");

describe("grep starts a result with a total", () => {
  it("says how many matches in how many files, then lists the lines", async () => {
    const out = await grepIn(small, { pattern: "needle" });
    const lines = out.split("\n");
    expect(lines[0]).toBe("3 matches in 2 files");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toBe(`${path.join(small, "a.txt")}:1: needle`);
  });

  it("counts every match when the list stops at 50 lines", async () => {
    const out = await grepIn(big, { pattern: "needle" });
    const lines = out.split("\n");
    expect(lines[0]).toBe("120 matches in 60 files (showing the first 50)");
    expect(lines.filter((l) => /:\d+: needle$/.test(l))).toHaveLength(50);
    expect(out).toContain("… stopped listing at 50 results; narrow the pattern or path");
  });

  it("adds no cut note when the matches are exactly the list size", async () => {
    const root = await tmp("counts-exact");
    await writeFile(path.join(root, "x.txt"), "needle\n".repeat(50));
    const out = await grepIn(root, { pattern: "needle" });
    expect(out.split("\n")[0]).toBe("50 matches in 1 file");
    expect(out).not.toContain("stopped listing");
  });

  it("says the count is partial when the file cap stopped the walk", async () => {
    const root = await tmp("counts-capped");
    await Promise.all(Array.from({ length: 5001 }, (_, i) => writeFile(path.join(root, `f${i}.txt`), "needle\n")));
    const out = await grepIn(root, { pattern: "needle" });
    expect(out.split("\n")[0]).toBe("5000 matches in 5000 files (showing the first 50)");
    expect(out).toContain("counted only the first 5000 files");
  });
});

describe("grep with files_only", () => {
  it("lists each matching file once with its count, not the lines", async () => {
    const out = await grepIn(small, { pattern: "needle", files_only: true });
    expect(out).toBe(`3 matches in 2 files\n${path.join(small, "a.txt")} (2 matches)\n${path.join(small, "b.txt")} (1 match)`);
  });

  it("lists at most 50 files and still gives the totals", async () => {
    const out = await grepIn(big, { pattern: "needle", files_only: true });
    const lines = out.split("\n");
    expect(lines[0]).toBe("120 matches in 60 files (showing the first 50)");
    expect(lines.filter((l) => / \(2 matches\)$/.test(l))).toHaveLength(50);
    expect(out).toContain("… stopped listing at 50 files; narrow the pattern or path");
  });

  it("still explains an empty search the usual way", async () => {
    expect(await grepIn(small, { pattern: "zzz", files_only: true, path: small })).toBe(
      "No lines match /zzz/. 3 files were searched.",
    );
  });

  it("ignores a files_only that is not true", async () => {
    expect(await grepIn(small, { pattern: "needle", files_only: "yes" })).toContain(":1: needle");
  });
});

describe("the grep definition and audit facts", () => {
  it("offers files_only as an optional boolean", () => {
    const params = grepTool.definition.function.parameters as any;
    expect(params.properties.files_only.type).toBe("boolean");
    expect(params.required).toEqual(["pattern"]);
  });

  it("records the path, filter and mode, never the pattern", () => {
    expect(grepTool.audit!({ pattern: "secret", path: "/p", include: "*.ts", files_only: true })).toEqual({
      path: "/p",
      include: "*.ts",
      filesOnly: true,
    });
  });
});
