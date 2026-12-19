// Routes for the dev-only trajectory view: the list of chats that can be
// viewed and one chat's trajectory (shared/sessions/trajectory.ts). Like every
// route module they sit behind plugin.ts's one gate (isAllowed). Nothing here
// is a model tool, nothing is added to a prompt, and nothing is written: a
// trajectory is read from the saved session and handed back as it is, with
// each turn's token counts, and the time of turns saved before they recorded
// their own, from the server log (backend/sessions/logTurnTimes.ts; never the
// audit log).
//
//   GET /api/trajectories      { chats: TrajectorySummary[] }, newest first; a
//                              chat is viewable once its session.json is saved
//   GET /api/trajectories/<id> TrajectoryDetail: the chat's id, title, last
//                              saved time, whether it has a plan, and its
//                              trajectory (events, step groups and totals)
//
// A well-shaped id with no saved session is a 404. An id that isn't a session
// folder's shape — an id shaped like a path included — is a 400 before it gets
// near the disk, and the id is never decoded into a path: only the plain
// shape sessionFolder accepts is ever read.

import { readdir } from "node:fs/promises";
import { HttpError, type Route, sendJson } from "./http.ts";
import { sessionsDir } from "../tools/disk.ts";
import { isSessionId, readSession } from "../sessions/sessionFile.ts";
import { migrated } from "../sessions/sessions.ts";
import { requestIds, upstreamRequests } from "../sessions/logTurnTimes.ts";
import { readTrajectory } from "../../shared/sessions/trajectory.ts";
import type { TrajectoryDetail, TrajectorySummary } from "../../shared/api.ts";

// Whether a saved chat has a plan to group events under: the current one or a
// past one, each with at least one step.
function hasPlan(s: any): boolean {
  return (Array.isArray(s.plan) && s.plan.length > 0) || (Array.isArray(s.pastPlans) && s.pastPlans.length > 0);
}

// A saved chat's list row: what it is called, when it was last saved, and
// whether it has a plan. A field of the wrong type becomes a plain empty
// value, never a crash or a stray one.
function summarize(id: string, s: any): TrajectorySummary {
  return {
    id,
    title: typeof s.title === "string" ? s.title : "",
    updatedAt: Number.isFinite(s.updatedAt) ? Number(s.updatedAt) : 0,
    hasPlan: hasPlan(s),
  };
}

// Handles /api/trajectories/*; returns false for anything else.
export async function trajectoryRoutes({ res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "trajectories" || method !== "GET") return false;

  if (parts.length === 1) {
    // Before the read, so the list never misses a session still in the old folder.
    await migrated();
    const names = await readdir(sessionsDir).catch(() => [] as string[]);
    const chats = (
      await Promise.all(
        names.filter(isSessionId).map(async (n) => {
          try {
            const s = await readSession(n);
            return s ? summarize(n, s) : null;
          } catch {
            // A folder whose session.json can't be read is not viewable.
            return null;
          }
        }),
      )
    ).filter((c): c is TrajectorySummary => c !== null);
    chats.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    sendJson(res, 200, { chats });
    return true;
  }

  if (parts.length !== 2) return false;
  const id = parts[1];
  if (!isSessionId(id)) throw new HttpError(400, `Not a session id: ${JSON.stringify(id.slice(0, 100))}`);
  const session = await readSession(id);
  if (!session) throw new HttpError(404, "No such session");
  // Every turn's token counts, and the time of a turn saved before it
  // recorded its own, come from the server log by request id; the log is
  // only read when a turn saved a request id.
  const ids = requestIds(session);
  const logRequests = ids.length > 0 ? await upstreamRequests(ids) : undefined;
  const detail: TrajectoryDetail = { ...summarize(id, session), trajectory: readTrajectory(session, logRequests) };
  sendJson(res, 200, detail);
  return true;
}