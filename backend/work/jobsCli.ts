// `npm run jobs -- list [--all]` (or `node backend/work/jobsCli.ts list` from
// anywhere): the background jobs wicho started, from every chat and every
// server, as the data folder's jobs.json lists them (jobRegistry.ts). For a
// terminal outside wicho, whether or not a server is running.
//
// Each row says what the file recorded and what the OS says now: a job
// recorded as running whose process is gone, or a process still alive under a
// job recorded as ended, shows as such. A process is the job's own only when a
// process with its pid has the start time it was recorded with
// (io/processInfo.ts); a pid alone may have been reused.
//
// `stop <job>` and `stop --all` end jobs the way a server's stop does
// (stopJob in jobs.ts): SIGTERM to the job's process group, then SIGKILL if
// the group is still there after the stop grace setting. A group is signalled
// only while the job's own process is the one recorded.
//
// It only reads: it never writes jobs.json or a session file. A stopped job's
// own shell writes its end file, and the server that watches it, or the next
// one to look at its chat, records the end. Jobs recorded before their start
// details existed are not in jobs.json, so they are not listed and can't be
// stopped from here.

import type { JobRegistryEntry, JobServer } from "../../shared/types/index.ts";
import { processStartTime } from "../io/processInfo.ts";
import { jobRegistryFile, readRegistryFile } from "./jobRegistry.ts";
import { jobSettings } from "./jobs.ts";

export const USAGE = [
  "Usage: npm run jobs -- <command>",
  "  list                  the jobs not recorded as ended, and lost ones, newest first",
  "  list --all            every recorded job, ended ones too",
  "  stop <job>            stop one job; <chat-id>:<job-id> when its id is in more than one chat",
  "  stop --all            stop every job not recorded as ended, and any ended one still alive",
  "  stop ... --dry-run    say what would be stopped, without signalling",
].join("\n");

// What the OS says about a job's process now. "live": a process has its pid
// and its recorded start time; "gone": no process has its pid; "pid reused":
// a process has its pid but started at another time, so it is not the job's;
// "unknown": a process has its pid, but the job was recorded without a start
// time, so there is no telling.
export type ProcessState = "live" | "gone" | "pid reused" | "unknown";

export async function processState(p: JobRegistryEntry["process"]): Promise<ProcessState> {
  const now = await processStartTime(p.pid);
  if (now === null) return "gone";
  if (p.osStartTime === null) return "unknown";
  return now === p.osStartTime ? "live" : "pid reused";
}

// A status this version doesn't know counts as not ended, so it is shown.
const ENDED: ReadonlySet<string> = new Set(["done", "stopped", "lost"]);
export const isEnded = (e: JobRegistryEntry) => ENDED.has(e.status);

// Whether plain `list` shows the job: not ended, or lost (its process went
// without word of how it ended), the same jobs the panel shows as in progress.
export const isListed = (e: JobRegistryEntry) => !isEnded(e) || e.status === "lost";

export interface ListRow {
  job: string;
  status: string;
  process: string;
  started: string;
  chat: string;
  server: string;
  command: string;
}

const COMMAND_MAX = 60;

// The command on one line, cut to `max` characters with an ellipsis.
export function clip(text: string, max = COMMAND_MAX): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const two = (n: number) => String(n).padStart(2, "0");

// Local time, to the second.
export function localTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

// host:port, then the version and commit when known. Port 0 is a server that
// hadn't said which port it listens on.
export function serverLabel(s: JobServer): string {
  const where = `${s.hostname}:${s.port || "?"}`;
  const build = [s.version ? `v${s.version}` : null, s.commit].filter(Boolean).join(" ");
  return build ? `${where} ${build}` : where;
}

// The rows to show, newest first: the jobs not recorded as ended plus lost
// ones, or all of them with `all`. Asks the OS about each job's process.
export async function listRows(entries: JobRegistryEntry[], all: boolean): Promise<ListRow[]> {
  const shown = entries.filter((e) => all || isListed(e)).sort((a, b) => b.startedAt - a.startedAt);
  return Promise.all(
    shown.map(async (e) => ({
      job: e.id,
      status: e.status,
      process: `${await processState(e.process)} (pid ${e.process.pid})`,
      started: localTime(e.startedAt),
      chat: e.sessionId,
      server: serverLabel(e.startedBy),
      command: clip(e.command),
    })),
  );
}

// The header line, column by column in the order shown.
const HEADER: ListRow = { job: "JOB", status: "STATUS", process: "PROCESS", started: "STARTED", chat: "CHAT", server: "STARTED BY", command: "COMMAND" };
const COLUMNS = Object.keys(HEADER) as (keyof ListRow)[];

