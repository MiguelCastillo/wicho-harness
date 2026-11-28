import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// Every test makes its own temp home and passes it in: the real home is never touched.
const { configDir, dataDir, migrateDataFolders, oldConfigDir, oldDataDir } = await import("../platform/dataDir.ts");

const newHome = () => realpathSync(mkdtempSync(path.join(os.tmpdir(), "wicho-home-")));
const put = (dir: string, text: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "file.txt"), text);
};

describe("data folders", () => {
  it("names the new folders", () => {
    const home = "/h";
    expect(dataDir(home)).toBe("/h/.wicho");
    expect(oldDataDir(home)).toBe("/h/.llama-mui");
    expect(configDir(home)).toContain("wicho");
    expect(oldConfigDir(home)).toContain("llama-mui");
  });

  it("fresh install: creates nothing and says nothing", () => {
    const home = newHome();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const results = migrateDataFolders(home);
    expect(results.map((r) => r.outcome)).toEqual(["nothing", "nothing"]);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
    expect(() => lstatSync(dataDir(home))).toThrow();
    expect(() => lstatSync(oldDataDir(home))).toThrow();
  });

  it("old data is moved and a link is left", () => {
    const home = newHome();
    put(oldDataDir(home), "sessions");
    put(oldConfigDir(home), "secret");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const results = migrateDataFolders(home);
    expect(results.map((r) => r.outcome)).toEqual(["moved", "moved"]);
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
    expect(readFileSync(path.join(dataDir(home), "file.txt"), "utf8")).toBe("sessions");
    expect(readFileSync(path.join(configDir(home), "file.txt"), "utf8")).toBe("secret");
    expect(lstatSync(oldDataDir(home)).isSymbolicLink()).toBe(true);
    expect(readlinkSync(oldDataDir(home))).toBe(dataDir(home));
    expect(lstatSync(oldConfigDir(home)).isSymbolicLink()).toBe(true);
    // Through the link the old name still reaches the data.
    expect(readFileSync(path.join(oldDataDir(home), "file.txt"), "utf8")).toBe("sessions");
  });

  it("already migrated: does nothing and says one line", () => {
    const home = newHome();
    put(oldDataDir(home), "x");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    migrateDataFolders(home);
    log.mockClear();
    const again = migrateDataFolders(home);
    expect(again.map((r) => r.outcome)).toEqual(["left", "nothing"]);
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
    expect(readFileSync(path.join(dataDir(home), "file.txt"), "utf8")).toBe("x");
    expect(lstatSync(oldDataDir(home)).isSymbolicLink()).toBe(true);
  });

  it("both exist: touches neither and says one line", () => {
    const home = newHome();
    put(oldDataDir(home), "old");
    put(dataDir(home), "new");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const results = migrateDataFolders(home);
    expect(results[0].outcome).toBe("left");
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
    expect(readFileSync(path.join(oldDataDir(home), "file.txt"), "utf8")).toBe("old");
    expect(readFileSync(path.join(dataDir(home), "file.txt"), "utf8")).toBe("new");
    expect(lstatSync(oldDataDir(home)).isSymbolicLink()).toBe(false);
  });
});

describe("startup", () => {
  it("both servers import the migration before anything else", () => {
    for (const file of ["../api/main.ts", "../api/plugin.ts"]) {
      const text = readFileSync(path.join(__dirname, file), "utf8");
      const firstImport = /^import\s.*$/m.exec(text)?.[0];
      expect(firstImport, file).toBe('import "../platform/dataDir.ts";');
    }
  });
});
