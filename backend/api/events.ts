// Server-sent events: how pages hear about runs and saves without asking.
// An event stream is an ordinary GET that stays open; the browser's
// EventSource reads it and, if the connection drops, opens it again by itself.
// Anything a page wants to do goes the other way as an ordinary request.
//
//   GET /api/events                 everything, for the sessions list. First
//                                   event `snapshot`: { runs: [{ id, run }] }, the
//                                   runs live now, then one `restart` (the server's
//                                   restart state, see restartState.ts: { state,
//                                   askedAt, open, live }, plus a `kind` of
//                                   "pending" or "done" when there is a restart
//                                   to talk about, decided here, see restartKind)
//                                   and one `update` (the build on disk:
//                                   which version, see buildFreshness.ts:
//                                   { bundle, version }), then, as they happen: `status`
//                                   (a run started, asked, ended: data.run
//                                   is its state, or null), `saved` (data.summary is
//                                   the list row, data.revision the new revision),
//                                   `removed`, `thread`, `jobs` (the session's
//                                   background jobs changed: data is { jobs,
//                                   revision }, see work/jobs.ts), `jobList` (the
//                                   list of every chat's jobs, GET /api/jobs, may
//                                   have changed: id is "", data is {}; "ask
//                                   again", like `work`), `work` (the work
//                                   list may have changed: id is "", data is {};
//                                   it means "ask again", it carries no list),
//                                   `restart` (the restart state changed:
//                                   id is "", data is the state, the counts and
//                                   the same `kind`), and `update` (the update
//                                   state changed: id is "", data is { bundle,
//                                   version }). Never the chat itself.
//   GET /api/sessions/<id>/events   one session, for the page that has it open.
//                                   First event `snapshot`: { id, session, revision,
//                                   run, actions } (run is null when nothing runs;
//                                   actions is what the server lets the page offer,
//                                   see allowedActions.ts; `status` carries it too). Then
//                                   every event of that session: `status`, `step`,
//                                   `ask`, `session` (a patch, see sessionPatch.ts),
//                                   `saved`, `removed`, `thread`, `jobs`, `ack`.
//
// Every event is `event: <type>` and one line of JSON in `data:`, and each
// carries the session's id as `id` next to the rest. A comment line goes out
// every HEARTBEAT_MS so that nothing between here and the page closes a quiet
// connection. After a reconnect the page gets a fresh `snapshot`, which
// replaces whatever it had, so nothing missed while it was away matters.
//
// Nothing here can carry an API key: the server never gives a run one (the
// run calls the server's own /api and the proxy adds it), and the events are
// made of the run's state, patches of the session, and list rows.

import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, type Route } from "./http.ts";
import { log } from "../platform/log.ts";
import { whoOf } from "../platform/audit.ts";
import { newId } from "../platform/auditContext.ts";
import * as hub from "../sessions/runHub.ts";
import * as restartState from "../sessions/restartState.ts";
import { statusOf, distFolder } from "../sessions/buildFreshness.ts";
import { CHECK_IN_MS, holderOf, ownerAlive } from "../sessions/runRecord.ts";
import { sessionFolder, readSession } from "../sessions/sessionFile.ts";
import { sessionActions } from "../sessions/allowedActions.ts";
import { startedAt as processStartedAtOfMain } from "./main.ts";

// A run's state with who holds the floor beside it, worked out here so the page
// never has to decide which server is "this one". Without a run: as it was.
const withHolder = <T extends { run?: any }>(data: T): T & { holder?: unknown } => {
  const holder = data.run ? holderOf(data.run) : null;
  return holder ? { ...data, holder } : data;
};

export const HEARTBEAT_MS = 15_000;

// What the page was told, boiled down to compare: the list and who holds the run.
const actionsKey = (run: any, actions: string[]) =>
  JSON.stringify([actions, run?.owner?.serverId ?? null, run?.owner?.port ?? null, run?.status ?? null]);

// What the list-wide stream passes on. The rest (steps, the chat's changes,
// asks) is for the page that has the session open. The `update` event
// (the set of file names in the build folder moved: a new version is on
// disk) belongs to this stream too, like `restart`: every page listens to it,
// and it is sent as it happens right after the snapshot.
const GLOBAL_TYPES = new Set<hub.HubEventType>(["status", "saved", "removed", "thread", "jobs", "jobList", "work", "update"]);

