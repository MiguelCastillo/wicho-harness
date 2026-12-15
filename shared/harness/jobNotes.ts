// What the model is told about its background jobs (backend/work/jobs.ts)
// when they end: a block in the chat update, the way threadsUpdate in
// planThread.ts tells it how its threads ended, and the words of the note the
// chat page shows for an ended job (jobNoteView). No React, no server code.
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

// What a job's note in the chat page shows (frontend JobNote): its status look,
// a heading, how it ended in a few words, and how long it ran (null when that
// isn't known: a lost job's end is only when it was found lost).
export interface JobNoteView {
  look: "running" | "done" | "failed" | "stopped";
  heading: string;
  ended: string;
  ranMs: number | null;
}

export function jobNoteView(job: BackgroundJob): JobNoteView {
  const ranMs = job.endedAt !== null && job.status !== "lost" ? Math.max(0, job.endedAt - job.startedAt) : null;
  switch (job.status) {
    case "running":
      return { look: "running", heading: "Background job running", ended: "", ranMs: null };
    case "done":
      if (job.exitCode === 0) return { look: "done", heading: "Background job finished", ended: "Exit code 0", ranMs };
      return {
        look: "failed",
        heading: "Background job failed",
        ended: job.exitCode !== null ? `Exit code ${job.exitCode}` : `Killed by ${job.signal}`,
        ranMs,
      };
    case "stopped":
      return { look: "stopped", heading: "Background job stopped", ended: job.signal ? `Stopped with ${job.signal}` : "Stopped", ranMs };
    case "lost":
      return { look: "stopped", heading: "Background job lost", ended: "The server that started it stopped, so how it ended isn't known", ranMs };
  }
}

export const JOBS_UPDATE_INTRO = "Background jobs that ended (each is reported once; read_job for more of the output):";

// A long command is clipped in the update; read_job names it whole.
export const JOB_COMMAND_MAX = 200;

const clipCommand = (command: string): string => {
  const one = command.replace(/\s*\n\s*/g, " ").trim();
  return one.length > JOB_COMMAND_MAX ? `${one.slice(0, JOB_COMMAND_MAX).trimEnd()}…` : one;
};

// Whether a message's update already told the model about this job.
const reportedIn = (history: Pick<ChatMessage, "update">[], id: string): boolean =>
  history.some((m) => !!m.update && m.update.includes(id));

// The jobs block for the next request: one line per ended job not yet
// reported in `history`, with its last output lines under it. Empty when there
// is none (a running job is never in it).
export function jobsUpdate(jobs: BackgroundJob[] | undefined, history: Pick<ChatMessage, "update">[]): string {
  const ended = (jobs ?? []).filter((j) => j.status !== "running" && !reportedIn(history, j.id));
  if (ended.length === 0) return "";
  return [
    JOBS_UPDATE_INTRO,
    ...ended.map(
      (j) =>
        `- ${j.id} ($ ${clipCommand(j.command)}): ${jobStatusText(j)}` +
        (j.tail ? `\n  Last lines:\n${j.tail.split("\n").map((l) => `    ${l}`).join("\n")}` : "\n  No output to show."),
    ),
  ].join("\n");
}

// An update without its jobs block, to compare with the next update's other parts.
export function withoutJobsUpdate(update: string): string {
  const at = update.indexOf(JOBS_UPDATE_INTRO);
  return at < 0 ? update : update.slice(0, at).trimEnd();
}
