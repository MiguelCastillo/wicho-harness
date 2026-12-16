// Background jobs: shell commands a chat starts and leaves running, so a long
// run (a test suite, a batch of replays) doesn't need a command that waits for
// it. The tools that start, read and stop them build on this file.
//
// A job runs through the shell wrapper (io/shell.ts, startShell) in its own
// process group, with the same login environment as run_command. Its output
// goes to jobs/<id>.log in the chat's session folder, and when it ends its own
// shell writes how it ended to jobs/<id>.end. Its record (id, command,
// folder, status, exit code or signal, start and end times, the server that
// owns it, and where it came from: its own process, the server that started
// it and the session and plan step) is in the session's `jobs`, written as an owner edit
// (hub.edit), so it is saved with a run that holds the chat and a page's save
// never changes it (see PUT in sessions.ts).
//
// What lives only in memory: the process of each job this server watches,
// and how far each job's output has been read.
//
// Jobs keep running when the server goes down. As it shuts down
// (handOverJobs, from api/main.ts) the server marks each job it watches as
// handed over, with its id and the time, in the chat and so in jobs.json. A
// running job is left by its owner when it was handed over or its owner's
// process is gone (a crash). The next look at such a job's chat (currentJobs)
// settles it: while its process is still the one it started (same pid and OS
// start time) this server takes it over as owner and watches it (adoptShell);
// once it is gone, its end file says how it ended, or it is "lost". A server
// that starts looks at every chat jobs.json lists with a running job
// (recoverJobs, from api/plugin.ts next to the run recovery), so jobs a
// restart left are taken over at once. A job taken over is watched until its
// process ends and then finished like one this server started (end record,
// last lines, note, onJobEnd); a stop signals its process group, only after
// checking its start time again.
//
// A job still running that no live server watches is orphaned: its chat was
// deleted (jobs.json is then its only record), or the write that would have
// taken it over failed. It can still be stopped (stopJob, stopListedJob), and
// the jobs panel lists it as such (listEveryJob).
//
// Later layers attach here: onJobEnd hears every job that ends, with its final
// record (jobWake.ts wakes a chat when an ended job carries a when-done note);
// the jobs list on the session is what the chat page or a waiting
// plan step reads. An ended job keeps its last output lines (`tail`), which
// the next request's chat update shows (shared/harness/jobNotes.ts), and where
// the chat was when it ended (`anchor`). The chat draws no entry for a job.
//
// Every write of the list is announced to pages as a `jobs` event
// { jobs, revision } on the list-wide stream, the way a thread's note is
// (threadReport.ts): the open chat's job list is kept current from it, and
// its next save carries the new revision instead of being refused. It is also
// put in the data folder's list of every chat's jobs (jobRegistry.ts).

import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import type { BackgroundJob, JobOrigin, JobRegistryEntry, JobServer } from "../../shared/types/index.ts";
import { HttpError } from "../api/http.ts";
import { mkdir } from "../io/fs.ts";
import { processStartTime } from "../io/processInfo.ts";
import { type AdoptedShell, type ShellEnd, type StartedShell, adoptShell, parseShellEnd, startShell } from "../io/shell.ts";
import { pruneJobRegistry, readJobRegistry, recordJobs } from "./jobRegistry.ts";
import { log } from "../platform/log.ts";
import { CHECKOUT_DIR, appVersion, serverCommit } from "../platform/serverVersion.ts";
import * as hub from "../sessions/runHub.ts";
import { serverId } from "../sessions/runRecord.ts";
import { readSession, sessionFolder } from "../sessions/sessionFile.ts";
import { SHELL, commandEnv } from "../tools/terminal.ts";
import { ToolError } from "../tools/toolkit.ts";

