import { accessSync, constants, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The tracked git hooks keep main green (AGENTS.md, "Working here"). This test
// only reads files; the real behaviour is in the integration tests.
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const scripts: Record<string, string> = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts;

describe("git hooks", () => {
  for (const hook of ["pre-commit", "pre-push"]) {
    const path = join(root, ".githooks", hook);

    it(`${hook} exists and is executable`, () => {
      expect(() => accessSync(path, constants.X_OK), `.githooks/${hook} is missing or not executable (chmod +x).`).not.toThrow();
    });

    it(`${hook} runs the checks`, () => {
      expect(readFileSync(path, "utf8"), `.githooks/${hook} must call \`npm run check\` (or \`check:quick\`).`).toMatch(
        /npm run check(:quick)?\b/,
      );
    });

    it(`${hook} starts with a shell line`, () => {
      expect(readFileSync(path, "utf8").startsWith("#!/bin/sh\n")).toBe(true);
    });
  }

  it("pre-commit only checks on main", () => {
    expect(readFileSync(join(root, ".githooks", "pre-commit"), "utf8")).toContain('[ "$branch" = "main" ] || exit 0');
  });

  for (const name of ["hooks:install", "prepare"]) {
    it(`package.json has ${name}, which runs the installer`, () => {
      expect(scripts[name], `package.json has no \`${name}\` script; git hooks would never be switched on.`).toContain("scripts/installHooks.ts");
    });
  }
});
