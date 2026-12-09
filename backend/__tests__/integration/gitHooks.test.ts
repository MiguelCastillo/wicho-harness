import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { useRealPrograms } from "../support/noRealPrograms.ts";

// The tracked hooks in .githooks, run by the real git in a temp repo whose
// `check` script passes or fails on demand. The repo's own checks are never run
// here: the temp repo's package.json stands in for them. The installer is the
// real one, copied in so it points git at the temp repo.
useRealPrograms();

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

// Git sets these while a hook runs; a test started from a hook must not inherit them.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));

function run(cwd: string, program: string, args: string[]) {
  const done = spawnSync(program, args, { cwd, env, encoding: "utf8", timeout: 20_000 });
  return { status: done.status, out: `${done.stdout}${done.stderr}` };
}

const git = (cwd: string, ...args: string[]) =>
  run(cwd, "git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args]);

// Sets whether the temp repo's `check` script passes.
function setCheck(repo: string, passes: boolean) {
  writeFileSync(path.join(repo, "check.sh"), `echo "CHECK-RAN"\nexit ${passes ? 0 : 1}\n`);
}

// A repo on main with one commit made before the hooks are switched on, a bare
// remote called origin, and the hooks installed by the real installer.
function makeRepo() {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "wicho-hooks-")));
  const repo = path.join(base, "repo");
  const remote = path.join(base, "remote.git");
  mkdirSync(path.join(repo, ".githooks"), { recursive: true });
  mkdirSync(path.join(repo, "scripts"));
  for (const file of readdirSync(path.join(root, ".githooks"))) {
    copyFileSync(path.join(root, ".githooks", file), path.join(repo, ".githooks", file));
    chmodSync(path.join(repo, ".githooks", file), 0o755);
  }
  copyFileSync(path.join(root, "scripts", "installHooks.ts"), path.join(repo, "scripts", "installHooks.ts"));
  writeFileSync(
    path.join(repo, "package.json"),
    JSON.stringify({ name: "hooks-test", private: true, type: "module", scripts: { check: "sh ./check.sh" } }),
  );
  setCheck(repo, true);
  expect(git(repo, "init", "-q", "-b", "main").status).toBe(0);
  expect(git(base, "init", "-q", "--bare", "-b", "main", remote).status).toBe(0);
  expect(git(repo, "remote", "add", "origin", remote).status).toBe(0);
  git(repo, "add", ".");
  expect(git(repo, "commit", "-q", "-m", "init").status).toBe(0);
  const installed = run(repo, "node", ["scripts/installHooks.ts"]);
  expect(installed.status, installed.out).toBe(0);
  expect(git(repo, "config", "core.hooksPath").out.trim()).toBe(".githooks");
  return repo;
}

// A change to commit, so each commit has something in it.
let counter = 0;
function change(repo: string) {
  writeFileSync(path.join(repo, "work.txt"), `change ${++counter}\n`);
  git(repo, "add", "work.txt");
}

describe("git hooks (real git)", () => {
  it("the installer points git at .githooks and never fails outside a repo", () => {
    const repo = makeRepo();
    expect(git(repo, "config", "--local", "core.hooksPath").out.trim()).toBe(".githooks");
    const loose = realpathSync(mkdtempSync(path.join(tmpdir(), "wicho-nogit-")));
    mkdirSync(path.join(loose, "scripts"));
    copyFileSync(path.join(root, "scripts", "installHooks.ts"), path.join(loose, "scripts", "installHooks.ts"));
    // Git finds no repo above a temp folder, so the config call fails and the installer must still exit 0.
    const out = run(loose, "node", ["scripts/installHooks.ts"]);
    expect(out.status).toBe(0);
  });

  it("refuses a commit on main when the checks fail, and says why", () => {
    const repo = makeRepo();
    setCheck(repo, false);
    change(repo);
    const commit = git(repo, "commit", "-q", "-m", "broken");
    expect(commit.status).not.toBe(0);
    expect(commit.out).toContain("CHECK-RAN");
    expect(commit.out).toContain("The commit was refused");
    expect(commit.out).toContain("Main must stay green");
    expect(commit.out).toContain("--no-verify");
    expect(git(repo, "log", "--oneline").out.trim().split("\n")).toHaveLength(1);
  });

  it("lets the same commit through on another branch without running the checks", () => {
    const repo = makeRepo();
    setCheck(repo, false);
    expect(git(repo, "checkout", "-q", "-b", "feature").status).toBe(0);
    change(repo);
    const commit = git(repo, "commit", "-q", "-m", "on a branch");
    expect(commit.status, commit.out).toBe(0);
    expect(commit.out).not.toContain("CHECK-RAN");
  });

  it("accepts a commit on main when the checks pass", () => {
    const repo = makeRepo();
    change(repo);
    const commit = git(repo, "commit", "-q", "-m", "good");
    expect(commit.status, commit.out).toBe(0);
    expect(commit.out).toContain("CHECK-RAN");
  });

  it("lets git's own --no-verify skip the hook on main", () => {
    const repo = makeRepo();
    setCheck(repo, false);
    change(repo);
    const commit = git(repo, "commit", "-q", "--no-verify", "-m", "skipped");
    expect(commit.status, commit.out).toBe(0);
    expect(commit.out).not.toContain("CHECK-RAN");
  });

  it("refuses a push when the checks fail, on main and on another branch", () => {
    const repo = makeRepo();
    setCheck(repo, false);
    const onMain = git(repo, "push", "-q", "origin", "main");
    expect(onMain.status).not.toBe(0);
    expect(onMain.out).toContain("CHECK-RAN");
    expect(onMain.out).toContain("The push was refused");
    expect(git(repo, "checkout", "-q", "-b", "feature").status).toBe(0);
    const onBranch = git(repo, "push", "-q", "origin", "feature");
    expect(onBranch.status).not.toBe(0);
    expect(onBranch.out).toContain("The push was refused");
    expect(git(repo, "ls-remote", "origin").out.trim()).toBe("");
  });

  it("accepts a push when the checks pass, and --no-verify skips them", () => {
    const repo = makeRepo();
    const pushed = git(repo, "push", "-q", "origin", "main");
    expect(pushed.status, pushed.out).toBe(0);
    expect(pushed.out).toContain("CHECK-RAN");
    setCheck(repo, false);
    expect(git(repo, "checkout", "-q", "-b", "feature").status).toBe(0);
    const skipped = git(repo, "push", "-q", "--no-verify", "origin", "feature");
    expect(skipped.status, skipped.out).toBe(0);
    expect(git(repo, "ls-remote", "origin").out).toContain("refs/heads/feature");
  });
});
