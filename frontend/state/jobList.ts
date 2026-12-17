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

// The panel's filter: which jobs it shows, as a set of checked buckets —
// several at once. All checked shows everything; none checked shows nothing.
// In progress is the default; a lost job counts as in progress, as it is shown
// as orphaned.
export type JobBucket = "inProgress" | "done" | "failed";
export const JOB_BUCKETS: JobBucket[] = ["inProgress", "done", "failed"];
export const DEFAULT_JOB_BUCKETS: JobBucket[] = ["inProgress"];

// Which states sit under each bucket.
const BUCKET_STATES: Record<JobBucket, JobState[]> = {
  inProgress: ["running", "orphaned", "lost"],
  done: ["done"],
  failed: ["failed", "stopped"],
};

// The bucket a state belongs to; every state sits under exactly one.
export const bucketOf = (state: JobState): JobBucket => JOB_BUCKETS.find((b) => BUCKET_STATES[b].includes(state))!;

// The bucket's word, for the filter's rows and the closed button's label.
export const BUCKET_LABELS: Record<JobBucket, string> = {
  inProgress: "In progress",
  done: "Done",
  failed: "Failed",
};

// Whether a job shows under a set of checked buckets: its state is under any
// one of them.
export const matchesBuckets = (j: JobListItem, checked: JobBucket[]) => checked.includes(bucketOf(jobState(j)));

// How many jobs sit under each bucket, whatever is checked.
export function bucketCounts(jobs: JobListItem[]): Record<JobBucket, number> {
  const counts: Record<JobBucket, number> = { inProgress: 0, done: 0, failed: 0 };
  for (const j of jobs) counts[bucketOf(jobState(j))] += 1;
  return counts;
}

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
