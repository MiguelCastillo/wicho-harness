// Waking a chat when a background job it started with a when-done note ends.
//
// start_job's `when_done` asks for a short reply once the job ends, so the
// follow-up work (a rebuild, a worktree cleanup) happens without waiting for
// the user's next message. This module decides whether and when such a wake is
// owed; the wake reply itself — the conversation entry it adds and the run it
// starts with the chat's stored connection and model — is built elsewhere and
// arrives here as the `start` dependency.
//
// A job end is heard through onJobEnd (work/jobs.ts), which fires on the server
// that watched the job end, after its end is saved, for jobs this server
// started and for jobs it took over from another. A wake is queued only when:
//   - the job carries a when-done note (`whenDone`), and
//   - it was not started by a plan step (a step must read its job before it
//     finishes, so a wake there would race the step; see origin.stepId), and
//   - this server owns the chat's session, so it is the one that starts the
//     reply with the stored environment.
// The queued wake starts at once when no reply is running in the chat, or when
// the running reply ends. It is dropped, and not started, when a message of the
// chat has since reported the job (its chat update already says it ended), so
// the wake never repeats what the user's next message will say.
//
// To stop a loop — a wake reply that starts another when-done job that ends
// into another wake — the chat's wakes-in-a-row count is capped by the
// maxWakesInARow job setting (default 3). A user message sent in the chat
// resets the count (noteUserMessage), which is also when a wake is dropped as
// already reported.
//
// Each job wakes at most once: its chat/job id is remembered in `started`.
//
// Nothing here starts a reply or writes a session; it only decides and calls
// `start`. installJobWakes wires the listeners; the real `start`, `owns`,
// `alreadyReported`, `isRunning` and `onRunEnd` are provided by the caller (the
// server start), and tests pass fakes.

import type { BackgroundJob } from "../../shared/types/index.ts";
import { jobSettings, onJobEnd } from "./jobs.ts";
import { log } from "../platform/log.ts";

export interface JobWakeDeps {
  // Starts the wake reply for a chat about an ended job. The real one adds the
  // conversation entry and runs the chat's stored connection and model, refusing
  // plainly and writing nothing when either is missing.
  start: (sessionId: string, job: BackgroundJob) => Promise<void>;
  // Whether a reply or a plan is running in the chat right now.
  isRunning: (sessionId: string) => boolean;
  // Whether this server owns the chat's session (no other server is running
  // it), so this is the one that starts the wake reply.
  owns: (sessionId: string) => boolean | Promise<boolean>;
  // Whether a message of the chat already reported this job's end, so a wake
  // would say it a second time.
  alreadyReported: (sessionId: string, job: BackgroundJob) => boolean | Promise<boolean>;
  // Subscribes to runs ending in any chat; returns the way to stop listening.
  onRunEnd: (listener: (sessionId: string) => void) => () => void;
}

// The wakes a chat is owed, and how far it has gone. Held in memory: a restart
// loses a queued wake, and the chat update reports the job on the user's next
// message either way.
export interface WakeState {
  // Jobs waiting for a running reply to end, by chat.
  pending: Map<string, BackgroundJob[]>;
  // Wake replies started in a row without a user message, by chat.
  streak: Map<string, number>;
  // `${chat}/${job}` already woken, so a job wakes at most once.
  started: Set<string>;
}

export const newWakeState = (): WakeState => ({ pending: new Map(), streak: new Map(), started: new Set() });

const keyOf = (sessionId: string, jobId: string): string => `${sessionId}/${jobId}`;

// Whether a job that just ended owes a wake: it carries a when-done note and
// was not started by a plan step.
const owesWake = (job: BackgroundJob): boolean => !!job.whenDone && !job.origin?.stepId;

// Starts the wake reply for an ended job, unless it was woken already, the chat
// doesn't owe one, this server doesn't own the chat, a message has since
// reported the job, or the chat has hit its cap of wakes in a row.
async function startWake(sessionId: string, job: BackgroundJob, deps: JobWakeDeps, state: WakeState): Promise<void> {
  const key = keyOf(sessionId, job.id);
  if (state.started.has(key)) return;
  if (!owesWake(job)) return;
  if (!(await deps.owns(sessionId))) return;
  if (await deps.alreadyReported(sessionId, job)) return;
  const max = jobSettings().maxWakesInARow;
  const streak = state.streak.get(sessionId) ?? 0;
  if (streak >= max) {
    log("jobWake.cap", { session: sessionId, job: job.id, max });
    return;
  }
  state.started.add(key);
  state.streak.set(sessionId, streak + 1);
  try {
    await deps.start(sessionId, job);
  } catch (e) {
    log("jobWake.startFailed", { session: sessionId, job: job.id, error: String((e as Error)?.message ?? e) });
  }
}

// A job ended in a chat: queue the wake if a reply is running (it starts when
// that reply ends), else start it now.
export async function handleJobEnd(sessionId: string, job: BackgroundJob, deps: JobWakeDeps, state: WakeState): Promise<void> {
  if (!owesWake(job)) return;
  if (!(await deps.owns(sessionId))) return;
  if (deps.isRunning(sessionId)) {
    const queued = state.pending.get(sessionId) ?? [];
    queued.push(job);
    state.pending.set(sessionId, queued);
    return;
  }
  await startWake(sessionId, job, deps, state);
}

// A reply or plan ended in a chat: start the wake it was waiting for, if no
// reply is running now (a queued user message may have started one, and that
// reply's end will call this again).
export async function handleRunEnd(sessionId: string, deps: JobWakeDeps, state: WakeState): Promise<void> {
  const queued = state.pending.get(sessionId);
  if (!queued?.length) return;
  if (deps.isRunning(sessionId)) return;
  const job = queued.shift()!;
  if (!queued.length) state.pending.delete(sessionId);
  await startWake(sessionId, job, deps, state);
}

// A user message was sent in a chat: the wakes-in-a-row count starts again.
export function noteUserMessage(sessionId: string, state: WakeState): void {
  state.streak.set(sessionId, 0);
}

// What the installation gives back: the way to stop listening, and the way the
// `message` command resets a chat's wakes-in-a-row count (a user message
// arrived; the cap starts again, and a wake the message made stale is dropped
// by the alreadyReported check instead).
export interface JobWakeHandle {
  stop: () => void;
  noteUserMessage: (sessionId: string) => void;
}

// Listens for job ends and run ends, and queues or starts the wakes they owe.
export function installJobWakes(deps: JobWakeDeps): JobWakeHandle {
  const state = newWakeState();
  const offJob = onJobEnd((sessionId, job) => {
    void handleJobEnd(sessionId, job, deps, state);
  });
  const offRun = deps.onRunEnd((sessionId) => {
    void handleRunEnd(sessionId, deps, state);
  });
  return {
    stop: () => {
      offJob();
      offRun();
    },
    noteUserMessage: (sessionId: string) => noteUserMessage(sessionId, state),
  };
}