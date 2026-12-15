// One file in the data folder, jobs.json, that lists every background job from
// every chat, so a server can see all of them without opening each session:
// the jobs panel, and a server taking over the jobs a restart left running.
// Each chat's own list in its session.json (jobs.ts) stays the record the chat
// and the model read; this file follows it.
//
// jobs.ts hands over a chat's jobs after each write of them (a start, an end,
// a stop, a lost mark, a change of owner), and every job recorded with its
// start details gets an entry, keyed by session and job id. Jobs recorded
// before those details existed are left out, so old chats are never brought
// in. An entry stays when its chat is deleted.
//
// The file is { version, jobs }, and an unknown field, top-level or in an
// entry, is kept as it was. Two servers share it (say the dev one and the
// prod one): each update reads it, changes it and writes it back holding the
// "job-registry" file lock (platform/fileLock.ts), through a temporary file
// and a rename. Updates from this server queue one at a time first, so they
// never wait on each other's lock. An update that fails (the lock stays busy,
// the disk refuses) is logged and dropped; the chat's next job write hands
// over all its jobs again and puts it right.
//
// Jobs that ended with exit code 0 leave the file a while after they ended
// (the keepDoneMs job setting in jobs.ts, handed in by the caller): on each
// write that is given it, and once as a server starts (pruneJobRegistry),
// under the same lock. Only this file loses them: the chat's own record in
// its session.json, its note and its output files stay. A job that failed,
// was stopped, was lost or still runs is never dropped. A success its chat
// hands over again is put back and dropped in the same write.

import { readFile } from "node:fs/promises";
import path from "node:path";
import type { BackgroundJob, JobRegistryEntry } from "../../shared/types/index.ts";
import { rename, writeAtomicBatched } from "../io/fs.ts";
import { dataDir } from "../platform/dataDir.ts";
import { withFileLock } from "../platform/fileLock.ts";
import { log } from "../platform/log.ts";

export const REGISTRY_VERSION = 1;

// Read at call time, not at load, so a test can point the home folder elsewhere.
export const jobRegistryFile = () => path.join(dataDir(), "jobs.json");

export interface RegistryFile {
  version: number;
  jobs: JobRegistryEntry[];
  [unknown: string]: unknown;
}

// The job's entry, or null when it was recorded without its start details. Pure.
export function entryOf(sessionId: string, job: BackgroundJob, now: number): JobRegistryEntry | null {
  const { tail: _tail, anchor: _anchor, process, startedBy, origin, ...rest } = job;
  if (!process || !startedBy || !origin) return null;
  return { ...rest, sessionId, process, startedBy, origin, updatedAt: now };
}

const sameEntry = (a: JobRegistryEntry, b: JobRegistryEntry) =>
  JSON.stringify({ ...a, updatedAt: 0 }) === JSON.stringify({ ...b, updatedAt: 0 });

// The entries with the session's jobs put in: a job not listed yet is added at
// the end, a changed one replaced in place (keeping fields this server doesn't
// know), the rest left. The same list (not a copy) when nothing changed. Pure.
export function withJobs(entries: JobRegistryEntry[], sessionId: string, jobs: BackgroundJob[], now: number): JobRegistryEntry[] {
  let next = entries;
  for (const job of jobs) {
    const entry = entryOf(sessionId, job, now);
    if (!entry) continue;
    const at = next.findIndex((e) => e.sessionId === sessionId && e.id === job.id);
    if (at >= 0 && sameEntry({ ...next[at], ...entry }, next[at])) continue;
    if (next === entries) next = [...entries];
    if (at >= 0) next[at] = { ...next[at], ...entry };
    else next.push(entry);
  }
  return next;
}

// Whether the entry ended with exit code 0 more than keepMs before now. One
// with no end time is kept. Pure.
export const oldSuccess = (e: JobRegistryEntry, keepMs: number, now: number): boolean =>
  e.status === "done" && e.exitCode === 0 && !e.signal && typeof e.endedAt === "number" && now - e.endedAt > keepMs;

