import type { BackgroundJob } from "../../shared/types/index.ts";
import { formatDuration, jobEnd } from "./jobList";
import { folderName } from "./sessionFolder";

// What the jobs tab on the message box shows, from the open chat's own jobs
// (the session store's `jobs`, kept current by the server's jobs event). Only
// this chat's jobs; every chat's are in the sessions panel's section.

// The jobs still running, in the order the chat recorded them.
export const runningJobs = (jobs: BackgroundJob[]) => jobs.filter((j) => j.status === "running");

// The tab's word for the running jobs: "Jobs" while any runs, or null when
// none does. No count and no "running": the open list shows them. It stays
// "Jobs" for one or many, since no number is drawn to match.
export function jobsTabLabel(jobs: BackgroundJob[]): string | null {
  return runningJobs(jobs).length === 0 ? null : "Jobs";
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

// A row's mark on its left: a red mark when the job failed, none otherwise. A
// running job gets no spinner: it runs on its own, nothing waits on it.
export const jobMark = (j: BackgroundJob): "failed" | null => (isFailedJob(j) ? "failed" : null);

// When a job started, short for its row: the time alone on the day of `now`,
// with the date on another day.
export function startedShort(startedAt: number, now: number): string {
  const d = new Date(startedAt);
  const time: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
  return d.toDateString() === new Date(now).toDateString()
    ? d.toLocaleTimeString([], time)
    : d.toLocaleString([], { month: "short", day: "numeric", ...time });
}

// A row's grey second line: the folder's last part, when the job started and
// how long it ran (counting up to `now` while it runs), apart by " · ".
export const jobRowLine = (j: BackgroundJob, now: number) =>
  [folderName(j.cwd), startedShort(j.startedAt, now), formatDuration((j.endedAt ?? now) - j.startedAt)].join(" · ");

// One line of a job's details: its label, its value, whether the value is an
// id or a path, drawn in monospace, and whether it tells of a failure, drawn red.
export type JobDetail = { label: string; value: string; mono?: boolean; failed?: boolean };

// A group of a job's details under its heading.
export type JobDetailGroup = { title: "Status" | "Where"; lines: JobDetail[] };

// A job's details in the tab's list, holding only what its row doesn't already
// show: the row has the mark (running or failed), a failure's short end ("exit
// 2", "SIGKILL"), and the folder's last part, start time and run time. So the
// details have two groups: Status (the state only when the row doesn't say it,
// i.e. stopped, lost or a clean end; then when it ended) and Where (the full
// folder, job id, process). A value not recorded (older jobs have no process,
// a running job no end) is left out, and so is a group left empty.
export function jobDetailGroups(j: BackgroundJob): JobDetailGroup[] {
  const rowSaysState = j.status === "running" || (isFailedJob(j) && j.status !== "lost");
  const lines = (l: (JobDetail | null)[]) => l.filter((d): d is JobDetail => !!d);
  const groups: JobDetailGroup[] = [
    {
      title: "Status",
      lines: lines([
        rowSaysState ? null : { label: "State", value: endedHow(j), failed: isFailedJob(j) },
        j.endedAt !== null ? { label: "Ended", value: new Date(j.endedAt).toLocaleString() } : null,
      ]),
    },
    {
      title: "Where",
      lines: lines([
        { label: "cwd", value: j.cwd, mono: true },
        { label: "Job id", value: j.id, mono: true },
        j.process ? { label: "Process", value: `pid ${j.process.pid}`, mono: true } : null,
      ]),
    },
  ];
  return groups.filter((g) => g.lines.length > 0);
}

// How a job ended, or that it runs, in a sentence for its details.
function endedHow(j: BackgroundJob): string {
  if (j.status === "running") return "Running";
  if (j.status === "lost") return "Lost: its process is gone and left no word of how it ended";
  if (j.status === "stopped") return "Stopped on request";
  if (j.signal) return `Ended by the signal ${j.signal}`;
  return `Exited with code ${j.exitCode}`;
}
