// What a server does at start-up with the chats a restart left cut off.
//
//  1. Every session whose run record has a dead owner is settled as
//     interrupted (platform/restart.ts): the running step goes back to
//     pending with its note, the cut-off reply is marked, the queue stays
//     paused. A record whose owner is alive — another server's live run — is
//     left untouched, now and always.
//  2. What can go on, goes on, the way Continue would:
//       - a plan with unfinished steps is started again where it is (never
//         moved to a thread). A step that was running mid-reply was settled
//         with the "app restarted" stop, so runPlan picks it up where it
//         stopped (its own history and the restart's note, no new "Do step
//         N"); one that can't be picked up (pickUpAt) starts over;
//       - a cut-off chat reply is sent again, its text cut off as Resend
//         would cut it (the last assistant message carries cutOff).
//
// Never an invented choice. Only what the session itself holds: its stored
// connection and model (buildEnv reads those and refuses anything else), and
// the saved switches of the run that was cut — carried in the run record's
// `options` (written by the drain below), which must name a connection that
// is still in the list, and agree with the session's stored model. A record
// from before this, a connection no longer in Settings, a chat with no
// stored connection or model, or anything that can't start: logged, and the
// chat is left interrupted with Continue available — nothing is guessed.
//
// Queues stay paused: the settle keeps them paused, and nothing here sends
// from one. No message is removed from a chat's history, by anything here.
// One session that can't be read or started is a warning and doesn't stop
// the others.
//
// Called when the server starts (whenServing in api/plugin.ts, after the
// owner port is set, so a resumed run checks in on the right port).

import { readdir } from "node:fs/promises";
import type { ModelOptions } from "../../shared/types/index.ts";
import { isHandoff } from "../../shared/harness/index.ts";
import { sessionsDir } from "../tools/disk.ts";
import { settleSession } from "../platform/restart.ts";
import { planState } from "./allowedActions.ts";
import type { RunOptions } from "./commands.ts";
import { buildEnv, startTurnFromOptions } from "./runStart.ts";
import { fileRunStore } from "./runRecord.ts";
import * as hub from "./runHub.ts";
import * as runners from "./runners.ts";
import { readSession, revisionOf } from "./sessionFile.ts";
import { load } from "./store.ts";

// The choices of the run that was cut, as the drain saves them in its record.
export interface RunOptionsRecord {
  connectorId: string;
  model: string;
  toolsOn: boolean;
  modelOptions: ModelOptions;
  // A cut-off reply's own switches: the turn only wrote a plan, and replies
  // to carry (saved on the message).
  planning?: boolean;
  replyTo?: string;
}

export interface ResumeDeps {
  start: (id: string, options: RunOptions) => Promise<{ sessionId: string }>;
  chat: (id: string, text: string, options: RunOptions & { planning: boolean; replyTo?: string }) => Promise<void>;
  // The session ids to look at. The real folder unless a test says otherwise
  // (its sessions are held in memory, and it passes their names).
  names?: () => Promise<string[]>;
}

const optionsOf = (record: any): RunOptionsRecord | null => {
  const o = record?.options;
  if (typeof o?.connectorId !== "string" || !o.connectorId) return null;
  if (typeof o?.model !== "string" || !o.model) return null;
  if (typeof o?.toolsOn !== "boolean") return null;
  if (typeof o?.modelOptions !== "object" || o.modelOptions === null || Array.isArray(o.modelOptions)) return null;
  return o as RunOptionsRecord;
};

// The choices a resumed run uses: the record's saved ones, checked against
// the connection list and the session's stored model. Null when anything is
// missing or disagrees — the caller then leaves the chat interrupted.
async function choicesFor(session: any, record: any): Promise<RunOptions | null> {
  const saved = optionsOf(record);
  if (!saved) return null;
  const { connectors } = await load();
  if (!connectors.some((c) => c.id === saved.connectorId)) return null;
  // The connection and model are the session's stored ones (buildEnv reads
  // them); the record must agree, or one of the two has changed and nothing
  // is guessed.
  if (typeof session?.connectorId !== "string" || session.connectorId !== saved.connectorId) return null;
  if (typeof session?.model !== "string" || session.model !== saved.model) return null;
  return { connectorId: saved.connectorId, model: saved.model, toolsOn: saved.toolsOn, modelOptions: saved.modelOptions };
}