// The rows as a table with a header line, columns padded to line up (the last
// one, the command, is not padded).
export function table(rows: ListRow[]): string {
  const lines = [HEADER, ...rows];
  const widths = COLUMNS.map((key) => Math.max(...lines.map((l) => l[key].length)));
  return lines
    .map((l) => COLUMNS.map((key, i) => (i === COLUMNS.length - 1 ? l[key] : l[key].padEnd(widths[i]))).join("  "))
    .join("\n");
}

// jobs.json's entries, or null after saying why it can't be read.
async function readEntries(err: (s: string) => void): Promise<JobRegistryEntry[] | null> {
  try {
    return (await readRegistryFile()).jobs;
  } catch (e) {
    err(`Can't read ${jobRegistryFile()}: ${String((e as Error)?.message ?? e)}`);
    return null;
  }
}

async function list(options: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const unknown = options.filter((o) => o !== "--all");
  if (unknown.length) {
    err(`Unknown option for list: ${unknown.join(" ")}\n${USAGE}`);
    return 2;
  }
  const all = options.includes("--all");
  const file = jobRegistryFile();
  const entries = await readEntries(err);
  if (!entries) return 1;
  const rows = await listRows(entries, all);
  if (rows.length) out(table(rows));
  else out(all ? `No jobs recorded in ${file}.` : `No jobs recorded as running or lost in ${file}. Add --all to see ended ones.`);
  return 0;
}

// How stop reaches a process group: a named, replaceable setting so tests can
// swap in a fake (setGroupSignals) and put the real one back (resetGroupSignals).
export interface GroupSignals {
  // Sends `signal` to every process in the group. False when there is no such
  // group; throws when it can't be signalled (EPERM).
  send(pgid: number, signal: NodeJS.Signals): boolean;
  // Whether any process is still in the group.
  alive(pgid: number): boolean;
}

export const realGroupSignals: GroupSignals = {
  send(pgid, signal) {
    try {
      process.kill(-pgid, signal);
      return true;
    } catch (e: any) {
      if (e?.code === "ESRCH") return false;
      throw e;
    }
  },
  alive(pgid) {
    try {
      process.kill(-pgid, 0);
      return true;
    } catch (e: any) {
      return e?.code === "EPERM";
    }
  },
};

let groups: GroupSignals = realGroupSignals;

// Returns the signals it replaced, so a fake can put back whatever was there.
export function setGroupSignals(next: GroupSignals): GroupSignals {
  const previous = groups;
  groups = next;
  return previous;
}

export function resetGroupSignals(): void {
  groups = realGroupSignals;
}

// How stop waits, each a named setting. The wait after SIGTERM is the jobs'
// own stop grace (jobSettings().stopGraceMs), so a job gets the same time to
// end as a stop from wicho gives it.
export interface StopSettings {
  // How often a signalled group is checked for having ended.
  pollMs: number;
  // How long after SIGKILL a group may take to go before it counts as still alive.
  killWaitMs: number;
}

export const DEFAULT_STOP_SETTINGS: StopSettings = { pollMs: 100, killWaitMs: 2_000 };

let stopSettings: StopSettings = { ...DEFAULT_STOP_SETTINGS };

// Returns the settings it replaced, so a caller can put them back.
export function setStopSettings(next: Partial<StopSettings>): StopSettings {
  const previous = stopSettings;
  stopSettings = { ...stopSettings, ...next };
  return previous;
}

// What a stop did to one job. "stopped": the group ended after SIGTERM;
// "killed": it ended after SIGKILL; "already gone": no process had its pid, or
// its group was gone by the time it was signalled; "skipped: pid reused": a
// process has its pid but another start time, so it isn't the job's and the
// job is gone; "skipped: no start time recorded": a process has its pid but it
// can't be told to be the job's, so it was left alone; "still alive": the
// group was there after SIGKILL and the wait; "failed": it couldn't be
// signalled (the message says why). With --dry-run, "would stop" stands for a
// live job.
export type StopOutcome =
  | "stopped"
  | "killed"
  | "already gone"
  | "skipped: pid reused"
  | "skipped: no start time recorded"
  | "still alive"
  | "failed"
  | "would stop";

export interface StopResult {
  entry: JobRegistryEntry;
  outcome: StopOutcome;
  // Why it failed, for "failed".
  detail?: string;
}

// Outcomes that leave a process that may be the job's running: the command
// exits nonzero when any job ends with one.
const LEFT_ALIVE: ReadonlySet<StopOutcome> = new Set(["skipped: no start time recorded", "still alive", "failed"]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Whether the group is gone within `ms`, checking every pollMs.
async function groupEnds(pgid: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    if (!groups.alive(pgid)) return true;
    if (Date.now() >= until) return false;
    await sleep(Math.min(stopSettings.pollMs, Math.max(0, until - Date.now())));
  }
}

const NOT_LIVE: Record<Exclude<ProcessState, "live">, StopOutcome> = {
  gone: "already gone",
  "pid reused": "skipped: pid reused",
  unknown: "skipped: no start time recorded",
};