// The limits jobs run under, each a named setting.
export interface JobSettings {
  // The most jobs one chat may have running at once.
  maxRunning: number;
  // The most bytes of output one read returns; the rest waits for the next read.
  readBytes: number;
  // How long a stopped job gets to end after SIGTERM before SIGKILL.
  stopGraceMs: number;
  // How many of its last output lines an ended job keeps (`tail`) for the chat
  // update that says it ended, and at most how many bytes of output they come from.
  tailLines: number;
  tailBytes: number;
  // How often a job taken over from another server is checked for having
  // ended (this server isn't its parent, so it isn't told).
  watchMs: number;
  // How long after it ended a job that exited with code 0 stays in jobs.json
  // (the list of every chat's jobs); its chat's own record keeps it.
  keepDoneMs: number;
  // The most characters a job's when-done note (start_job's `when_done`) may have.
  whenDoneChars: number;
  // The most wake replies (backend/work/jobWake.ts) one chat may start in a
  // row without the user sending a message, to stop a job ending into a reply
  // that starts another job that ends into another reply. A user message resets
  // the count.
  maxWakesInARow: number;
  // The most seconds one read_job call may wait for a job to end (its `wait`).
  maxWaitSeconds: number;
}

export const DEFAULT_JOB_SETTINGS: JobSettings = {
  maxRunning: 3,
  readBytes: 20_000,
  stopGraceMs: 5_000,
  tailLines: 5,
  tailBytes: 2_000,
  watchMs: 2_000,
  keepDoneMs: 24 * 60 * 60 * 1000,
  whenDoneChars: 300,
  maxWakesInARow: 3,
  maxWaitSeconds: 300,
};

let settings: JobSettings = { ...DEFAULT_JOB_SETTINGS };

export const jobSettings = (): JobSettings => settings;

// Returns the settings it replaced, so a caller can put them back.
export function setJobSettings(next: Partial<JobSettings>): JobSettings {
  const previous = settings;
  settings = { ...settings, ...next };
  return previous;
}

// A job this server started or took over, and still watches.
interface Live {
  shell: StartedShell | AdoptedShell;
  // Whether its process is still the job's own, asked before each signal to a
  // job this server isn't the parent of (its pid may have been reused since);
  // null for a job it started, which can't be reused before it is told of the end.
  recheck: (() => Promise<boolean>) | null;
  // Set once a stop has sent a signal.
  stopping: boolean;
  // The last signal a stop sent: how a stopped job taken over from another
  // server ended when it leaves no end file (SIGKILL).
  lastSignal: NodeJS.Signals | null;
  // Resolves with the final record once the end is written.
  finished: Promise<BackgroundJob | null>;
}

const live = new Map<string, Live>();
// How many bytes of each job's output have been read, by key.
const readTo = new Map<string, number>();
// Starts under way, by session: counted against the limit before they are recorded.
const starting = new Map<string, number>();

const keyOf = (sessionId: string, jobId: string) => `${sessionId}/${jobId}`;

type EndListener = (sessionId: string, job: BackgroundJob) => void;
const endListeners = new Set<EndListener>();

// Hears every job this server watched end (done, stopped, or lost when a job
// taken over left no end file), with its final record, after it is written. Returns the way to stop listening.
export function onJobEnd(listener: EndListener): () => void {
  endListeners.add(listener);
  return () => void endListeners.delete(listener);
}

// Where a job's output goes.
export function jobOutputFile(sessionId: string, jobId: string): string {
  return path.join(sessionFolder(sessionId), "jobs", `${jobId}.log`);
}

// Where the job's own shell writes how it ended (io/shell.ts, parseShellEnd),
// so any server can learn it, not only the one that started it.
export function jobEndFile(sessionId: string, jobId: string): string {
  return path.join(sessionFolder(sessionId), "jobs", `${jobId}.end`);
}

// Whether another process (the server that started a job) is still alive.
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === "EPERM";
  }
}

// Whether a running job's server still has it: this server, if it watches the
// process; another server, if it hasn't handed it over and its process is alive.
function stillOwned(sessionId: string, job: BackgroundJob): boolean {
  if (job.owner?.serverId === serverId) return live.has(keyOf(sessionId, job.id));
  if (job.handedOver && job.handedOver.serverId === job.owner?.serverId) return false;
  return Number.isInteger(job.owner?.pid) && pidAlive(job.owner.pid);
}

