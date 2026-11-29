import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// A chat's history start (contextStart) is where what the model sees begins.
// Nothing may move it as a side effect of another action (starting a todo,
// opening a chat, restarting): to begin fresh, make a new chat. Only the
// compaction summary the user turns on moves it (shared/harness/runnerReply.ts, shared/harness/compact.ts).
// Every other place that writes the field is listed here with the one value it
// may write: a new chat's 0, or a copy of the stored value.

const SRC = join(__dirname, "..");
const HINT = "don't clear or cut a chat's history; start a new chat instead (only compaction may move contextStart)";

const ALLOWED: Record<string, RegExp> = {
  "runnerReply.ts": /^done\.at,?$/, // compaction
  "compact.ts": /^.*$/, // compaction
  "sessionState.ts": /^(0|s\.contextStart),?$/, // a new chat, and a copy of the open one
  "sessionDefaults.ts": /^typeof s\.contextStart === "number" \? s\.contextStart : 0,?$/, // reading a saved chat
  "sessionTree.ts": /^0,?$/, // a new branch starts whole
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

describe("nothing but compaction moves a chat's history start", () => {
  it("every write of contextStart in src is compaction, a new chat or a copy", () => {
    const bad: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const rel = relative(SRC, file);
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/^\s*\/\//.test(line)) return;
          const write = line.match(/\bcontextStart\s*(?:\+\+|--|[-+*]?=(?!=)|:\s*(.+))/);
          if (!write) return;
          const value = (write[1] ?? "").trim();
          if (/^number[;,]?$/.test(value)) return; // a type declaration or parameter
          const ok = ALLOWED[rel.split("/").pop() ?? ""];
          if (!ok || !ok.test(value)) bad.push(`${rel}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(bad, `${bad.join("; ")}: ${HINT}`).toEqual([]);
  });

  it("Chat.tsx has no clearContext", () => {
    expect(readFileSync(join(SRC, "components/chat/Chat.tsx"), "utf8")).not.toMatch(/\bclearContext\b/);
  });

  it("starting a todo has no boundary in frontend/state/todos.ts", () => {
    expect(readFileSync(join(SRC, "state/todos.ts"), "utf8")).not.toMatch(/\bboundary\b/);
  });
});
