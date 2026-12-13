import { describe, expect, it, vi } from "vitest";

// A source folder of the test's own, made before the registry loads so the
// registry's list can point at it.
const { sourceDir } = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const p = await import("node:path");
  const dir = fs.mkdtempSync(p.join(os.tmpdir(), "tool-source-"));
  const tool = (name: string, extra = "") =>
    `{ name: "${name}", group: "terminal", label: "${name}", summary: "", effect: "none", ` +
    `definition: { type: "function", function: { name: "${name}", description: "", parameters: {} } }, ` +
    `run: async () => "ran ${name}"${extra} }`;
  fs.writeFileSync(
    p.join(dir, "index.ts"),
    [
      `export const other = 1;`,
      `export function tools(kit) {`,
      `  return [`,
      `    ${tool("extra_tool")},`,
      `    ${tool("kit_tool", `, kit: kit.ToolError === undefined ? "missing" : "given"`)},`,
      `    ${tool("read_file")},`,
      `    ${tool("bad_group").replace('"terminal"', '"nowhere"')},`,
      `    { name: "no_run" },`,
      `    "not a tool",`,
      `  ];`,
      `}`,
    ].join("\n"),
  );
  return { sourceDir: dir };
});

vi.mock("../tools/toolSources.ts", async (original) => ({
  ...(await original<object>()),
  TOOL_SOURCES: [{ name: "test", dir: sourceDir }],
}));

const fs = await import("node:fs");
const os = await import("node:os");
const nodePath = await import("node:path");
const { loadToolSources, TOOL_KIT } = await import("../tools/toolSources.ts");
const { isAudited, loadExtraTools, toolSpecs } = await import("../tools/tools.ts");

const taken = { names: ["read_file"], groups: ["terminal"] };

describe("extra tool sources", () => {
  it("adds the usable tools of a present source and ignores the rest", async () => {
    const tools = await loadToolSources([{ name: "test", dir: sourceDir }], taken);
    expect(tools.map((t) => t.name)).toEqual(["extra_tool", "kit_tool"]);
  });

  it("hands the source the app's kit", async () => {
    const [, kitTool] = await loadToolSources([{ name: "test", dir: sourceDir }], taken);
    expect((kitTool as any).kit).toBe("given");
    expect(TOOL_KIT.ToolError).toBeTypeOf("function");
  });

  it("adds nothing for a missing folder, and doesn't fail", async () => {
    const missing = nodePath.join(os.tmpdir(), "no-such-tool-source", "tools");
    expect(fs.existsSync(missing)).toBe(false);
    await expect(loadToolSources([{ name: "gone", dir: missing }], taken)).resolves.toEqual([]);
  });

  it("adds nothing for a folder without an entry", async () => {
    const empty = fs.mkdtempSync(nodePath.join(os.tmpdir(), "tool-source-empty-"));
    await expect(loadToolSources([{ name: "empty", dir: empty }], taken)).resolves.toEqual([]);
  });

  it("skips a source that fails to load and keeps the others", async () => {
    const broken = fs.mkdtempSync(nodePath.join(os.tmpdir(), "tool-source-broken-"));
    fs.writeFileSync(nodePath.join(broken, "index.ts"), `throw new Error("broken");\n`);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const tools = await loadToolSources(
      [
        { name: "broken", dir: broken },
        { name: "test", dir: sourceDir },
      ],
      taken,
    );
    expect(tools.map((t) => t.name)).toEqual(["extra_tool", "kit_tool"]);
    expect(quiet).toHaveBeenCalledOnce();
    quiet.mockRestore();
  });

  it("puts a source's tools in the registry, wrapped for the audit log", async () => {
    expect(toolSpecs().some((t) => t.name === "extra_tool")).toBe(false);
    await Promise.all([loadExtraTools(), loadExtraTools()]);
    // Loaded once, however often it is called.
    expect(toolSpecs().filter((t) => t.name === "extra_tool")).toHaveLength(1);
    const extra = toolSpecs().find((t) => t.name === "extra_tool");
    expect(extra).toBeDefined();
    expect(isAudited(extra!)).toBe(true);
    // The built-in read_file stays the only one of its name.
    expect(toolSpecs().filter((t) => t.name === "read_file")).toHaveLength(1);
    expect(toolSpecs().some((t) => t.name === "bad_group")).toBe(false);
  });
});