// Whether the job's own process is still the one it started: a process with
// its pid and the OS start time it was recorded with. False when it was
// recorded without one, since a pid alone may have been reused.
async function sameProcess(job: BackgroundJob): Promise<boolean> {
  const p = job.process;
  if (!p || p.osStartTime === null) return false;
  return (await processStartTime(p.pid)) === p.osStartTime;
}

// Starts watching a running job another server started (adoptShell), as this
// server's: until its process ends, then finished like one it started.
function watch(sessionId: string, job: BackgroundJob): Live {
  const p = job.process!;
  const recheck = () => sameProcess(job).catch(() => false);
  const shell = adoptShell({ pid: p.pgid, endFile: jobEndFile(sessionId, job.id), stillRunning: recheck, pollMs: settings.watchMs });
  const entry: Live = { shell, recheck, stopping: false, lastSignal: null, finished: Promise.resolve(null) };
  live.set(keyOf(sessionId, job.id), entry);
  return entry;
}

// Whether a job is orphaned: running, its process still the one it started,
// and no live server watching it (its chat was deleted, or the write that
// would have taken it over failed). It can still be stopped.
async function orphaned(sessionId: string, job: BackgroundJob): Promise<boolean> {
  return job.status === "running" && !stillOwned(sessionId, job) && (await sameProcess(job));
}

// How the job's own shell said it ended (jobEndFile), or null when it left no
// readable word.
async function readEnd(sessionId: string, jobId: string): Promise<ShellEnd | null> {
  return parseShellEnd(await readFile(jobEndFile(sessionId, jobId), "utf8").catch(() => ""));
}

// What becomes of a running job no server has, judged while its owner was
// `from`: taken over by this server while its process is still the one it
// started, else ended as its end file says (`end`), or "lost" without one.
export type LeftJob = { from: string } & ({ kind: "take" } | { kind: "ended"; end: ShellEnd | null; tail: string });

// The jobs with each one in `left` settled as it says, if it is still running
// under the owner it was judged by: a take-over gets `owner` and `takenOver`,
// an end its status, exit code or signal, `endedAt`, `anchor` and `tail`. The
// same list (not a copy) when nothing changed. Pure.
export function settleLeft(
  jobs: BackgroundJob[],
  left: ReadonlyMap<string, LeftJob>,
  owner: BackgroundJob["owner"],
  now: number,
  anchor: string,
): BackgroundJob[] {
  const settles = (j: BackgroundJob) => j.status === "running" && left.get(j.id)?.from === (j.owner?.serverId ?? "");
  if (!jobs.some(settles)) return jobs;
  return jobs.map((j) => {
    const l = left.get(j.id);
    if (!l || !settles(j)) return j;
    if (l.kind === "take") return { ...j, owner, takenOver: { from: l.from, at: now } };
    return {
      ...j,
      status: l.end ? ("done" as const) : ("lost" as const),
      exitCode: l.end?.code ?? null,
      signal: l.end?.killedBy ?? null,
      endedAt: now,
      anchor: j.anchor ?? anchor,
      ...(l.tail ? { tail: l.tail } : {}),
    };
  });
}

const jobsIn = (session: any): BackgroundJob[] => (Array.isArray(session?.jobs) ? session.jobs : []);

// This server, as a job it starts records it.
async function thisServer(): Promise<JobServer> {
  return {
    serverId,
    pid: process.pid,
    port: hub.ownerPortNow(),
    hostname: hostname(),
    version: appVersion(),
    commit: await serverCommit(),
    checkout: CHECKOUT_DIR,
  };
}

// Where a job started in the session now comes from: the session, the one it
// is nested under, and its plan's running step, as the saved session says. Pure.
export function originOf(sessionId: string, session: any): JobOrigin {
  const nonEmpty = (v: unknown): v is string => typeof v === "string" && v !== "";
  const plan: any[] = Array.isArray(session?.plan) ? session.plan : [];
  const step = plan.findIndex((s) => s?.status === "running" && nonEmpty(s.id));
  return {
    sessionId,
    ...(nonEmpty(session?.parentId) ? { parentId: session.parentId } : {}),
    ...(step >= 0 ? { ...(nonEmpty(session?.planId) ? { planId: session.planId } : {}), stepId: plan[step].id, stepNumber: step + 1 } : {}),
  };
}

