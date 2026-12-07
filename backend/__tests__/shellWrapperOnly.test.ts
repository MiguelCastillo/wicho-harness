// Guard: app code starts a shell only through backend/io/shell.ts (runShell,
// execShell, readShellLoginEnv), the one place tests can swap for a fake. A
// file outside backend/io/ that starts a shell itself fails here.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SERVER = path.resolve(__dirname, "..");

// Production source files in backend/ outside io/ (tests excluded), as [name, text].
function sources(): [string, string][] {
  const out: [string, string][] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(SERVER, full);
      if (entry.isDirectory()) {
        if (rel !== "io") walk(full);
      } else if (/\.tsx?$/.test(entry.name)) out.push([rel, fs.readFileSync(full, "utf8")]);
    }
  };
  walk(SERVER);
  return out;
}

// A call that starts a program whose name is a shell: "sh", "zsh", "bash" (with
// or without /bin/), the user's SHELL, or a variable called shell.
const STARTS_SHELL =
  /\b(execFile|execFileSync|spawn|spawnSync|exec|execSync)\(\s*(["'`](\/bin\/|\/usr\/bin\/)?(sh|zsh|bash)["'`]|process\.env\.SHELL\b|SHELL\b|shell\b)/;
// node's own shell option, which starts a shell for any program.
const SHELL_OPTION = /\bshell:\s*true\b/;

export function startsShell(text: string): boolean {
  const code = text.replace(/\/\/.*$/gm, "");
  return STARTS_SHELL.test(code) || SHELL_OPTION.test(code);
}

describe("shells go through the one wrapper", () => {
  it("has no file outside backend/io/ start a shell itself", () => {
    const offenders = sources()
      .filter(([, text]) => startsShell(text))
      .map(([file]) => file);
    expect(
      offenders,
      `These files start a shell themselves, so tests can't fake it: ${offenders.join(", ")}. ` +
        `Use runShell, execShell or readShellLoginEnv from backend/io/shell.ts with a \`why\`.`,
    ).toEqual([]);
  });

  it("catches each kind of call (the rule itself works)", () => {
    expect(startsShell('await execFile("sh", ["-c", "ls"], {}, { why: "x" });')).toBe(true);
    expect(startsShell("spawn('/bin/zsh', ['-lc', 'env -0'])")).toBe(true);
    expect(startsShell("execFileSync(\n  `bash`, [])")).toBe(true);
    expect(startsShell("spawn(SHELL, ['-c', command], {}, { why })")).toBe(true);
    expect(startsShell("spawn(process.env.SHELL!, [])")).toBe(true);
    expect(startsShell("const child = spawn(\n  shell,\n  ['-lc', 'env -0'])")).toBe(true);
    expect(startsShell('execFile("node", [], { shell: true })')).toBe(true);
    expect(startsShell('await execFile("node", ["-v"]);')).toBe(false);
    expect(startsShell("await exec(command, cwd, ctx.signal);")).toBe(false);
    expect(startsShell('// execFile("sh") used to be here')).toBe(false);
    expect(startsShell('await execShell({ shell: "sh", command, cwd, timeout: 1, why: "x" });')).toBe(false);
  });
});