// What a `restart` event says, decided here (AGENTS.md: the server decides,
// the page never works it out itself):
//
//   pending  this server's own restart, asked for and still going: the page
//            draws the restarting notice (the event that moves the state to
//            pending is the "the server is restarting" news);
//   done     a restart is over and this server is the one that came back:
//            the event names an `askedAt` from before this process started,
//            which can only be the server that went down, so this is the new
//            server's word that the restart is done and a page may reconnect.
//
// An idle event that names no ask at all (a fresh server, or a plain stop
// that was never a restart) carries no `kind`: there is no restart to talk
// about, and the page draws nothing from it. `askedAt` rides along on every
// event: it is the server's own time of the ask, and a page only uses it
// through this `kind`. Exported for the tests: the comparison is the whole
// decision, so it is tested with numbers of its own, not through a process's
// clock.
export function restartKind(data: { state?: string; askedAt?: number | null }, processStartedAt: number): "pending" | "done" | undefined {
  const askedAt = data.askedAt ?? null;
  // An ask from before this process started names the server that went down:
  // the event is the new server's word that the restart is done.
  if (askedAt !== null && askedAt <= processStartedAt) return "done";
  return data.state === "pending" ? "pending" : undefined;
}

type Send = (type: string, data: unknown) => void;

// Each stream leaves an `events.open` line in the server log when it starts and
// an `events.close` line when it ends, so a page that went quiet (a phone that
// never came back after a restart) shows up afterwards: which stream, a short
// connection id, the device (address and agent, as api.request's `who`), the
// http version, and on close how long it lasted and why it closed (`page`: the
// page went away; `shutdown`: this server is going down). No session ids,
// titles or text. Logging only: nothing here changes how a stream behaves.
export type StreamKind = "app" | "session";
type CloseWhy = "page" | "shutdown";

// The streams open now, each with what writes its close line (once).
const openStreams = new Map<string, (why: CloseWhy) => void>();
let shuttingDown = false;

// Called by the server's shutdown (main.ts): streams that close from now on
// closed because the server is going down, and the ones still open when the
// process exits (it exits without closing them) get their line then.
export function noteShutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  process.once("exit", logOpenStreamsClosed);
}

// Writes the close line of every stream still open, as closed by the shutdown.
export function logOpenStreamsClosed(): void {
  for (const close of [...openStreams.values()]) close("shutdown");
}

// Opens the stream and returns what writes to it. `onClose` runs once when the
// page goes away (at once if it already has).
function startStream(res: ServerResponse, stream: StreamKind, heartbeatMs: number, onClose: () => void): Send {
  // HTTP/2 forbids a Connection header (Node warns and drops it).
  const http2 = res.req?.httpVersion === "2.0";
  if (res.destroyed) {
    onClose();
    return () => {};
  }
  const conn = newId();
  const opened = Date.now();
  const facts = { stream, conn, device: whoOf((res.req ?? {}) as IncomingMessage), http: res.req?.httpVersion ?? "" };
  log("events.open", facts);
  openStreams.set(conn, (why) => {
    if (!openStreams.delete(conn)) return;
    log("events.close", { ...facts, ms: Date.now() - opened, why });
  });
  const write = (text: string) => {
    if (!res.writableEnded && !res.destroyed) res.write(text);
  };
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    ...(http2 ? {} : { Connection: "keep-alive" }),
    "X-Accel-Buffering": "no",
  });
  const timer = setInterval(() => write(": heartbeat\n\n"), heartbeatMs);
  res.once("close", () => {
    clearInterval(timer);
    openStreams.get(conn)?.(shuttingDown ? "shutdown" : "page");
    onClose();
  });
  write("retry: 3000\n\n"); // how soon a dropped connection is tried again
  return (type, data) => write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}

// The `kind` of the snapshot's restart event: this server's state as it is,
// with the askedAt compared against when the process started (see
// restartKind). The stream sends it once, right after the snapshot, so a page
// that connects mid-restart is told at once — and a page that reconnects to
// the server that comes back is told the restart is done.
const snapshotRestart = () => ({ state: restartState.state(), askedAt: restartState.askedAtTime(), open: restartState.openRequests().length, live: hub.liveRuns().length });