// Where the chat was when a job ended: before the first message after the
// ones the chat has now (see planAnchor).
const endAnchor = (session: any): string => `at:${Array.isArray(session?.messages) ? session.messages.length : 0}`;

// Puts the session's jobs in jobs.json and tells the pages that list every
// chat's jobs to ask again (a `jobList` event; told even when nothing changed).
// The successes that ended longer than keepDoneMs ago leave it as it's written.
async function listInRegistry(sessionId: string, jobs: BackgroundJob[]): Promise<void> {
  await recordJobs(sessionId, jobs, settings.keepDoneMs);
  hub.publish({ type: "jobList", id: "", data: {} });
}

// Drops from jobs.json the jobs that ended with exit code 0 longer than
// keepDoneMs ago, as a server starts (api/plugin.ts); the chats' records keep
// them. Tells the pages when any went. Resolves with how many; never throws.
export async function pruneDoneJobs(): Promise<number> {
  const dropped = await pruneJobRegistry(settings.keepDoneMs);
  if (dropped) hub.publish({ type: "jobList", id: "", data: {} });
  return dropped;
}

// Changes the session's jobs as their owner, tells the pages and puts them in
// the list of every chat's jobs.
async function editJobs(sessionId: string, change: (session: any) => void): Promise<hub.Saved> {
  const saved = await hub.edit(sessionId, change);
  hub.publish({ type: "jobs", id: sessionId, data: { jobs: jobsIn(saved.session), revision: saved.revision } });
  await listInRegistry(sessionId, jobsIn(saved.session));
  return saved;
}

// The session's jobs, with the running ones no server has settled (and
// written) first: taken over by this server, or ended (see settleLeft).
async function currentJobs(sessionId: string): Promise<BackgroundJob[]> {
  const session = await readSession(sessionId);
  if (!session) throw new ToolError("This chat isn't saved on the server, so it has no jobs");
  const jobs = jobsIn(session);
  const left = new Map<string, LeftJob>();
  const watched = new Map<string, AdoptedShell>();
  for (const j of jobs) {
    if (j.status !== "running" || stillOwned(sessionId, j)) continue;
    const from = j.owner?.serverId ?? "";
    const key = keyOf(sessionId, j.id);
    // Being taken over by another look at this chat already, or stopped as an orphan.
    if (live.has(key)) continue;
    // The process is looked at before the end file: its shell writes the file and then ends.
    if (!(await sameProcess(j))) {
      left.set(j.id, { from, kind: "ended", end: await readEnd(sessionId, j.id), tail: await outputTail(sessionId, j.id) });
      continue;
    }
    left.set(j.id, { from, kind: "take" });
    // Watched before the owner is written, so a look meanwhile finds it owned here.
    watched.set(j.id, watch(sessionId, j).shell as AdoptedShell);
  }
  if (!left.size) return jobs;
  const taken = new Set<string>();
  let saved: hub.Saved;
  try {
    saved = await editJobs(sessionId, (s) => {
      s.jobs = settleLeft(jobsIn(s), left, { serverId, pid: process.pid }, Date.now(), endAnchor(s));
      for (const j of s.jobs) if (watched.has(j.id) && j.status === "running" && j.owner.serverId === serverId) taken.add(j.id);
    });
  } catch (e) {
    // Answered as saved: the jobs it couldn't take over are orphaned until a later look writes it.
    log("jobs.settleNotSaved", { session: sessionId, error: String((e as Error)?.message ?? e) });
    // Filled by the change before the write failed.
    taken.clear();
    return jobs;
  } finally {
    // A take-over the write didn't make (it failed, or another server took the job first) is let go.
    for (const [id, shell] of watched) {
      if (taken.has(id)) continue;
      shell.release();
      live.delete(keyOf(sessionId, id));
    }
  }
  for (const id of taken) {
    const entry = live.get(keyOf(sessionId, id))!;
    entry.finished = (entry.shell as AdoptedShell).ended.then((end) => finish(sessionId, id, end));
    log("jobs.takenOver", { session: sessionId, job: id, from: left.get(id)!.from });
  }
  return jobsIn(saved.session);
}