// Stops one job (see the top of this file), or with `dryRun` only says
// whether it would be signalled.
export async function stopEntry(entry: JobRegistryEntry, dryRun: boolean): Promise<StopResult> {
  const p = entry.process;
  const state = await processState(p);
  if (state !== "live") return { entry, outcome: NOT_LIVE[state] };
  if (dryRun) return { entry, outcome: "would stop" };
  try {
    if (!groups.send(p.pgid, "SIGTERM")) return { entry, outcome: "already gone" };
    if (await groupEnds(p.pgid, jobSettings().stopGraceMs)) return { entry, outcome: "stopped" };
    // The job's process may have ended while others in its group remain; a
    // process with its pid and another start time means the group isn't the job's.
    const now = await processStartTime(p.pid);
    if (now !== null && now !== p.osStartTime) return { entry, outcome: "skipped: pid reused" };
    if (!groups.send(p.pgid, "SIGKILL")) return { entry, outcome: "stopped" };
    return { entry, outcome: (await groupEnds(p.pgid, stopSettings.killWaitMs)) ? "killed" : "still alive" };
  } catch (e) {
    return { entry, outcome: "failed", detail: String((e as Error)?.message ?? e) };
  }
}

// The entries a stop argument names: `<chat-id>:<job-id>`, or a job id alone.
function named(entries: JobRegistryEntry[], arg: string): JobRegistryEntry[] {
  const colon = arg.indexOf(":");
  if (colon < 0) return entries.filter((e) => e.id === arg);
  const sessionId = arg.slice(0, colon);
  const id = arg.slice(colon + 1);
  return entries.filter((e) => e.sessionId === sessionId && e.id === id);
}

const resultLine = (r: StopResult) =>
  `${r.entry.id} (chat ${r.entry.sessionId}, pid ${r.entry.process.pid}): ${r.outcome}${r.detail ? `: ${r.detail}` : ""}`;

// "3 jobs: 1 stopped, 2 already gone", the outcomes in the order they first appear.
export function totalLine(results: StopResult[]): string {
  const counts = new Map<StopOutcome, number>();
  for (const r of results) counts.set(r.outcome, (counts.get(r.outcome) ?? 0) + 1);
  const parts = [...counts].map(([outcome, n]) => `${n} ${outcome}`);
  return `${results.length} ${results.length === 1 ? "job" : "jobs"}: ${parts.join(", ")}`;
}

async function stop(options: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const dryRun = options.includes("--dry-run");
  const all = options.includes("--all");
  const unknown = options.filter((o) => o.startsWith("--") && o !== "--dry-run" && o !== "--all");
  const ids = options.filter((o) => !o.startsWith("--"));
  if (unknown.length) {
    err(`Unknown option for stop: ${unknown.join(" ")}\n${USAGE}`);
    return 2;
  }
  if (all ? ids.length > 0 : ids.length !== 1) {
    err(`stop takes one job, or --all\n${USAGE}`);
    return 2;
  }
  const file = jobRegistryFile();
  const entries = await readEntries(err);
  if (!entries) return 1;
  let targets: JobRegistryEntry[];
  if (all) {
    // Not ended, or ended but its process still the job's.
    const live = await Promise.all(entries.map(async (e) => !isEnded(e) || (await processState(e.process)) === "live"));
    targets = entries.filter((_, i) => live[i]).sort((a, b) => b.startedAt - a.startedAt);
    if (!targets.length) {
      out(`No jobs to stop in ${file}.`);
      return 0;
    }
  } else {
    targets = named(entries, ids[0]);
    if (!targets.length) {
      err(`No job ${ids[0]} in ${file}.`);
      return 1;
    }
    if (targets.length > 1) {
      const matches = targets.map((e) => `  ${e.sessionId}:${e.id}  ${e.status}  ${clip(e.command)}`);
      err([`Job ${ids[0]} is in more than one chat; name one as <chat-id>:<job-id>:`, ...matches].join("\n"));
      return 1;
    }
  }
  const results = await Promise.all(targets.map((e) => stopEntry(e, dryRun)));
  for (const r of results) out(resultLine(r));
  out(dryRun ? `${totalLine(results)} (dry run: nothing was signalled)` : totalLine(results));
  return !dryRun && results.some((r) => LEFT_ALIVE.has(r.outcome)) ? 1 : 0;
}

// Runs one command line (without node and the script) and returns the exit
// code: 0 when it did what was asked, 1 when it couldn't (for stop: a job
// may still be alive), 2 for a command line it doesn't understand (usage printed).
export async function main(args: string[], out: (s: string) => void = console.log, err: (s: string) => void = console.error): Promise<number> {
  const [command, ...rest] = args;
  if (command === "list") return list(rest, out, err);
  if (command === "stop") return stop(rest, out, err);
  err(command ? `Unknown command: ${command}\n${USAGE}` : USAGE);
  return 2;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
