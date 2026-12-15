import type { JobListItem } from "../../shared/api";

// How the jobs panel sorts a job: its saved status, with "done" split by how it
// ended, and a running job no live server watches as "orphaned".
export type JobState = "running" | "orphaned" | "done" | "failed" | "stopped" | "lost";

export function jobState(j: JobListItem): JobState {
  switch (j.status) {
    case "running":
      return j.orphaned ? "orphaned" : "running";
    case "done":
      return j.exitCode === 0 && !j.signal ? "done" : "failed";
    case "stopped":
    case "lost":
      return j.status;
    default:
      // A status a newer server added: shown as it is not known how it ended.
      return "lost";
  }
}

// The panel's filter: which jobs it shows. In progress is the default; a lost
// job counts as in progress, as it is shown as orphaned.
export type JobFilter = "inProgress" | "done" | "failed" | "all";
export const DEFAULT_JOB_FILTER: JobFilter = "inProgress";

const FILTER_STATES: Record<Exclude<JobFilter, "all">, JobState[]> = {
  inProgress: ["running", "orphaned", "lost"],
  done: ["done"],
  failed: ["failed", "stopped"],
};

export const inFilter = (j: JobListItem, f: JobFilter) => f === "all" || FILTER_STATES[f].includes(jobState(j));

// Whether the panel offers Stop: the job's process may still run. Not on a
// lost job, though it is shown as orphaned: its process is gone.
export const canStop = (j: JobListItem) => j.status === "running";

// A length of time, to the second under an hour: "42s", "5m 03s", "2h 05m", "3d 4h".
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

// How long it ran: until it ended, or until `now` while it runs.
export const jobDuration = (j: JobListItem, now: number) => formatDuration((j.endedAt ?? now) - j.startedAt);

// How it ended, in a few words: "exit 1", "SIGTERM", "" while it runs or when
// nothing says (a lost job).
export function jobEnd(j: Pick<JobListItem, "signal" | "exitCode">): string {
  if (j.signal) return j.signal;
  if (j.exitCode !== null) return `exit ${j.exitCode}`;
  return "";
}