// Settles the jobs of every chat jobs.json lists with a running job (see
// currentJobs), as a server starts, so the jobs a restart handed over are
// taken over at once, and as the jobs panel lists them. For a chat deleted
// since, the jobs no server has whose process is gone get their end in
// jobs.json alone (settleListed); the ones still running stay orphaned.
// Resolves with the chats it looked at. A chat that can't be read or written
// is logged and skipped.
export async function recoverJobs(): Promise<string[]> {
  const sessions = [...new Set((await readJobRegistry()).filter((e) => e.status === "running").map((e) => e.sessionId))];
  for (const id of sessions) {
    try {
      if (await readSession(id)) await currentJobs(id);
      else await settleListed(id);
    } catch (e) {
      log("jobs.recoverFailed", { session: id, error: String((e as Error)?.message ?? e) });
    }
  }
  return sessions;
}

// Puts how a job of a deleted chat ended in jobs.json, its only record left;
// the entry as it then is, or null when it isn't listed. An entry already
// ended is left as it is.
async function endListed(sessionId: string, jobId: string, end: Pick<BackgroundJob, "status" | "exitCode" | "signal" | "endedAt">): Promise<JobRegistryEntry | null> {
  const entry = (await readJobRegistry()).find((e) => e.sessionId === sessionId && e.id === jobId);
  if (!entry || entry.status !== "running") return entry ?? null;
  const final = { ...entry, ...end };
  await listInRegistry(sessionId, [final]);
  return final;
}

// Ends in jobs.json the running jobs of a deleted chat that no server has and
// whose process is gone: as their end file says, or "lost" without one.
async function settleListed(sessionId: string): Promise<void> {
  for (const e of await readJobRegistry()) {
    if (e.sessionId !== sessionId || e.status !== "running" || stillOwned(sessionId, e) || live.has(keyOf(sessionId, e.id))) continue;
    if (await sameProcess(e)) continue;
    const end = await readEnd(sessionId, e.id);
    await endListed(sessionId, e.id, { status: end ? "done" : "lost", exitCode: end?.code ?? null, signal: end?.killedBy ?? null, endedAt: Date.now() });
  }
}

// A job in jobs.json as the jobs panel shows it: `orphaned` while it runs with
// no live server watching it (see orphaned), when stopListedJob can still stop it.
export type ListedJob = JobRegistryEntry & { orphaned: boolean };

// Every chat's jobs, oldest first, after settling the running ones no server
// has (recoverJobs).
export async function listEveryJob(): Promise<ListedJob[]> {
  await recoverJobs();
  return Promise.all((await readJobRegistry()).map(async (e) => ({ ...e, orphaned: await orphaned(e.sessionId, e) })));
}

// Stops a job jobs.json lists, as stopJob does: through its chat while the
// chat is there; for a deleted chat's job, its end goes in jobs.json alone.
// Resolves with its entry once the end is written (null for a job of a chat
// that is there but recorded before jobs.json listed it).
export async function stopListedJob(sessionId: string, jobId: string): Promise<JobRegistryEntry | null> {
  const find = async () => (await readJobRegistry()).find((e) => e.sessionId === sessionId && e.id === jobId) ?? null;
  if (await readSession(sessionId)) await stopJob(sessionId, jobId);
  else {
    const entry = await find();
    if (!entry) throw new ToolError(`No job ${JSON.stringify(jobId)} of chat ${JSON.stringify(sessionId)} is listed`);
    if (entry.status === "running") await signalStop(sessionId, entry);
  }
  return find();
}

