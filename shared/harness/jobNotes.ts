// What the model is told about its background jobs (backend/work/jobs.ts)
// when they end: a block in the chat update, the way threadsUpdate in
// planThread.ts tells it how its threads ended. No React, no server code.
//
// Each ended job is reported once: a job whose id is already in the update of
// a message of the chat's history was reported, and is left out from then on.
// The history is saved in session.json, so this holds across restarts. The
// block goes last in the update, and the update is compared with the last one
// the model saw without it (withoutJobsUpdate), so the rest of the update isn't
// sent again only because the jobs block came and went.

import type { BackgroundJob, ChatMessage } from "../types/index.ts";

// How a job stands, in a few words for the model. `orphaned`: it runs with no
// wicho server watching it (backend/work/jobs.ts).
export function jobStatusText(job: BackgroundJob, orphaned = false): string {
  switch (job.status) {
    case "running":
      return orphaned ? "running, orphaned: no wicho server watches it, but stop_job can still stop it" : "running";
    case "done":
      return job.exitCode !== null ? `ended, exit code ${job.exitCode}` : `ended, killed by ${job.signal}`;
    case "stopped":
      return `stopped${job.signal ? ` (${job.signal})` : ""}`;
    case "lost":
      return "lost: the server that started it stopped, so how it ended isn't known";
  }
}

export const JOBS_UPDATE_INTRO = "Background jobs that ended (each is reported once; read_job for more of the output):";

// A long command is clipped in the update; read_job names it whole.
export const JOB_COMMAND_MAX = 200;

const clipCommand = (command: string): string => {
  const one = command.replace(/\s*\n\s*/g, " ").trim();
  return one.length > JOB_COMMAND_MAX ? `${one.slice(0, JOB_COMMAND_MAX).trimEnd()}…` : one;
};

// One ended job's line: how it ended, with its last lines under it. The chat
// update and a wake entry (jobWakeEntry) say a job the same way.
const jobLine = (j: BackgroundJob): string =>
  `- ${j.id} ($ ${clipCommand(j.command)}): ${jobStatusText(j)}` +
  (j.tail ? `\n  Last lines:\n${j.tail.split("\n").map((l) => `    ${l}`).join("\n")}` : "\n  No output to show.");

// Whether a message's update already told the model about this job. The wake
// reply's own entry counts: its update carries the job's line (see jobWake.ts).
export const jobReported = (history: Pick<ChatMessage, "update">[], id: string): boolean =>
  history.some((m) => !!m.update && m.update.includes(id));

// The jobs block for the next request: one line per ended job not yet
// reported in `history`, with its last output lines under it. Empty when there
// is none (a running job is never in it).
export function jobsUpdate(jobs: BackgroundJob[] | undefined, history: Pick<ChatMessage, "update">[]): string {
  const ended = (jobs ?? []).filter((j) => j.status !== "running" && !jobReported(history, j.id));
  if (ended.length === 0) return "";
  return [JOBS_UPDATE_INTRO, ...ended.map(jobLine)].join("\n");
}

// The conversation entry a wake reply starts with (backend/work/jobWake.ts):
// the ended job's line, as the chat update says it, and the note the job was
// started with. The wake run's own chat update carries the job's line too, so
// the next message does not report it again (jobReported finds it there).
export const JOB_WAKE_INTRO = "A background job you started in this chat has ended:";

export function jobWakeEntry(job: BackgroundJob): string {
  const note = job.whenDone ? `\n\nWhen done: ${job.whenDone}` : "";
  return `${JOB_WAKE_INTRO}\n${jobLine(job)}${note}`;
}

// A wake entry read back (the chat's small line, frontend's JobWakeLine):
// the job, how it ended and the when-done note. The entry's output tail is
// left out; the jobs tab and read_job hold it.
export type JobWakeInfo = { jobId: string; command: string; status: string; whenDone: string | null };

// Whether a message's text is a wake entry: jobWakeEntry made it, so its text
// starts with the intro. The page draws such a message as a small line, not a
// user bubble (JobWakeLine); nothing else in the app starts a message with it.
export const isJobWakeEntry = (text: string | undefined): boolean =>
  typeof text === "string" && text.startsWith(JOB_WAKE_INTRO);

// The parts of a wake entry the small line names. Null when the text is not a
// wake entry or its job line doesn't parse: an unknown shape is then drawn as
// "the job ended" and nothing more, never as if it were known. The note is a
// line of its own (jobWakeEntry joins it to one line); the entry's indented
// tail lines can't start with it.
export function parseJobWakeEntry(text: string): JobWakeInfo | null {
  if (!isJobWakeEntry(text)) return null;
  const lines = text.slice(JOB_WAKE_INTRO.length).replace(/^\n/, "").split("\n");
  const head = /^- (\S+) \(\$ (.*?)\): (.*)$/.exec(lines[0] ?? "");
  if (!head) return null;
  const note = lines.find((l) => l.startsWith("When done: "));
  return { jobId: head[1], command: head[2], status: head[3], whenDone: note ? note.slice("When done: ".length) : null };
}

// An update without its jobs block, to compare with the next update's other parts.
export function withoutJobsUpdate(update: string): string {
  const at = update.indexOf(JOBS_UPDATE_INTRO);
  return at < 0 ? update : update.slice(0, at).trimEnd();
}
