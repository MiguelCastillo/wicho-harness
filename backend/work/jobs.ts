// Background jobs: shell commands a chat starts and leaves running, so a long
// run (a test suite, a batch of replays) doesn't need a command that waits for
// it. The tools that start, read and stop them build on this file.
//
// A job runs through the shell wrapper (io/shell.ts, startShell) in its own
// process group, with the same login environment as run_command. Its output
// goes to jobs/<id>.log in the chat's session folder. Its record (id, command,
// folder, status, exit code or signal, start and end times, and the server
// that started it) is in the session's `jobs`, written as an owner edit
// (hub.edit), so it is saved with a run that holds the chat and a page's save
// never changes it (see PUT in sessions.ts).
//
// What lives only in memory: the started process of each job this server is
// running, and how far each job's output has been read. A job left "running"
// by a server that is gone (a restart, a crash) becomes "lost" the next time
// the chat's jobs are looked at (settleLost). Recovery uses the record in
// session.json only.
//
// Later layers attach here: onJobEnd hears every job that ends, with its final
// record; the jobs list on the session is what a chat note or a waiting plan
// step reads. An ended job keeps its last output lines (`tail`), which the
// next request's chat update shows (shared/harness/jobNotes.ts), and where its
// note shows in the chat (`anchor`).
//
// Every write of the list is announced to pages as a `jobs` event
// { jobs, revision } on the list-wide stream, the way a thread's note is
// (threadReport.ts): the open chat draws the ended jobs' notes from it, and
// its next save carries the new revision instead of being refused.

import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { BackgroundJob } from "../../shared/types/index.ts";
import { HttpError } from "../api/http.ts";
import { mkdir } from "../io/fs.ts";
import { type ShellEnd, type StartedShell, startShell } from "../io/shell.ts";
import { log } from "../platform/log.ts";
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
}

export const DEFAULT_JOB_SETTINGS: JobSettings = { maxRunning: 3, readBytes: 20_000, stopGraceMs: 5_000, tailLines: 5, tailBytes: 2_000 };

let settings: JobSettings = { ...DEFAULT_JOB_SETTINGS };

export const jobSettings = (): JobSettings => settings;

// Returns the settings it replaced, so a caller can put them back.
export function setJobSettings(next: Partial<JobSettings>): JobSettings {
  const previous = settings;
  settings = { ...settings, ...next };
  return previous;
}

