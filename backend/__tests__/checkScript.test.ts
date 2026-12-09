import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The git hooks run `npm run check`, so that script must keep running all three
// checks. This test only reads package.json as text; it starts no program.
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const scripts: Record<string, string> = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts;

describe("npm run check", () => {
  it("exists", () => {
    expect(scripts.check, "package.json has no `check` script; the git hooks run `npm run check`.").toBeTruthy();
  });

  for (const part of ["tsc --noEmit", "vitest run", "test:integration"]) {
    it(`runs ${part}`, () => {
      expect(
        scripts.check ?? "",
        `The \`check\` script no longer runs \`${part}\`. It must run the type check, the unit tests and the integration tests, or a broken main can be committed.`,
      ).toContain(part);
    });
  }
});
