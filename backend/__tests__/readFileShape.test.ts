import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ToolCall } from "../../shared/types/index.ts";
import { resultUnusable } from "../../shared/harness/index.ts";

// The harness decides whether a read_file result was cut off by reading the
// tool's own text ("(lines S-E of T)", "(output cut"). These tests run the
// real tool and hand its answer to the harness, so they fail if the tool's
// output shape and the harness's reading of it drift apart.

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

const readTool = DISK_TOOLS.find((t) => t.name === "read_file")!;
const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "wicho-shape-")));
const ctx = { store: {}, chatId: "chat", attachments: [dir], approved: null } as unknown as Ctx;
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

// Runs the real tool and gives the call as the harness sees it, with the result.
const read = async (file: string, args: Record<string, unknown> = {}): Promise<[ToolCall, string]> => {
  const full = { path: file, ...args };
  const r = await readTool.run(ctx, full);
  return [{ id: "c1", name: "read_file", arguments: JSON.stringify(full) }, typeof r === "string" ? r : (r.text ?? "")];
};

const mid = path.join(dir, "mid.txt");
const long = path.join(dir, "long.txt");
await writeFile(mid, lines(300));
await writeFile(long, lines(2500));

describe("the harness reads the real read_file output", () => {
  it("counts a range the model asked for as usable, though the tool says more lines follow", async () => {
    const [call, result] = await read(mid, { start_line: 40, max_lines: 80 });
    expect(result).toContain("(lines 40-119 of 300)");
    expect(result).toContain("continue with start_line=120");
    expect(resultUnusable(call, result)).toBe(false);
  });

  it("counts a read the tool stopped at its 2000-line limit as cut off", async () => {
    const [call, result] = await read(long);
    expect(result).toContain("(lines 1-2000 of 2500)");
    expect(resultUnusable(call, result)).toBe(true);
  });
});
