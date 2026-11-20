import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// The app is called Tapirino. Its older name survives only in storage names
// (data folder, config folder, browser storage keys), kept so existing chats,
// keys, rules and settings are not orphaned. Those are removed from each line
// before looking for the old name.

const ROOT = join(__dirname, "..", "..");
const HINT =
  "use 'Tapirino' for the app's name. Storage names (llama-mui: keys, .llama-mui, .config/llama-mui) are kept on purpose; see docs/guide.md, 'Names kept from before the rename'";

const STORAGE = [/llama-mui:/g, /\.llama-mui/g, /\.config\/llama-mui/g];
const OLD_NAME = /llama[- ]mui/i;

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
  it("is Tapirino everywhere a person reads it", () => {
    const files = [join(ROOT, "index.html"), ...pageFiles(join(ROOT, "src"))];
    const found: string[] = [];
    for (const file of files) {
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          const rest = STORAGE.reduce((l, re) => l.replace(re, ""), line);
          if (OLD_NAME.test(rest)) found.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(found, `${HINT}\n${found.join("\n")}`).toEqual([]);
  });
});
