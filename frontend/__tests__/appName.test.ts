import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// The app is called wicho (lowercase). Its older names, Tapirino and
// llama-mui, must not appear in anything a person reads on the page. The old
// names live only in the code that carries old data over (storageNames.ts, the
// server's data folder move), which isn't a page file.

const ROOT = join(__dirname, "..", "..");
const HINT = "use 'wicho' for the app's name; the old names Tapirino and llama-mui are only for moving old data";

const OLD_NAME = /llama[- ]mui|tapirino/i;

function pageFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") out.push(...pageFiles(full));
    } else if (entry.name.endsWith(".tsx")) out.push(full);
  }
  return out;
}

describe("the app's name", () => {
  it("is wicho everywhere a person reads it", () => {
    const files = [join(ROOT, "index.html"), ...pageFiles(join(ROOT, "frontend"))];
    const found: string[] = [];
    for (const file of files) {
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (OLD_NAME.test(line)) found.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(found, `${HINT}\n${found.join("\n")}`).toEqual([]);
  });

  it("is wicho in the page title and package", () => {
    expect(readFileSync(join(ROOT, "index.html"), "utf8")).toContain("<title>wicho</title>");
    expect(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).name).toBe("wicho");
  });
});
