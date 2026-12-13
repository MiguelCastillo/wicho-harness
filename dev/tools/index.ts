// Repo-only tools for working on wicho itself, added to the registry through
// the "dev" tool source (backend/tools/toolSources.ts). This folder must never
// be shipped: when wicho is packaged, leave dev/ out of the package, and an
// install without it simply has none of these tools.
//
// Throw the kit's errors (and call its requireApproval), not ones imported
// from backend/tools/toolkit.ts: the dev server may load this folder as a
// second copy of the app's modules, and the registry knows them by class.
// Type-only imports from the app are fine.

import type { ToolSpec } from "../../backend/tools/toolkit.ts";
import type { ToolKit } from "../../backend/tools/toolSources.ts";
import { restartTool } from "./restart.ts";

export function tools(kit: ToolKit): ToolSpec[] {
  return [restartTool(kit)];
}