// The cut-off reply's text: the last user message, which is the one the reply
// was answering; a plan handoff request (the app's, shared/harness/handoff.ts)
// is passed over, so a reply cut during its handoff never sends that request
// as the user's message. Null when that can't be read plainly.
function cutOffText(session: any): string | null {
  const messages: any[] = Array.isArray(session?.messages) ? session.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role === "user" && !isHandoff(m) && typeof m.content === "string" && m.content) return m.content;
  }
  return null;
}

// Resumes what can go on in one settled session, with the choices its record
// carried (null: left interrupted, logged). The deps start the run the way
// the command does; tests pass fakes.
async function resumeOne(id: string, session: any, record: any, deps: ResumeDeps): Promise<"plan" | "reply" | null> {
  const options = await choicesFor(session, record);
  if (!options) {
    console.warn(`Session ${id} was interrupted by a restart, but its run saved no usable choices; Continue is available.`);
    return null;
  }
  const plan = session.plan;
  if (Array.isArray(plan) && plan.length && planState(plan, false).unfinished) {
    await deps.start(id, options);
    return "plan";
  }
  const text = cutOffText(session);
  const saved = optionsOf(record)!;
  if (text !== null) {
    await deps.chat(id, text, { ...options, planning: saved.planning === true, ...(saved.replyTo ? { replyTo: saved.replyTo } : {}) });
    return "reply";
  }
  console.warn(`Session ${id} was interrupted by a restart, but its cut-off reply has no text to resend; Continue is available.`);
  return null;
}

// The real starters: the same ones the commands use. A plan runs where it is
// (never moved to a thread: it started here and its thread note, if any, is
// already in place), and a cut-off reply is sent as a normal reply.
const realDeps: ResumeDeps = {
  start: async (id, options) => {
    const disk = await readSession(id);
    if (!disk) throw new Error("No such session");
    const { revision: _revision, run: _run, ...saved } = disk;
    // Runs in place: a plan that already started is never moved to a thread.
    await hub.replace(id, () => ({ ...saved, planMovedIn: false, updatedAt: Date.now() }), revisionOf(disk));
    await runners.startRunner(id, await buildEnv({ ...saved, planMovedIn: false }, options));
    return { sessionId: id };
  },
  chat: (id, text, options) => startTurnFromOptions(id, text, options),
};

// Settles every stale run record, then resumes what can go on. Resolves with
// the ids it settled and the ones it resumed. One session that can't be
// settled or started is a warning and doesn't stop the others.
export async function recoverAndResume(deps?: Partial<ResumeDeps>): Promise<{ settled: string[]; resumed: string[] }> {
  const real: ResumeDeps = { ...realDeps, ...deps };
  const names = (await (deps?.names?.() ?? readdir(sessionsDir).catch(() => [] as string[]))) as string[];
  const settled: string[] = [];
  const resumed: string[] = [];
  for (const id of names) {
    try {
      // The record must be read before the settle: the settle removes it.
      const record = hub.liveRun(id) ? null : await fileRunStore.read(id);
      const changed = await settleSession(id);
      if (changed) settled.push(id);
      if (!changed || !record) continue; // a live-owner record: untouched, left to its server
      // A queue that was waiting stays paused: nothing here sends from one.
      if (runners.isRunning(id)) continue;
      const what = await resumeOne(id, await readSession(id), record, real);
      if (what) resumed.push(id);
    } catch (e) {
      console.warn(`Couldn't resume the interrupted session ${id}: ${e}`);
    }
  }
  return { settled, resumed };
}