// Hands every running job this server watches over to the next server, as it
// shuts down: each is marked with this server's id and the time, in its chat
// and so in jobs.json, and keeps running. Resolves with how many it marked;
// never rejects. A chat that can't be written is logged: the next server
// finds its jobs with their owner gone, and takes them over the same way.
export async function handOverJobs(): Promise<number> {
  const bySession = new Map<string, Set<string>>();
  for (const key of live.keys()) {
    const cut = key.lastIndexOf("/");
    const sessionId = key.slice(0, cut);
    bySession.set(sessionId, (bySession.get(sessionId) ?? new Set()).add(key.slice(cut + 1)));
  }
  let count = 0;
  const at = Date.now();
  for (const [sessionId, ids] of bySession) {
    try {
      await editJobs(sessionId, (s) => {
        s.jobs = jobsIn(s).map((j) => {
          if (j.status !== "running" || !ids.has(j.id) || j.owner?.serverId !== serverId) return j;
          count++;
          return { ...j, handedOver: { serverId, at } };
        });
      });
    } catch (e) {
      log("jobs.handOverNotSaved", { session: sessionId, error: String((e as Error)?.message ?? e) });
    }
  }
  log("jobs.handedOver", { count });
  return count;
}

// The last tailLines lines of a job's output, from at most its last tailBytes
// bytes, without a line cut at the start. Empty when it printed nothing or the
// file can't be read: the chat update then shows no lines, and read_job says why.
async function outputTail(sessionId: string, jobId: string): Promise<string> {
  const file = jobOutputFile(sessionId, jobId);
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    return "";
  }
  const from = Math.max(0, size - settings.tailBytes);
  let text = (await readBytes(file, from, size).catch(() => Buffer.alloc(0))).toString("utf8");
  const firstBreak = text.indexOf("\n");
  if (from > 0 && firstBreak >= 0) text = text.slice(firstBreak + 1);
  const lines = text.replace(/^\uFFFD+/, "").trimEnd().split("\n");
  return lines.slice(-settings.tailLines).join("\n");
}

// A job of this session, or a ToolError naming the ones it has.
function findJob(jobs: BackgroundJob[], jobId: unknown): BackgroundJob {
  const job = jobs.find((j) => j.id === jobId);
  if (job) return job;
  throw new ToolError(
    jobs.length
      ? `This chat has no job ${JSON.stringify(jobId)}; its jobs are ${jobs.map((j) => j.id).join(", ")}`
      : "This chat has no jobs",
  );
}

// The session's jobs, oldest first.
export function listJobs(sessionId: string): Promise<BackgroundJob[]> {
  return currentJobs(sessionId);
}

// What a job may be started with besides its command and folder.
export interface JobStartOptions {
  // Kept on the record as `whenDone`; the caller has checked it against whenDoneChars.
  whenDone?: string;
}

// Starts `command` in `cwd` for the session and records it as running.
// Refused, with nothing started, when the chat already has the most running
// jobs it may. The caller has checked the folder and asked for approval.
export async function startJob(sessionId: string, command: string, cwd: string, options: JobStartOptions = {}): Promise<BackgroundJob> {
  const pending = starting.get(sessionId) ?? 0;
  starting.set(sessionId, pending + 1);
  try {
    const jobs = await currentJobs(sessionId);
    const running = jobs.filter((j) => j.status === "running").length + pending;
    const { maxRunning } = settings;
    if (running >= maxRunning) {
      throw new ToolError(
        `This chat already has ${running} jobs running, the most it may have (${maxRunning}). ` +
          "Stop one with stop_job or wait for one to end, then start this again",
      );
    }
    const id = `job-${randomUUID().slice(0, 8)}`;
    const outputFile = jobOutputFile(sessionId, id);
    await mkdir(path.dirname(outputFile), { recursive: true, mode: 0o700 }, { why: "jobs.start" });
    const env = await commandEnv();
    const startedBy = await thisServer();
    const endFile = jobEndFile(sessionId, id);
    const shell = await startShell({ shell: SHELL, command, cwd, env, why: "jobs.start", outputFile, endFile });
    // The shell leads its own process group, so the group's id is its pid.
    const osStartTime = await processStartTime(shell.pid);
    const job: BackgroundJob = {
      id,
      command,
      cwd,
      status: "running",
      exitCode: null,
      signal: null,
      startedAt: Date.now(),
      endedAt: null,
      owner: { serverId, pid: process.pid },
      process: { pid: shell.pid, pgid: shell.pid, osStartTime },
      startedBy,
      origin: { sessionId },
      ...(options.whenDone ? { whenDone: options.whenDone } : {}),
    };
    const key = keyOf(sessionId, id);
    const entry: Live = { shell, recheck: null, stopping: false, lastSignal: null, finished: Promise.resolve(null) };
    live.set(key, entry);
    try {
      await editJobs(sessionId, (s) => {
        job.origin = originOf(sessionId, s);
        s.jobs = [...jobsIn(s), job];
      });
    } catch (e) {
      // Not recorded (the chat was deleted meanwhile): nothing may run unseen.
      live.delete(key);
      shell.kill("SIGKILL");
      throw e;
    }
    entry.finished = shell.ended.then((end) => finish(sessionId, id, end));
    return job;
  } finally {
    const left = (starting.get(sessionId) ?? 1) - 1;
    if (left > 0) starting.set(sessionId, left);
    else starting.delete(sessionId);
  }
}

