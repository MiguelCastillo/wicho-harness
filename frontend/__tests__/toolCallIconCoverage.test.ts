import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import { describe, expect, it } from "vitest";
import { toolCallIcon } from "../lib/toolCallIcon";

// Every tool the server registers has its own icon on its call row; the wrench
// is only for a name the page doesn't know (an old chat, a tool from elsewhere).
// The server's tools are read as text from each `definition: fn(<name>, …)`, so
// a new tool fails here until it picks an icon in frontend/lib/toolCallIcon.tsx.

const ROOT = join(__dirname, "..", "..");
const HINT = "give each one an icon in frontend/lib/toolCallIcon.tsx";

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...tsFiles(path));
    else if (name.endsWith(".ts")) out.push(path);
  }
  return out;
}

const sources = [...tsFiles(join(ROOT, "backend")), ...tsFiles(join(ROOT, "shared"))].map((path) => ({
  path,
  text: readFileSync(path, "utf8"),
}));

// The first argument of each tool definition, as written.
function definitionNameArgs(text: string): string[] {
  return [...text.matchAll(/definition:\s*fn\(\s*([^,]+?)\s*,/g)].map((m) => m[1]);
}

// Turns a written argument into tool names: a string literal, a named constant
// (`const NAME = "…"` somewhere in backend/ or shared/), or the reply-note
// kinds' `kind.tool` (each `tool: "…"` row of their table). Anything else is
// undefined, so the test fails rather than skip a tool it can't read.
function resolve(arg: string): string[] | undefined {
  const literal = arg.match(/^["'`]([a-z_]+)["'`]$/);
  if (literal) return [literal[1]];
  if (arg === "kind.tool") {
    const table = sources.find((s) => s.path.endsWith(join("shared", "harness", "replyNoteKinds.ts")));
    const names = [...(table?.text ?? "").matchAll(/^\s*tool:\s*"([a-z_]+)"/gm)].map((m) => m[1]);
    return names.length ? names : undefined;
  }
  if (/^[A-Z_]+$/.test(arg)) {
    const re = new RegExp(`const ${arg}\\s*=\\s*"([a-z_]+)"`);
    for (const s of sources) {
      const m = s.text.match(re);
      if (m) return [m[1]];
    }
  }
  return undefined;
}

describe("every server tool has its own icon", () => {
  it("the reader finds the name a definition is written with", () => {
    expect(definitionNameArgs(`definition: fn("read_file", "Read.", {})`)).toEqual([`"read_file"`]);
    expect(definitionNameArgs(`definition: fn(\n    PLAN_TOOL,\n    "Plan." + "x",`)).toEqual(["PLAN_TOOL"]);
    expect(resolve("PLAN_TOOL")).toEqual(["create_plan"]);
    expect(resolve("kind.tool")).toEqual(["add_idea", "add_action_item"]);
    expect(resolve("someCall()")).toBeUndefined();
  });

  it("no registered tool falls back to the wrench", () => {
    const names = new Set<string>();
    const unread: string[] = [];
    for (const s of sources) {
      for (const arg of definitionNameArgs(s.text)) {
        const found = resolve(arg);
        if (found) found.forEach((n) => names.add(n));
        else unread.push(`${relative(ROOT, s.path)}: ${arg}`);
      }
    }
    expect(unread, `can't read these tool names; teach resolve() the new shape: ${unread.join(", ")}`).toEqual([]);
    // A broken reader would find nothing and pass, so check it sees known tools.
    expect([...names]).toEqual(expect.arrayContaining(["read_file", "run_command", "create_plan", "read_thinking"]));
    const wrench = [...names].filter((n) => toolCallIcon(n) === BuildOutlinedIcon).sort();
    expect(wrench, `${wrench.join(", ")}: ${HINT}`).toEqual([]);
  });
});
