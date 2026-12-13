// GET /api/update-check: whether this server needs a restart to pick up
// frontend changes, and which build is on disk. The server decides it
// (AGENTS.md: the server decides):
// the answer is the freshness check in backend/sessions/buildFreshness.ts —
// a file of the built client written after this process started means the
// running server still serves the page it started with. Alongside it,
// `bundle` names the built page's main script (its hashed filename, read
// from the built index.html on disk, null when this server does not serve
// the built page or there is no build), so a page can tell which build it
// loaded. The page only draws
// what this says (and what the `update` event says); it never works the
// answer out from file times or anything else it knows.
//
// Acting on it is the restart manager's job (the manager's POST /restart on
// its own port); this route only answers, it never restarts anything.

import { HttpError, type Route, sendJson } from "./http.ts";
import { statusOf, distFolder } from "../sessions/buildFreshness.ts";

export async function updateRoutes({ res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "update-check" || parts.length !== 1) return false;
  if (method !== "GET") throw new HttpError(405, "The update check is read with GET");
  // No folder named by the server (a test server, or before the first check):
  // "no update", never a guess and never an error.
  const folder = distFolder();
  const status = folder ? await statusOf(folder).catch(() => ({ updateAvailable: false, builtAt: 0, bundle: null })) : { updateAvailable: false, builtAt: 0, bundle: null };
  sendJson(res, 200, status);
  return true;
}