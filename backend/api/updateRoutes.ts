// GET /api/update-check: which build is on disk. The server decides it
// (AGENTS.md: the server decides): the answer comes from
// backend/sessions/buildFreshness.ts and names the built page's main script
// (`bundle`, its hashed filename read from the built index.html on disk,
// null when this server does not serve the built page or there is no build),
// so a page can tell which build it loaded and compare. The page only draws
// what this says (and what the `update` event says); it never works the
// answer out from file times or anything else it knows.
//
// Acting on a server-side change is the restart manager's job (the manager's
// POST /restart on its own port); this route only answers, it never restarts
// anything.

import { HttpError, type Route, sendJson } from "./http.ts";
import { statusOf, distFolder } from "../sessions/buildFreshness.ts";

export async function updateRoutes({ res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "update-check" || parts.length !== 1) return false;
  if (method !== "GET") throw new HttpError(405, "The update check is read with GET");
  // No folder named by the server (a test server, or before the first check):
  // "no bundle", never a guess and never an error.
  const folder = distFolder();
  const status = folder ? await statusOf(folder).catch(() => ({ bundle: null })) : { bundle: null };
  sendJson(res, 200, status);
  return true;
}