import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, dirname, sep } from "node:path";
import { describe, expect, it } from "vitest";

// The three top-level folders have one import rule:
//   frontend never imports backend, backend never imports frontend,
//   shared imports neither, and frontend and backend may import shared.
// Tests are included: a test in one layer may not reach into another either.
// scripts/ stays outside the layers and may import shared only.

const ROOT = join(__dirname, "..", "..");
const LAYERS = ["frontend", "backend", "shared"] as const;
type Layer = (typeof LAYERS)[number];
const FORBIDDEN: Record<Layer, Layer[]> = {
  frontend: ["backend"],
  backend: ["frontend"],
  shared: ["frontend", "backend"],
};

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "genfiles") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...files(path));
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

// Every relative module name in: import/export ... from "x", import "x",
// import("x"), require("x"), and vi.mock / vi.importActual("x").
export function relativeSpecifiers(text: string): string[] {
  const out: string[] = [];
  const re = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bvi\.(?:mock|doMock|importActual|importMock)\s*\(\s*)["'](\.{1,2}\/[^"']*|\.{1,2})["']/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1]);
  return out;
}

function layerOf(path: string): string {
  return relative(ROOT, path).split(sep)[0];
}

function violations(roots: string[], forbidden: (from: string) => string[]): string[] {
  const bad: string[] = [];
  for (const file of roots.flatMap((r) => files(join(ROOT, r)))) {
    const from = layerOf(file);
    for (const spec of relativeSpecifiers(readFileSync(file, "utf8"))) {
      const target = layerOf(resolve(dirname(file), spec));
      if (forbidden(from).includes(target)) {
        bad.push(`${relative(ROOT, file)} imports ${spec} (${from} must not import ${target}; move the shared piece into shared/)`);
      }
    }
  }
  return bad;
}

describe("the layers only import downward", () => {
  it("frontend, backend and shared follow the import rule", () => {
    expect(violations([...LAYERS], (from) => FORBIDDEN[from as Layer] ?? [])).toEqual([]);
  });

  it("scripts import only shared (and themselves)", () => {
    expect(violations(["scripts"], () => ["frontend", "backend"])).toEqual([]);
  });

  it("the import finder sees the usual shapes", () => {
    const text = [
      `import a from "../x";`,
      `export { b } from './y';`,
      `import "./side";`,
      `const m = await import("../../z.ts");`,
      `vi.mock("../w", () => ({}));`,
      `import c from "pkg";`,
    ].join("\n");
    expect(relativeSpecifiers(text)).toEqual(["../x", "./y", "./side", "../../z.ts", "../w"]);
  });
});
