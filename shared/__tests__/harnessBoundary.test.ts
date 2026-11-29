import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, dirname, sep } from "node:path";
import { describe, expect, it } from "vitest";

// The harness (shared/harness) is a standalone, swappable folder.
//   Inside: it imports only itself and shared/types. What it needs from the
//   app (call the model, run a tool, read/save messages...) arrives as the
//   host object (host.ts), never as an import.
//   Tests inside the folder are exempt: they build a fake host and mock the
//   model call, so they may reach outside.
//   Outside: everything reaches it through shared/harness/index.ts only.

const ROOT = join(__dirname, "..", "..");
const HARNESS = join(ROOT, "shared", "harness");
const TYPES = join(ROOT, "shared", "types");
const ENTRY = join(HARNESS, "index.ts");

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "genfiles" || name === ".git") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...files(path));
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

const inside = (path: string, dir: string) => path === dir || path.startsWith(dir + sep);
const isTest = (path: string) => path.split(sep).includes("__tests__");
const stripExt = (p: string) => p.replace(/\.(ts|tsx|mts|js|mjs)$/, "");

// Same finder as layerImports.test.ts (importing that file would re-run its tests).
function relativeSpecifiers(text: string): string[] {
  const out: string[] = [];
  const re = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bvi\.(?:mock|doMock|importActual|importMock)\s*\(\s*)["'](\.{1,2}\/[^"']*|\.{1,2})["']/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1]);
  return out;
}

function harnessImportsOutside(): string[] {
  const bad: string[] = [];
  for (const file of files(HARNESS).filter((f) => !isTest(f))) {
    for (const spec of relativeSpecifiers(readFileSync(file, "utf8"))) {
      const target = resolve(dirname(file), spec);
      if (!inside(target, HARNESS) && !inside(target, TYPES)) {
        bad.push(`${relative(ROOT, file)} imports ${spec}: the harness may import only shared/harness and shared/types; pass it in through the host object`);
      }
    }
  }
  return bad;
}

function deepHarnessImports(): string[] {
  const bad: string[] = [];
  const roots = ["frontend", "backend", "shared", "scripts"].map((r) => join(ROOT, r));
  for (const file of roots.filter((r) => { try { return statSync(r).isDirectory(); } catch { return false; } }).flatMap(files)) {
    if (inside(file, HARNESS)) continue;
    for (const spec of relativeSpecifiers(readFileSync(file, "utf8"))) {
      const target = resolve(dirname(file), spec);
      if (!inside(target, HARNESS)) continue;
      const entry = stripExt(target) === stripExt(ENTRY) || target === HARNESS;
      if (!entry) bad.push(`${relative(ROOT, file)} imports ${spec}: outside code must import shared/harness/index.ts only`);
    }
  }
  return bad;
}

describe("the harness is a standalone folder", () => {
  it("nothing in shared/harness imports outside shared/harness and shared/types", () => {
    expect(harnessImportsOutside()).toEqual([]);
  });

  it("nothing outside shared/harness imports a harness file other than index.ts", () => {
    expect(deepHarnessImports()).toEqual([]);
  });

  it("the check can tell tests from code", () => {
    expect(isTest(join(HARNESS, "__tests__", "a.test.ts"))).toBe(true);
    expect(isTest(join(HARNESS, "a.ts"))).toBe(false);
  });
});
