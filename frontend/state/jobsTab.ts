import type { BackgroundJob } from "../../shared/types/index.ts";
import { jobEnd } from "./jobList";

// What the jobs tab on the message box shows, from the open chat's own jobs
// (the session store's `jobs`, kept current by the server's jobs event). Only
// this chat's jobs; every chat's are in the sessions panel's section.

// The jobs still running, in the order the chat recorded them.
export const runningJobs = (jobs: BackgroundJob[]) => jobs.filter((j) => j.status === "running");

// The tab's words for the running jobs, or null when none runs.
export function jobsTabLabel(jobs: BackgroundJob[]): string | null {
  const n = runningJobs(jobs).length;
  if (n === 0) return null;
  return n === 1 ? "1 job running" : `${n} jobs running`;
}

// Whether a job failed, as the tab counts it: it ended by itself with a
// nonzero exit or by a signal, or it is lost (its process is gone with no word
// of how it ended). A job stopped on request ("stopped") is not a failure.
export const isFailedJob = (j: BackgroundJob) =>
  j.status === "lost" || (j.status === "done" && ((j.exitCode !== null && j.exitCode !== 0) || !!j.signal));

// The failed jobs the user hasn't seen yet: not among the ids in `seen`.
export const unseenFailures = (jobs: BackgroundJob[], seen: ReadonlySet<string>) =>
  jobs.filter((j) => isFailedJob(j) && !seen.has(j.id));

// The tab's words for failed jobs not seen yet, or null when there are none.
export const failedLabel = (n: number): string | null => (n === 0 ? null : `${n} failed`);

// How a failed job ended, in a few words for its line: "exit 2", "SIGKILL",
// or "lost".
export const failedEnd = (j: BackgroundJob) => (j.status === "lost" ? "lost" : jobEnd(j) || "failed");

// A job's details in the tab's list, one "label: value" line each; a value
// not recorded (older jobs have no process, a running job no end) is left out.
export function jobDetailLines(j: BackgroundJob): [string, string][] {
  const lines: [string, string | null][] = [
    ["Job id", j.id],
    ["Folder", j.cwd],
    ["Started", new Date(j.startedAt).toLocaleString()],
    ["Process", j.process ? `pid ${j.process.pid}` : null],
    ["Ended", j.endedAt !== null ? new Date(j.endedAt).toLocaleString() : null],
    ["How", isFailedJob(j) ? endedHow(j) : null],
  ];
  return lines.filter((l): l is [string, string] => !!l[1]);
}

// A failed job's end, in a sentence for its details.
function endedHow(j: BackgroundJob): string {
  if (j.status === "lost") return "Lost: its process is gone and left no word of how it ended";
  if (j.signal) return `Ended by the signal ${j.signal}`;
  return `Exited with code ${j.exitCode}`;
}
