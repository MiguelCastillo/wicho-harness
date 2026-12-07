// Guard: only backend/io/browser.ts loads puppeteer-core, so starting Chrome
// has one place tests can swap for a fake (setBrowserRunner). Any other file
// in backend/, shared/, frontend/ or scripts/ that imports it fails here,
// tests included, since a test that loads puppeteer itself starts a browser.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const ALLOWED = "backend/io/browser.ts";
const SELF = path.relative(ROOT, __filename);

// Source files under the app's folders, as [path from the repo root, text].
function sources(): [string, string][] {
  const out: [string, string][] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(m?[jt]sx?)$/.test(entry.name)) out.push([path.relative(ROOT, full), fs.readFileSync(full, "utf8")]);
    }
  };
  for (const dir of ["backend", "shared", "frontend", "scripts"]) walk(path.join(ROOT, dir));
  return out;
}

// A static import, a dynamic import, a require or a vi.mock of puppeteer or
// puppeteer-core (or one of its subpaths).
const LOADS_PUPPETEER = /(\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bmock\s*\(\s*|\bimport\s+)["'`]puppeteer(-core)?(\/[^"'`]*)?["'`]/;

export function loadsPuppeteer(text: string): boolean {
  return LOADS_PUPPETEER.test(text.replace(/\/\/.*$/gm, ""));
}

describe("Chrome starts through the one wrapper", () => {
  it("has no file but backend/io/browser.ts load puppeteer-core", () => {
    const offenders = sources()
      .filter(([file, text]) => file !== ALLOWED && file !== SELF && loadsPuppeteer(text))
      .map(([file]) => file);
    expect(
      offenders,
      `These files load puppeteer themselves, so tests can't fake the browser: ${offenders.join(", ")}. ` +
        `Use visitPage from backend/io/browser.ts with a \`why\`; tests swap it with setBrowserRunner.`,
    ).toEqual([]);
  });

  it("still finds the real one in backend/io/browser.ts (the scan works)", () => {
    const found = sources().filter(([, text]) => loadsPuppeteer(text)).map(([file]) => file);
    expect(found).toContain(ALLOWED);
  });

  it("catches each kind of load (the rule itself works)", () => {
    expect(loadsPuppeteer('import puppeteer from "puppeteer-core";')).toBe(true);
    expect(loadsPuppeteer("const p = (await import('puppeteer-core')).default;")).toBe(true);
    expect(loadsPuppeteer('const p = require("puppeteer");')).toBe(true);
    expect(loadsPuppeteer('import type { Browser } from "puppeteer-core/lib/types";')).toBe(true);
    expect(loadsPuppeteer('vi.mock("puppeteer-core", () => ({}));')).toBe(true);
    expect(loadsPuppeteer('import "puppeteer-core";')).toBe(true);
    expect(loadsPuppeteer('// import puppeteer from "puppeteer-core";')).toBe(false);
    expect(loadsPuppeteer('const name = "puppeteer-core is the browser driver";')).toBe(false);
    expect(loadsPuppeteer('import { visitPage } from "../io/browser.ts";')).toBe(false);
  });
});
