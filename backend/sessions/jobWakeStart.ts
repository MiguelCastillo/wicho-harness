// The real side of a job wake (backend/work/jobWake.ts decides when one is
// owed; this starts it): one conversation entry holding the ended job's line,
// as the chat update says it, and the job's when-done note, then a run through
// the same starter a chat message uses (runStart's startTurnFromOptions), so
// the run is built from the session's stored connection and model, never from
// anything a page holds. The entry goes in with the run (the turn adds it as
// its message); nothing is written before the run has begun, and a chat with
// no stored connection or model, or no session, is refused plainly (409
// "no model", 404) and left as it is.
//
// The run's own chat update carries the job's line (the turn's update says the
// job ended), so the job is not reported again on the user's next message
// (jobReported in shared/harness/jobNotes.ts), and a wake queued while a
// message was on its way is dropped by the alreadyReported check.
//
// startJobWakes installs the listeners with these real deps; api/plugin.ts
// calls it at server start, next to the job and run recovery. The message
// command calls noteUserMessage here, which reaches the installed state.

import type { BackgroundJob } from "../../shared/types/index.ts";
import { jobReported, jobWakeEntry } from "../../shared/harness/index.ts";
import { HttpError } from "../api/http.ts";
import { installJobWakes, type JobWakeDeps, type JobWakeHandle } from "../work/jobWake.ts";
import { fileRunStore, holderOf } from "./runRecord.ts";
import * as runners from "./runners.ts";
import { startTurnFromOptions, storedModel } from "./runStart.ts";
import { readSession } from "./sessionFile.ts";

// Starts the wake reply for an ended job: the entry (jobWakeEntry) as the
// turn's message, tools on (the follow-up work runs commands), everything
// else the chat's stored environment. `deps` are the runner's, for tests.
export async function startJobWake(sessionId: string, job: BackgroundJob, deps: runners.RunnerDeps = {}): Promise<void> {
  const disk = await readSession(sessionId);
  if (!disk) throw new HttpError(404, "No such session");
  // The stored connection and model, or the plain refusal (nothing written).
  const { connectorId, model } = storedModel(disk);
  await startTurnFromOptions(sessionId, jobWakeEntry(job), { connectorId, model, toolsOn: true, modelOptions: {}, planning: false }, deps);
}

// The real deps of a wake: this server starts the reply when it owns the
// chat's session — no run record, a dead one, or one whose owner is this
// server (a live run on another server owns the session file, and its server
// reports the job to the user's next message either way).
export const jobWakeDeps = (): JobWakeDeps => ({
  start: startJobWake,
  isRunning: (sessionId) => runners.isRunning(sessionId),
  owns: async (sessionId) => {
    if (runners.isRunning(sessionId)) return true;
    const holder = holderOf(await fileRunStore.read(sessionId));
    return holder === null || holder.mine;
  },
  alreadyReported: async (sessionId, job) => {
    const session = await readSession(sessionId);
    return jobReported(Array.isArray(session?.messages) ? session.messages : [], job.id);
  },
  onRunEnd: runners.onRunEnd,
});

// The installed listeners, once startJobWakes has run; null before it (a test
// server that never installs wakes, or before start-up has reached it).
let handle: JobWakeHandle | null = null;

// Installs the wake listeners with the real deps (api/plugin.ts, at server
// start). The handle's noteUserMessage is kept for the `message` command.
export function startJobWakes(): JobWakeHandle {
  handle = installJobWakes(jobWakeDeps());
  return handle;
}

// A user message was sent in a chat (the `message` command): the chat's
// wakes-in-a-row count starts again. Nothing when no wakes are installed.
export function noteUserMessage(sessionId: string): void {
  handle?.noteUserMessage(sessionId);
}