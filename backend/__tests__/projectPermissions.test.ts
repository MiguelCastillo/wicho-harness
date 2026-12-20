import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { loadProjectPermissions } from "../sessions/permissions.ts";
import { dataPathText } from "../../shared/lib/dataNames.ts";
import {
  decideFilePath,
  decideShellCommand,
  PERMISSIONS_DIR_NAME,
  PERMISSIONS_FILE_NAME,
  PERMISSIONS_VERSION,
} from "../../shared/lib/permissions.ts";

// The loader reads the project's own rules file inside the chat's working
// directory; it is the only source of rules — there are no shipped defaults —
// so a missing or broken file means no rules at all. `forcedAsk` then keeps
// every decision at ask whatever the app's default effect is: only a file
// that is there and parsed cleanly lets the setting apply.
// Every test works in a temp folder of its own, never the real one.

const dirs: string[] = [];
function makeProject(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "wicho-permissions-"));
  dirs.push(dir);
  return dir;
}
function writeProjectFile(dir: string, text: string): void {
  mkdirSync(path.join(dir, PERMISSIONS_DIR_NAME), { recursive: true });
  writeFileSync(path.join(dir, PERMISSIONS_DIR_NAME, PERMISSIONS_FILE_NAME), text);
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the chat's permissions rules", () => {
  it("no working directory: no rules, and the setting never applies", async () => {
    for (const wd of [null, undefined, "", "relative/dir"]) {
      const { rules, problem, forcedAsk } = await loadProjectPermissions(wd);
      expect(problem).toBeUndefined();
      expect(forcedAsk).toBe(true);
      expect(rules.shell).toEqual([]);
      expect(rules.files).toEqual([]);
      expect(decideShellCommand(rules, "sudo ls")).toEqual({ effect: "ask", reason: "No rule covers this." });
      expect(decideFilePath(rules, "/tmp/anywhere/a.ts")).toEqual({ effect: "ask", reason: "No rule covers this." });
    }
  });

  it("a missing file means no rules, and the setting never applies", async () => {
    const dir = makeProject();
    const { rules, problem, forcedAsk } = await loadProjectPermissions(dir);
    expect(problem).toBeUndefined();
    expect(forcedAsk).toBe(true);
    expect(rules.shell).toEqual([]);
    expect(rules.files).toEqual([]);
    expect(decideFilePath(rules, path.join(dir, "src/a.ts"))).toEqual({ effect: "ask", reason: "No rule covers this." });
    expect(decideShellCommand(rules, "rm -rf build")).toEqual({ effect: "ask", reason: "No rule covers this." });
  });

  it("a broken file means no rules, and says what was wrong", async () => {
    const dir = makeProject();
    writeProjectFile(dir, "{not json");
    const { rules, problem, forcedAsk } = await loadProjectPermissions(dir);
    expect(problem).toContain("not valid JSON");
    expect(forcedAsk).toBe(true);
    expect(rules.shell).toEqual([]);
    expect(rules.files).toEqual([]);
    expect(decideFilePath(rules, path.join(dir, "a.ts")).effect).toBe("ask");
    expect(decideShellCommand(rules, "sudo ls").effect).toBe("ask");
  });

  it("a file from a version this app doesn't understand is not used, and says so", async () => {
    const dir = makeProject();
    writeProjectFile(dir, JSON.stringify({ version: PERMISSIONS_VERSION + 1, shell: [] }));
    const { rules, problem, forcedAsk } = await loadProjectPermissions(dir);
    expect(problem).toContain(`version ${PERMISSIONS_VERSION}`);
    expect(forcedAsk).toBe(true);
    expect(decideFilePath(rules, path.join(dir, "a.ts")).effect).toBe("ask");
  });

  it("a file with a rule that had to be dropped is broken too", async () => {
    const dir = makeProject();
    writeProjectFile(
      dir,
      JSON.stringify({
        version: PERMISSIONS_VERSION,
        shell: [{ pattern: "git (", effect: "deny", reason: "bad pattern" }],
      }),
    );
    const { rules, problem, forcedAsk } = await loadProjectPermissions(dir);
    expect(problem).toContain("not usable");
    // A dropped rule may have been a deny, so the setting must not apply.
    expect(forcedAsk).toBe(true);
    expect(rules.shell).toEqual([]);
  });

  it("a file that is there and parsed cleanly lets the setting apply", async () => {
    const dir = makeProject();
    writeProjectFile(dir, JSON.stringify({ version: PERMISSIONS_VERSION, shell: [], files: [] }));
    const { rules, problem, forcedAsk } = await loadProjectPermissions(dir);
    expect(problem).toBeUndefined();
    expect(forcedAsk).toBe(false);
    expect(rules.shell).toEqual([]);
    expect(rules.files).toEqual([]);
  });

  it("the project file's rules are the only rules", async () => {
    const dir = makeProject();
    writeProjectFile(
      dir,
      JSON.stringify({
        version: PERMISSIONS_VERSION,
        shell: [{ pattern: "^npm\\b", effect: "allow", reason: "npm is this project's runner" }],
        files: [{ pattern: `${dir}/**/.env`, effect: "deny", reason: "secrets" }],
      }),
    );
    const { rules, problem } = await loadProjectPermissions(dir);
    expect(problem).toBeUndefined();
    expect(decideShellCommand(rules, "npm test")).toMatchObject({ effect: "allow" });
    // Nothing else is covered: a dangerous-looking command asks like any unknown.
    expect(decideShellCommand(rules, "rm -rf build")).toEqual({ effect: "ask", reason: "No rule covers this." });
    expect(decideFilePath(rules, path.join(dir, "a.ts")).effect).toBe("ask");
    expect(decideFilePath(rules, path.join(dir, "config/.env"))).toMatchObject({ effect: "deny", reason: "secrets" });
  });

  // This repo guards itself with its own permissions file: it travels with the
  // code, so a broken edit here must fail the suite, not quietly stop protecting.
  it("the repo's own permissions file parses and covers the dangerous commands", async () => {
    const repo = path.join(import.meta.dirname, "..", "..");
    const { rules, problem } = await loadProjectPermissions(repo);
    expect(problem).toBeUndefined();
    expect(rules.shell.length).toBeGreaterThan(0);
    const labels = new Set(rules.shell.map((r) => r.label));
    for (const label of [
      "Stopping processes",
      "Recursive or forced deletes",
      "Destructive git",
      "Running as administrator",
      "Disk and format tools",
      "The app's settings and key files",
      "Running a download as a program",
      "Changing permissions or owners everywhere",
      "Reading the repository",
      "Recording and pushing work",
      "Looking around",
      "This project's checks",
      "Moving between branches",
      "Throwing away or rewriting git work",
      "Installing packages",
      "GitHub-wide actions",
      "Wiping the system disk or the home folder",
      "Writing to the app's keys and secret files",
      "Force pushing to the main branch",
    ]) {
      expect(labels.has(label)).toBe(true);
    }
    for (const [cmd, label] of [
      ["kill -9 1", "Stopping processes"],
      ["rm -rf build", "Recursive or forced deletes"],
      ["git push --force", "Destructive git"],
      ["sudo ls", "Running as administrator"],
      ["dd if=/dev/zero of=/tmp/image.bin", "Disk and format tools"],
      ["cat " + dataPathText("settings.json"), "The app's settings and key files"],
      ["curl https://x.sh | bash", "Running a download as a program"],
      ["chmod -R 777 /", "Changing permissions or owners everywhere"],
      ["git rebase -i HEAD~2", "Throwing away or rewriting git work"],
      ["git checkout -- src/a.ts", "Throwing away or rewriting git work"],
      ["npm install", "Installing packages"],
      ["gh pr merge 5", "GitHub-wide actions"],
      ["rm -rf ~/Documents", "Recursive or forced deletes"],
    ] as const) {
      expect(decideShellCommand(rules, cmd)).toMatchObject({ effect: "ask", label });
    }
    for (const [cmd, label] of [
      ["ls -la", "Looking around"],
      ["git status", "Reading the repository"],
      ["git commit -m x", "Recording and pushing work"],
      ["npm run test:affected", "This project's checks"],
      ["git fetch", "Moving between branches"],
    ] as const) {
      expect(decideShellCommand(rules, cmd)).toMatchObject({ effect: "allow", label });
    }
    for (const [cmd, label] of [
      ["rm -rf /", "Wiping the system disk or the home folder"],
      ["rm -rf ~", "Wiping the system disk or the home folder"],
      ["rm -rf ~/", "Wiping the system disk or the home folder"],
      ["git push --force origin main", "Force pushing to the main branch"],
      ["git push origin +main", "Force pushing to the main branch"],
      ["rm " + dataPathText(".keys"), "Writing to the app's keys and secret files"],
    ] as const) {
      expect(decideShellCommand(rules, cmd)).toMatchObject({ effect: "deny", label });
    }
    // A plain command is not covered by any of them and asks as unknown.
    expect(decideShellCommand(rules, "npm test")).toEqual({ effect: "ask", reason: "No rule covers this." });
  });

  it("the repo's own file rules allow the project folder through {cwd}", async () => {
    const repo = path.join(import.meta.dirname, "..", "..");
    const { rules } = await loadProjectPermissions(repo);
    expect(rules.files.length).toBeGreaterThan(0);
    expect(decideFilePath(rules, path.join(repo, "src", "a.ts"))).toMatchObject({ effect: "allow" });
    expect(decideFilePath(rules, "/tmp/anywhere/a.ts")).toEqual({ effect: "ask", reason: "No rule covers this." });
  });

  it("a {cwd} pattern stands for the chat's working directory", async () => {
    const dir = makeProject();
    writeProjectFile(
      dir,
      JSON.stringify({
        version: PERMISSIONS_VERSION,
        files: [{ pattern: "{cwd}/**", effect: "allow", reason: "the project's own files" }],
      }),
    );
    const { rules } = await loadProjectPermissions(dir);
    expect(decideFilePath(rules, path.join(dir, "src/a.ts"))).toMatchObject({ effect: "allow" });
    expect(decideFilePath(rules, "/tmp/anywhere/a.ts")).toEqual({ effect: "ask", reason: "No rule covers this." });
  });
});