// Writes how a job ended and tells the listeners. `end` is null when a job
// taken over left no end file: "stopped" by the last signal a stop sent, else
// "lost". Null if the chat is gone or the job was already ended there (by a
// server that handed it over and was still up when it ended).
async function finish(sessionId: string, jobId: string, end: ShellEnd | null): Promise<BackgroundJob | null> {
  const key = keyOf(sessionId, jobId);
  const entry = live.get(key);
  const stopped = entry?.stopping ?? false;
  live.delete(key);
  const known = end ?? (stopped && entry?.lastSignal ? { code: null, killedBy: entry.lastSignal } : null);
  const status = !known ? "lost" : stopped ? "stopped" : "done";
  const tail = await outputTail(sessionId, jobId);
  // Set inside the edit; typed apart so the check after it isn't narrowed to null.
  let final = null as BackgroundJob | null;
  try {
    await editJobs(sessionId, (s) => {
      const anchor = endAnchor(s);
      s.jobs = jobsIn(s).map((j) => {
        if (j.id !== jobId || j.status !== "running") return j;
        final = { ...j, status, exitCode: known?.code ?? null, signal: known?.killedBy ?? null, endedAt: Date.now(), anchor, ...(tail ? { tail } : {}) };
        return final;
      });
    });
  } catch (e) {
    // A chat deleted while its job ran: jobs.json is the only record left.
    if (e instanceof HttpError && e.status === 404) await endListed(sessionId, jobId, { status, exitCode: known?.code ?? null, signal: known?.killedBy ?? null, endedAt: Date.now() });
    else log("jobs.endNotSaved", { session: sessionId, job: jobId, error: String((e as Error)?.message ?? e) });
    return null;
  }
  if (final) for (const listener of endListeners) listener(sessionId, final);
  return final;
}

// Stops a running job and everything it started: SIGTERM to its process
// group, then SIGKILL if it hasn't ended after stopGraceMs. A job this server
// took over, or an orphaned one (watched from here for the stop), is signalled
// only while its process is still the one it started; once it isn't, it is
// left to end as its end file says. Resolves with its final record once the
// end is written. A job that already ended is answered as it is. One running
// on another server that is still alive can't be stopped from here.
export async function stopJob(sessionId: string, jobId: string): Promise<BackgroundJob> {
  const job = findJob(await currentJobs(sessionId), jobId);
  if (job.status !== "running") return job;
  return (await signalStop(sessionId, job)) ?? { ...job, status: "stopped" };
}

// Signals a running job to stop (see stopJob) and resolves with its final
// record once written (null when its chat is gone or it was ended there already).
async function signalStop(sessionId: string, job: BackgroundJob): Promise<BackgroundJob | null> {
  let entry = live.get(keyOf(sessionId, job.id));
  if (!entry) {
    if (stillOwned(sessionId, job)) throw new ToolError(`Job ${job.id} runs on another wicho server (process ${job.owner.pid}); stop it there`);
    if (!job.process) throw new ToolError(`Job ${job.id} was recorded without its process, so it can't be stopped from here`);
    // Orphaned: watched from here for the stop, without becoming its owner.
    const watched = watch(sessionId, job);
    watched.finished = (watched.shell as AdoptedShell).ended.then((end) => finish(sessionId, job.id, end));
    entry = watched;
  }
  const target = entry;
  const send = async (signal: NodeJS.Signals) => {
    if (target.recheck && !(await target.recheck())) return;
    target.stopping = true;
    target.lastSignal = signal;
    target.shell.kill(signal);
  };
  void send("SIGTERM");
  const timer = setTimeout(() => void send("SIGKILL"), settings.stopGraceMs);
  try {
    return await target.finished;
  } finally {
    clearTimeout(timer);
  }
}