// Handles the two event streams; returns false for anything else.
export async function eventRoutes(
  { res, parts, method }: Route,
  heartbeatMs = HEARTBEAT_MS,
  pollMs = CHECK_IN_MS,
  // When this server process started. An event that names a restart asked for
  // before this moment is the new server's word that the restart is done (see
  // the `kind` note below); a test passes its own number so the answer does
  // not rest on the clock.
  processStartedAt = processStartedAtOfMain,
): Promise<boolean> {
  const all = parts.length === 1 && parts[0] === "events";
  const one = parts.length === 3 && parts[0] === "sessions" && parts[2] === "events";
  if (!all && !one) return false;
  if (method !== "GET") throw new HttpError(405, "Events are read with GET");

  if (all) {
    // Listener and snapshot in the same step, so no run starts between them.
    const stop = hub.subscribe((e) => {
      if (GLOBAL_TYPES.has(e.type)) send(e.type, { id: e.id, ...(e.type === "status" ? withHolder(e.data) : e.data) });
      // The restart state belongs to no session, and every page listens to this
      // stream, so changes of it go out as they happen (see restartState.ts).
      // The `kind` is this server's word on the event: whether the restart
      // started, is still going, or is done (the new server's, see restartKind).
      if (e.type === "restart") send("restart", { id: "", kind: restartKind(e.data as any, processStartedAt), ...e.data });
    });
    const send = startStream(res, "app", heartbeatMs, stop);
    send("snapshot", { runs: hub.liveRuns().map((r) => withHolder(r)) });
    // Told the state as it is now, so a page that connects mid-restart doesn't
    // wait for the next change. The server decides it (see restartState.ts).
    const snap = snapshotRestart();
    send("restart", { id: "", kind: restartKind(snap, processStartedAt), ...snap });
    // The same for the build on disk: which version the page should compare
    // against (see buildFreshness.ts). The page is told it and never works it
    // out itself; a folder that cannot be read says no bundle, never an error.
    const folder = distFolder();
    const update = folder ? await statusOf(folder).catch(() => ({ bundle: null, version: null })) : { bundle: null, version: null };
    send("update", { id: "", ...update });
    return true;
  }

  const id = parts[1];
  sessionFolder(id); // a bad id is a 400, before any stream
  // Events that arrive between the snapshot being taken and it being sent wait here.
  let send: Send | undefined;
  const waiting: hub.HubEvent[] = [];
  // A status event also carries `actions`, worked out from the session as saved
  // at that moment. Events go out one after another, in the order they came,
  // even though reading the session takes a moment.
  let line: Promise<void> = Promise.resolve();
  let told = ""; // what the page was last told about the actions (see the check below)
  const forward = (e: hub.HubEvent) => {
    line = line.then(async () => {
      if (e.type !== "status") return void send!(e.type, { id: e.id, ...e.data });
      const saved = await readSession(id).catch(() => null);
      // Unreadable session: an empty list, never a guess.
      const actions = saved ? sessionActions(saved, e.data.run as any) : [];
      told = actionsKey(e.data.run as any, actions);
      send!(e.type, { id: e.id, ...withHolder(e.data), actions });
    });
  };
  const watching = await hub.watch(id, (e) => (send ? forward(e) : waiting.push(e)));
  if (!watching) throw new HttpError(404, "No such session");
  const { session, revision, run, stop } = watching;
  let poll: ReturnType<typeof setInterval> | undefined;
  send = startStream(res, "session", heartbeatMs, () => {
    if (poll) clearInterval(poll);
    stop();
  });
  const firstActions = sessionActions(session, run as any);
  send("snapshot", { id, session, revision, ...withHolder({ run }), actions: firstActions });
  for (const e of waiting.splice(0)) forward(e);

  // A run another server owns never reaches this server's hub, so nothing here
  // announces it ending, its owner dying (its check-ins just stop) or its steps
  // moving on. So while no run of this server is live in the session, the
  // session file is read every `pollMs` and, if what the page may offer (or who
  // holds the run) is not what it was last told, a `status` event with the new
  // list goes out. Status events from this server's own runs count as "told" too.
  told = actionsKey(run as any, firstActions);
  const sendTold = send;
  poll = setInterval(() => {
    line = line.then(async () => {
      if (hub.liveRun(id)) return; // this server's run: its own events tell the page
      const saved = await readSession(id).catch(() => null);
      if (!saved) return;
      const record = saved.run && typeof saved.run === "object" ? (saved.run as any) : null;
      const shown = record && ownerAlive(record) ? record : null;
      const actions = sessionActions(saved, record);
      const key = actionsKey(shown, actions);
      if (key === told) return;
      told = key;
      sendTold("status", { id, ...withHolder({ run: shown }), actions });
    });
  }, pollMs);
  poll.unref?.();
  return true;
}