// The entries without the old successes (oldSuccess). The same list (not a
// copy) when none is dropped. Pure.
export function withoutOldSuccesses(entries: JobRegistryEntry[], keepMs: number, now: number): JobRegistryEntry[] {
  const kept = entries.filter((e) => !oldSuccess(e, keepMs, now));
  return kept.length === entries.length ? entries : kept;
}

// Whether two lists hold the same entries (the same objects) in the same order.
const sameList = (a: JobRegistryEntry[], b: JobRegistryEntry[]) => a.length === b.length && a.every((e, i) => e === b[i]);

const isEntry = (e: any): e is JobRegistryEntry => typeof e?.sessionId === "string" && typeof e?.id === "string";

// The file as saved; an empty one when there is none. Throws when it can't be
// read or isn't a list of jobs. Exported for the jobs command (jobsCli.ts),
// which says so rather than showing an empty list.
export async function readRegistryFile(): Promise<RegistryFile> {
  let text: string;
  try {
    text = await readFile(jobRegistryFile(), "utf8");
  } catch (e: any) {
    if (e?.code === "ENOENT") return { version: REGISTRY_VERSION, jobs: [] };
    throw e;
  }
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.jobs)) throw new Error("jobs.json holds no list of jobs");
  return { ...raw, jobs: raw.jobs.filter(isEntry) };
}

// Every listed job, oldest first. Empty when the file is missing or unreadable.
export async function readJobRegistry(): Promise<JobRegistryEntry[]> {
  try {
    return (await readRegistryFile()).jobs;
  } catch (e) {
    log("jobs.registryUnreadable", { error: String((e as Error)?.message ?? e) });
    return [];
  }
}

// Updates from this server, one at a time.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

// Puts the session's jobs in (none for a null session), then drops the old
// successes when keepDoneMs is given. Resolves with how many were dropped.
async function update(sessionId: string | null, jobs: BackgroundJob[], keepDoneMs?: number): Promise<number> {
  const file = jobRegistryFile();
  let saved: RegistryFile;
  try {
    saved = await readRegistryFile();
  } catch (e) {
    // Kept aside rather than written over, so nothing in it is lost unseen.
    const aside = `${file}.unreadable-${Date.now()}`;
    await rename(file, aside, { why: "jobs.registry" });
    log("jobs.registryMovedAside", { to: aside, error: String((e as Error)?.message ?? e) });
    saved = { version: REGISTRY_VERSION, jobs: [] };
  }
  const now = Date.now();
  const merged = sessionId === null ? saved.jobs : withJobs(saved.jobs, sessionId, jobs, now);
  const next = keepDoneMs === undefined ? merged : withoutOldSuccesses(merged, keepDoneMs, now);
  const dropped = merged.length - next.length;
  if (dropped) log("jobs.registryPruned", { dropped });
  if (sameList(next, saved.jobs)) return dropped;
  const text = JSON.stringify({ ...saved, version: REGISTRY_VERSION, jobs: next }, null, 2) + "\n";
  await writeAtomicBatched(file, text, { mode: 0o600, dirMode: 0o700 }, { why: "jobs.registry" });
  return dropped;
}

// Puts the session's jobs in the file, and with keepDoneMs drops the jobs that
// ended with exit code 0 longer ago than that. Never throws: a failure is logged.
export function recordJobs(sessionId: string, jobs: BackgroundJob[], keepDoneMs?: number): Promise<void> {
  return exclusive(() => withFileLock("job-registry", () => update(sessionId, jobs, keepDoneMs))).then(
    () => {},
    (e) => {
      log("jobs.registryNotSaved", { session: sessionId, error: String((e as Error)?.message ?? e) });
    },
  );
}

// Drops the jobs that ended with exit code 0 longer than keepDoneMs ago, as a
// server starts. Resolves with how many it dropped; never throws (0 on a
// failure, which is logged).
export function pruneJobRegistry(keepDoneMs: number): Promise<number> {
  return exclusive(() => withFileLock("job-registry", () => update(null, [], keepDoneMs))).catch((e) => {
    log("jobs.registryNotPruned", { error: String((e as Error)?.message ?? e) });
    return 0;
  });
}