export interface JobRead {
  job: BackgroundJob;
  // The output printed since the last read, at most readBytes of it.
  output: string;
  // Bytes printed since the last read that this read didn't return.
  more: number;
  // Whether it runs with no live server watching it (see orphaned).
  orphaned: boolean;
}

// The bytes of `file` from `start` to `end` (exclusive).
function readBytes(file: string, start: number, end: number): Promise<Buffer> {
  if (end <= start) return Promise.resolve(Buffer.alloc(0));
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    createReadStream(file, { start, end: end - 1 })
      .on("data", (c) => chunks.push(c as Buffer))
      .on("error", reject)
      .on("end", () => resolve(Buffer.concat(chunks)));
  });
}

// How many of `buf`'s bytes end on a whole UTF-8 character, so a read never
// splits one; the rest is left for the next read.
export function wholeChars(buf: Buffer): number {
  let lead = buf.length - 1;
  while (lead >= 0 && buf.length - lead < 4 && (buf[lead] & 0xc0) === 0x80) lead--;
  if (lead < 0) return buf.length;
  const b = buf[lead];
  const size = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
  return buf.length - lead < size ? lead : buf.length;
}

// How a wait for a job ended (waitForJob): "ended" when it isn't running
// (any more), "still running" at the time limit or when the caller gave up,
// "not watched" when this server doesn't watch it (it runs on another live
// server, or is orphaned), so its end can't be heard here.
export type JobWait = "ended" | "still running" | "not watched";

// Waits up to `ms` for a job of the session to end, as this server hears it
// (onJobEnd), without polling. Answers at once for a job that isn't running or
// that this server doesn't watch. `signal` ends the wait early.
export async function waitForJob(sessionId: string, jobId: string, ms: number, signal?: AbortSignal): Promise<JobWait> {
  let heard!: () => void;
  const ended = new Promise<void>((resolve) => (heard = resolve));
  // Listened to before looking, so an end in between isn't missed.
  const unlisten = onJobEnd((s, j) => {
    if (s === sessionId && j.id === jobId) heard();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const job = findJob(await currentJobs(sessionId), jobId);
    if (job.status !== "running") return "ended";
    if (!live.has(keyOf(sessionId, job.id))) return "not watched";
    if (signal?.aborted) return "still running";
    const gaveUp = new Promise<"still running">((resolve) => {
      timer = setTimeout(() => resolve("still running"), Math.max(0, ms));
      onAbort = () => resolve("still running");
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    return await Promise.race([ended.then(() => "ended" as const), gaveUp]);
  } finally {
    unlisten();
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

// The job's record and its output since the last read (from the start the
// first time, and after a server restart), at most readBytes of it.
export async function readJob(sessionId: string, jobId: string): Promise<JobRead> {
  const job = findJob(await currentJobs(sessionId), jobId);
  const file = jobOutputFile(sessionId, job.id);
  const size = await stat(file).then(
    (s) => s.size,
    (e) => {
      if (e?.code === "ENOENT") return 0;
      throw e;
    },
  );
  const key = keyOf(sessionId, job.id);
  const from = Math.min(readTo.get(key) ?? 0, size);
  const want = Math.min(size, from + settings.readBytes);
  const buf = await readBytes(file, from, want);
  const taken = want < size ? wholeChars(buf) : buf.length;
  readTo.set(key, from + taken);
  return { job, output: buf.subarray(0, taken).toString("utf8"), more: size - from - taken, orphaned: await orphaned(sessionId, job) };
}
