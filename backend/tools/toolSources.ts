// Extra tool sources: tools that live outside backend/tools/ and are added to
// the registry (tools.ts) when their folder is there. This is the one
// attachment point for tools that aren't built in; a full plugin system would
// grow from here (more sources, a manifest), not replace it.
//
// A source is a folder in wicho's own install location, never a chat's working
// folder: what a chat has open must never add tools. Its entry is index.ts,
// which exports `tools(kit)` returning tool specs. A missing folder or entry is
// skipped quietly (a future npm install has no dev/ folder); a module that
// fails to load is skipped with a line in the server log. Anything else the
// module exports is ignored, and so is an entry in its list that isn't a
// usable tool: no name, a name the definition doesn't share, no run or effect,
// a group Settings doesn't have, or a name already taken (built-ins win).

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AccessNeeded, ApprovalNeeded, LocateNeeded, ToolError, type ToolSpec, requireApproval } from "./toolkit.ts";

export interface ToolSource {
  // For the server log only.
  name: string;
  // The folder holding index.ts.
  dir: string;
}

// What the registry hands a source. The dev server can load a source as a
// second copy of the app's modules, and the registry knows a question for the
// user (approval, access, location) or a tool error by its class: a source
// throws these, from here, not from its own import of toolkit.ts.
// `planRunning`: whether the chat a call comes from (its id, maybe with a
// ":check"-style suffix) has a plan running in this server, for a tool that
// belongs to the chat alone (the restart tool). Read from the runners, which
// a second copy wouldn't share; loaded late, since the runners import the
// registry that imports this file.
export const TOOL_KIT = {
  ToolError,
  ApprovalNeeded,
  AccessNeeded,
  LocateNeeded,
  requireApproval,
  planRunning: async (chatId: string): Promise<boolean> =>
    (await import("../sessions/runners.ts")).runKindOf(chatId.split(":")[0]) === "plan",
};
export type ToolKit = typeof TOOL_KIT;

// wicho's own install location: the folder above backend/.
const installDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const TOOL_SOURCES: ToolSource[] = [
  // Repo-only tools for working on wicho itself (the restart tool). dev/ must
  // never be shipped: when wicho is packaged, leave it out of the package.
  { name: "dev", dir: path.join(installDir, "dev", "tools") },
];

// What a spec must not clash with: the names already in the registry and the
// groups Settings shows.
export interface Taken {
  names: Iterable<string>;
  groups: Iterable<string>;
}

const usable = (t: any, names: Set<string>, groups: Set<string>): t is ToolSpec =>
  t !== null &&
  typeof t === "object" &&
  typeof t.name === "string" &&
  t.name !== "" &&
  t.definition?.function?.name === t.name &&
  typeof t.run === "function" &&
  t.effect !== undefined &&
  groups.has(t.group) &&
  !names.has(t.name);

// The usable tools of every source that is present, in list order.
export async function loadToolSources(sources: ToolSource[], taken: Taken, kit: ToolKit = TOOL_KIT): Promise<ToolSpec[]> {
  const names = new Set(taken.names);
  const groups = new Set(taken.groups);
  const out: ToolSpec[] = [];
  for (const source of sources) {
    const entry = path.join(source.dir, "index.ts");
    if (!existsSync(entry)) continue;
    let listed: unknown;
    try {
      // Left for Node to load at run time: the folder may not exist.
      const mod = await import(/* @vite-ignore */ pathToFileURL(entry).href);
      listed = typeof mod.tools === "function" ? await mod.tools(kit) : [];
    } catch (e: any) {
      console.error(`Tool source ${source.name} didn't load, so its tools are left out: ${e?.message ?? e}`);
      continue;
    }
    for (const t of Array.isArray(listed) ? listed : []) {
      if (!usable(t, names, groups)) continue;
      names.add(t.name);
      out.push(t);
    }
  }
  return out;
}
