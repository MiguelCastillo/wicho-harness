// Handles /api/jobs, every chat's background jobs (see work/jobs.ts and
// work/jobRegistry.ts), for the jobs panel:
//   GET  /api/jobs                            { jobs }: every job jobs.json lists,
//        newest first, after settling the running ones no server has
//        (listEveryJob). Each is its jobs.json entry (status, end, owner, start
//        details) with `orphaned` and its chat's `title`: null when the chat
//        was deleted or can't be read.
//   POST /api/jobs/<session>/<job>/stop      { job }: stops it as stop_job does
//        (stopListedJob) and answers once its end is written. 404 when the chat
//        has no such job (or, for a deleted chat, jobs.json lists none); 409 when
//        it can't be stopped from here (it runs on another live server, or was
//        recorded without its process).
// Changes go out as `jobList` events on the list-wide event stream (events.ts),
// so a page asks again when it hears one.

import type { BackgroundJob } from "../../shared/types/index.ts";
import { HttpError, type Route, sendJson } from "./http.ts";
import { readSession, sessionFolder } from "../sessions/sessionFile.ts";
import { ToolError } from "../tools/toolkit.ts";
import { readJobRegistry } from "../work/jobRegistry.ts";
import { type ListedJob, listEveryJob, stopListedJob } from "../work/jobs.ts";

export type JobListItem = ListedJob & { title: string | null };

// The chat's title, or null when it is gone or can't be read.
async function titleOf(sessionId: string): Promise<string | null> {
  const session = await readSession(sessionId).catch(() => null);
  if (!session) return null;
  return typeof session.title === "string" ? session.title : "";
}

// Every listed job with its chat's title, newest first.
export async function jobList(): Promise<JobListItem[]> {
  const jobs = await listEveryJob();
  const titles = new Map<string, string | null>();
  for (const id of new Set(jobs.map((j) => j.sessionId))) titles.set(id, await titleOf(id));
  return jobs.map((j) => ({ ...j, title: titles.get(j.sessionId) ?? null })).sort((a, b) => b.startedAt - a.startedAt);
}

const jobsOf = (session: any): BackgroundJob[] => (Array.isArray(session?.jobs) ? session.jobs : []);

// The job as its chat has it, or as jobs.json lists it once the chat is gone;
// null when neither does.
async function findJob(sessionId: string, jobId: string): Promise<BackgroundJob | null> {
  const session = await readSession(sessionId);
  if (session) return jobsOf(session).find((j) => j.id === jobId) ?? null;
  return (await readJobRegistry()).find((e) => e.sessionId === sessionId && e.id === jobId) ?? null;
}

export async function jobRoutes({ res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "jobs") return false;
  if (parts.length === 1) {
    if (method !== "GET") throw new HttpError(405, "Method not allowed");
    sendJson(res, 200, { jobs: await jobList() });
    return true;
  }
  if (parts.length !== 4 || parts[3] !== "stop") throw new HttpError(404, "Not found");
  if (method !== "POST") throw new HttpError(405, "Method not allowed");
  const [, sessionId, jobId] = parts;
  sessionFolder(sessionId); // a bad id is a 400
  if (!(await findJob(sessionId, jobId))) throw new HttpError(404, "No such job");
  let job: BackgroundJob | null;
  try {
    job = await stopListedJob(sessionId, jobId);
  } catch (e) {
    if (e instanceof ToolError) throw new HttpError(409, e.message);
    throw e;
  }
  // A job recorded before jobs.json listed it: answered as its chat has it.
  sendJson(res, 200, { job: job ?? (await findJob(sessionId, jobId)) });
  return true;
}