// A job this server started and is still running.
interface Live {
  shell: StartedShell;
  stopping: boolean;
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

// Hears every job this server sees end (done or stopped), with its final
// record, after it is written. Returns the way to stop listening.
export function onJobEnd(listener: EndListener): () => void {
  endListeners.add(listener);
  return () => void endListeners.delete(listener);
}

// Where a job's output goes.
export function jobOutputFile(sessionId: string, jobId: string): string {
  return path.join(sessionFolder(sessionId), "jobs", `${jobId}.log`);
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

// Whether a running job's server still has it: this server, if it holds the
// process; another server, if that server's process is alive.
function stillOwned(sessionId: string, job: BackgroundJob): boolean {
  if (job.owner?.serverId === serverId) return live.has(keyOf(sessionId, job.id));
  return Number.isInteger(job.owner?.pid) && pidAlive(job.owner.pid);
}

// The jobs with every running one whose server no longer has it marked
// "lost", ended now. The same list (not a copy) when nothing changed. Pure.
export function settleLost(jobs: BackgroundJob[], owned: (job: BackgroundJob) => boolean, now: number): BackgroundJob[] {
  if (!jobs.some((j) => j.status === "running" && !owned(j))) return jobs;
  return jobs.map((j) => (j.status === "running" && !owned(j) ? { ...j, status: "lost" as const, endedAt: now } : j));
}

const jobsIn = (session: any): BackgroundJob[] => (Array.isArray(session?.jobs) ? session.jobs : []);

// Where an ended job's note shows: before the first message after the ones
// the chat has now (see planAnchor).
const endAnchor = (session: any): string => `at:${Array.isArray(session?.messages) ? session.messages.length : 0}`;

// Changes the session's jobs as their owner and tells the pages.
async function editJobs(sessionId: string, change: (session: any) => void): Promise<hub.Saved> {
  const saved = await hub.edit(sessionId, change);
  hub.publish({ type: "jobs", id: sessionId, data: { jobs: jobsIn(saved.session), revision: saved.revision } });
  return saved;
}

// The session's jobs, with lost ones marked (and written) first, each with
// the last lines of its output.
async function currentJobs(sessionId: string): Promise<BackgroundJob[]> {
  const session = await readSession(sessionId);
  if (!session) throw new ToolError("This chat isn't saved on the server, so it has no jobs");
  const jobs = jobsIn(session);
  const owned = (j: BackgroundJob) => stillOwned(sessionId, j);
  const settled = settleLost(jobs, owned, Date.now());
  if (settled === jobs) return jobs;
  const tails = new Map<string, string>();
  for (const j of settled) if (j.status === "lost" && j.tail === undefined) tails.set(j.id, await outputTail(sessionId, j.id));
  const { session: saved } = await editJobs(sessionId, (s) => {
    const anchor = endAnchor(s);
    s.jobs = settleLost(jobsIn(s), owned, Date.now()).map((j) =>
      j.status === "lost" && j.anchor === undefined ? { ...j, anchor, ...(tails.get(j.id) ? { tail: tails.get(j.id) } : {}) } : j,
    );
  });
  return jobsIn(saved);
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

// Starts `command` in `cwd` for the session and records it as running.
// Refused, with nothing started, when the chat already has the most running
// jobs it may. The caller has checked the folder and asked for approval.
export async function startJob(sessionId: string, command: string, cwd: string): Promise<BackgroundJob> {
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
    const shell = await startShell({ shell: SHELL, command, cwd, env, why: "jobs.start", outputFile });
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
    };
    const key = keyOf(sessionId, id);
    const entry: Live = { shell, stopping: false, finished: Promise.resolve(null) };
    live.set(key, entry);
    try {
      await editJobs(sessionId, (s) => {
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

// Writes how a job ended and tells the listeners. Null if the chat is gone.
async function finish(sessionId: string, jobId: string, end: ShellEnd): Promise<BackgroundJob | null> {
  const key = keyOf(sessionId, jobId);
  const stopped = live.get(key)?.stopping ?? false;
  live.delete(key);
  const tail = await outputTail(sessionId, jobId);
  // Set inside the edit; typed apart so the check after it isn't narrowed to null.
  let final = null as BackgroundJob | null;
  try {
    await editJobs(sessionId, (s) => {
      const anchor = endAnchor(s);
      s.jobs = jobsIn(s).map((j) => {
        if (j.id !== jobId) return j;
        final = { ...j, status: stopped ? "stopped" : "done", exitCode: end.code, signal: end.killedBy, endedAt: Date.now(), anchor, ...(tail ? { tail } : {}) };
        return final;
      });
    });
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 404)) log("jobs.endNotSaved", { session: sessionId, job: jobId, error: String((e as Error)?.message ?? e) });
    return null;
  }
  if (final) for (const listener of endListeners) listener(sessionId, final);
  return final;
}

// Stops a running job and everything it started: SIGTERM to its process
// group, then SIGKILL if it hasn't ended after stopGraceMs. Resolves with its
// final record once the end is written. A job that already ended is answered
// as it is. One running on another server that is still alive can't be
// stopped from here.
export async function stopJob(sessionId: string, jobId: string): Promise<BackgroundJob> {
  const job = findJob(await currentJobs(sessionId), jobId);
  if (job.status !== "running") return job;
  const entry = live.get(keyOf(sessionId, job.id));
  if (!entry) throw new ToolError(`Job ${job.id} runs on another wicho server (process ${job.owner.pid}); stop it there`);
  entry.stopping = true;
  entry.shell.kill("SIGTERM");
  const timer = setTimeout(() => entry.shell.kill("SIGKILL"), settings.stopGraceMs);
  try {
    return (await entry.finished) ?? { ...job, status: "stopped" };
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
  return { job, output: buf.subarray(0, taken).toString("utf8"), more: size - from - taken };
}
