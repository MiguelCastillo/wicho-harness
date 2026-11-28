import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CONFIG_NAME, DATA_NAME, OLD_CONFIG_NAME, OLD_DATA_NAME } from "../../shared/lib/dataNames.ts";
import { configDir, dataDir, oldConfigDir, oldDataDir } from "../platform/dataDir.ts";

describe("shared data names", () => {
  it("the names file has no node imports, so page code can use it", () => {
    const text = readFileSync(path.join(__dirname, "../../shared/lib/dataNames.ts"), "utf8");
    expect(text).not.toMatch(/\bfrom\s+["']node:/);
    expect(text).not.toMatch(/\bfrom\s+["'](fs|os|path|child_process)["']/);
    expect(text).not.toMatch(/\brequire\(/);
    expect(text).not.toMatch(/^import\s/m);
  });

  it("the server's folders are built from the shared names", () => {
    expect(DATA_NAME).toBe(".wicho");
    expect(OLD_DATA_NAME).toBe(".llama-mui");
    expect(dataDir("/h")).toBe(path.join("/h", ".wicho"));
    expect(oldDataDir("/h")).toBe(path.join("/h", ".llama-mui"));
    expect(path.basename(configDir("/h"))).toBe(CONFIG_NAME);
    expect(path.basename(oldConfigDir("/h"))).toBe(OLD_CONFIG_NAME);
  });
});
