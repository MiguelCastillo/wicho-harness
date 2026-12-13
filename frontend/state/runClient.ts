// The page's side of a plan's run. The run is on the server (backend/sessions/runners.ts);
// this module is a view of it: it listens to the server's events, keeps one view
// per session with a run, and sends the user's commands (run, pause, resume,
// stop, approve, answer, message) as ordinary requests. No React in this file.
//
// Two streams, both opened by the browser's EventSource, which opens them again
// by itself if the connection drops (every open starts with a `snapshot` that
// replaces what was known, so nothing missed meanwhile matters):
//
//  - GET /api/events, for the whole app: which sessions have a run, and when one
//    starts, changes status, asks something or ends. It is opened with the first
//    listener and stays open.
//  - GET /api/sessions/<id>/events, only for a session a listener has open and
//    that has a run: the run's live session (a snapshot, then patches, see
//    backend/sessions/sessionPatch.ts) and its status. It closes when the last listener
//    goes or the run ends.
//
// When a run ends, the page reads the session once more from the server
// (getSession, which also brings the revision up to date: the page's next save
// carries it) and hands that to the listeners as a final view, status
// "stopped". A view of a run nobody was listening to is kept, if it needs the
// user (a step asked a question), until the session is opened (dismiss).
//
// Nothing here can hold an API key: the server never sends one, and the page
// never had one.

import { ApiError, errorText, getSession, sendCommand, sessionHeaders } from "../../shared/api";
import type { AutoKind, ImageRef, ModelOptions, Picked, Session } from "../../shared/types/index";
import { openAppEvents, resetAppEvents } from "./appEvents";
import { closeConnection, watchConnection } from "./connectionLog";
import { applyPatch, type SessionPatch } from "../../shared/sessions/sessionPatch";
import type { Answer, Ask } from "../../shared/harness/index";
import { type RunnerView, needsYou } from "./runView";

export { isLive, needsYou, type RunnerStatus, type RunnerView } from "./runView";

// What a run needs from the page to start: the choices on screen. The server
// looks up the connector (and its key, which the page never sees), the models
// and the tools itself. The same as RunOptions in backend/sessions/commands.ts.
export interface RunOptions {
  connectorId: string;
  model: string;
  toolsOn: boolean;
  // The model's settings, as the page has them (Settings → Models): Think for
  // llama.cpp, effort for Claude. They travel with the message; the server
  // never looks them up.
  modelOptions: ModelOptions;
}

// The kinds of event subscribeAll gets: never one per streamed piece.
export type RunnerEventKind = "status" | "ask" | "dismissed";
export interface RunnerEvent {
  id: string;
  kind: RunnerEventKind;
  // Null once dismissed.
  view: RunnerView | null;
}

// The server's run record (RunState in backend/sessions/runHub.ts), as it arrives.
interface WireRun {
  status: Exclude<RunnerView["status"], "stopped">;
  startedAt: number;
  // Missing: a plan.
  kind?: "turn";
  // Set by a build that marks calls as started; missing in older records.
  marksCalls?: boolean;
  ask?: { id: string; kind: "access" | "location" | "approval"; details: any };
  streaming?: boolean;
  // A reply being written, or a step's check; missing in older records.
  request?: "reply" | "check";
  stopping?: boolean;
  // A side question is being answered.
  aside?: boolean;
  error?: string;
  notes?: { id: string; text: string; step: number; stepId: string }[];
}

// Who holds the floor of a run, as the server works it out (backend/sessions/runRecord.ts).
interface WireHolder {
  port: number;
  mine: boolean;
}

interface Live {
  id: string;
  run: WireRun;
  holder: WireHolder | null;
  // The server's list of allowed actions from the last event that had one.
  actions?: string[];
  // The run's session while a listener has it open; null otherwise.
  session: Session | null;
  // A command the server refused or couldn't be sent, until the next event.
  commandError: string | null;
  source: EventSource | null;
  ask: { id: string; value: NonNullable<RunnerView["ask"]> } | null;
  view: RunnerView;
}

// How long startRun waits to hear that the run began, and stop that it is over.
// The server's own wait for a stop is 10 seconds.
export const START_WAIT_MS = 3000;
export const STOP_WAIT_MS = 12_000;

const lives = new Map<string, Live>();
// Runs that ended unseen and need the user, until their session is opened.
const stopped = new Map<string, RunnerView>();
const listeners = new Map<string, Set<(view: RunnerView) => void>>();
const allListeners = new Set<(event: RunnerEvent) => void>();
// The reading of a session whose run just ended.
const ending = new Map<string, Promise<void>>();
// Goes up whenever a run starts or ends, so a command can tell it happened.
const generation = new Map<string, number>();
const waiters = new Set<() => void>();
let globalEvents: { source: EventSource; release: () => void } | null = null;

const bump = (id: string) => generation.set(id, (generation.get(id) ?? 0) + 1);
const changed = () => {
  for (const w of [...waiters]) w();
};

// Resolves when `cond` holds, or after `ms`, whichever is first.
function waitUntil(cond: () => boolean, ms: number): Promise<void> {
  if (cond()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const check = () => cond() && done();
    const timer = setTimeout(() => done(), ms);
    const done = () => {
      clearTimeout(timer);
      waiters.delete(check);
      resolve();
    };
    waiters.add(check);
  });
}

// ── views ────────────────────────────────────────────────────────────────────

const toAsk = (a: NonNullable<WireRun["ask"]>): Ask =>
  a.kind === "access" ? { needsAccess: a.details } : a.kind === "location" ? { needsLocation: a.details } : { needsApproval: a.details };

// The view's ask, the same object for as long as it is the same ask.
function askOf(l: Live): RunnerView["ask"] {
  const a = l.run.ask;
  if (!a) {
    l.ask = null;
    return null;
  }
  if (l.ask?.id !== a.id) {
    l.ask = { id: a.id, value: { ask: toAsk(a), decide: (answer) => void decide(l.id, a.id, answer), always: (kind) => void decide(l.id, a.id, true, kind) } };
  }
  return l.ask.value;
}

function viewOf(l: Live): RunnerView {
  return {
    sessionId: l.id,
    kind: l.run.kind ?? "plan",
    session: l.session,
    status: l.run.status,
    ask: askOf(l),
    error: l.commandError ?? l.run.error ?? null,
    streaming: !!l.run.streaming,
    stopping: !!l.run.stopping,
    aside: !!l.run.aside,
    startedAt: l.run.startedAt,
    notes: (l.run.notes ?? []).map(({ id, text, step }) => ({ id, text, step })),
    // Only when another server holds the floor; nothing otherwise.
    heldElsewhere: l.holder && !l.holder.mine ? { port: l.holder.port } : null,
    actions: l.actions,
  };
}

const notifyAll = (event: RunnerEvent) => {
  for (const fn of [...allListeners]) fn(event);
};

// Builds a new view and tells the listeners. subscribeAll hears of a change in
// the ask or the status (an ask first); plain changes (a streamed piece of the
// session) only reach the session's own listeners.
function touch(l: Live) {
  const before = l.view;
  const view = viewOf(l);
  l.view = view;
  for (const fn of [...(listeners.get(l.id) ?? [])]) fn(view);
  const kind: RunnerEventKind | null = view.ask !== before.ask ? "ask" : view.status !== before.status ? "status" : null;
  if (kind) notifyAll({ id: l.id, kind, view });
}

// ── events ───────────────────────────────────────────────────────────────────

function listen(source: EventSource, type: string, fn: (data: any) => void) {
  source.addEventListener(type, (e) => {
    let data: any;
    try {
      data = JSON.parse((e as MessageEvent).data);
    } catch {
      return;
    }
    fn(data);
  });
}

// A run exists (new, or changed).
function ensureLive(id: string, run: WireRun, holder: WireHolder | null = null, actions?: string[]) {
  const known = lives.get(id);
  if (known) {
    known.run = run;
    known.holder = holder;
    if (actions) known.actions = actions;
    known.commandError = null;
    touch(known);
    return;
  }
  stopped.delete(id);
  const l = { id, run, holder, actions, session: null, commandError: null, source: null, ask: null } as unknown as Live;
  lives.set(id, l);
  bump(id);
  l.view = viewOf(l);
  for (const fn of [...(listeners.get(id) ?? [])]) fn(l.view);
  notifyAll({ id, kind: "status", view: l.view });
  syncWatch(id);
  changed();
}

// Takes the session's final state from the server and hands it over as the
// last view of the run. `error` is how it ended, if badly.
function endRun(id: string, error?: string | null): Promise<void> {
  const l = lives.get(id);
  if (!l) return ending.get(id) ?? Promise.resolve();
  lives.delete(id);
  bump(id);
  closeConnection(l.source);
  l.source = null;
  const last = l.session;
  const task = (async () => {
    let session: Session | null = last;
    try {
      session = await getSession(id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return dropped(id);
    }
    // Another run began meanwhile: its views are the current ones.
    if (lives.has(id)) return;
    const view: RunnerView = {
      sessionId: id,
      kind: l.run.kind ?? "plan",
      session,
      status: "stopped",
      ask: null,
      error: error ?? null,
      streaming: false,
      aside: false,
      startedAt: l.run.startedAt,
      notes: [],
      // The session as the server has it now carries the list for the idle chat.
      actions: session?.actions ?? [],
    };
    const heard = [...(listeners.get(id) ?? [])];
    for (const fn of heard) fn(view);
    if (!heard.length && needsYou(view)) stopped.set(id, view);
    notifyAll({ id, kind: "status", view });
  })();
  ending.set(id, task);
  void task.finally(() => {
    if (ending.get(id) === task) ending.delete(id);
    changed();
  });
  changed();
  return task;
}

// The session is gone (deleted): nothing of it is kept.
function dropped(id: string) {
  const l = lives.get(id);
  if (l) {
    lives.delete(id);
    bump(id);
    closeConnection(l.source);
  }
  stopped.delete(id);
  notifyAll({ id, kind: "dismissed", view: null });
  changed();
}

const onStatus = (id: string, data: { run: WireRun | null; holder?: WireHolder; error?: string; actions?: string[] }) =>
  data.run ? ensureLive(id, data.run, data.holder ?? null, data.actions) : void endRun(id, data.error);

// The stream for the whole app.
function connect() {
  if (globalEvents) return;
  const events = openAppEvents();
  if (!events) return;
  globalEvents = events;
  const source = events.source;
  listen(source, "snapshot", (data: { runs: { id: string; run: WireRun; holder?: WireHolder }[] }) => {
    const ids = new Set(data.runs.map((r) => r.id));
    for (const id of [...lives.keys()]) if (!ids.has(id)) void endRun(id);
    for (const r of data.runs) ensureLive(r.id, r.run, r.holder ?? null);
  });
  listen(source, "status", (data) => onStatus(data.id, data));
  listen(source, "removed", (data) => dropped(data.id));
}

// Opens or closes the stream for one session's run: only while a listener has
// the session open and it has a run.
function syncWatch(id: string) {
  const l = lives.get(id);
  if (!l) return;
  const wanted = (listeners.get(id)?.size ?? 0) > 0;
  if (wanted && !l.source && typeof EventSource !== "undefined") {
    const source = new EventSource(`/api/sessions/${id}/events`);
    l.source = source;
    // Its opens and drops are noted for the server log (connectionLog.ts).
    watchConnection(source, "session");
    const current = () => lives.get(id) === l;
    listen(source, "snapshot", (data: { session: Session; run: WireRun | null; holder?: WireHolder; actions?: string[] }) => {
      if (!current()) return;
      l.session = data.session;
      if (!data.run) void endRun(id);
      else {
        l.run = data.run;
        l.holder = data.holder ?? null;
        if (data.actions) l.actions = data.actions;
        l.commandError = null;
        touch(l);
      }
    });
    listen(source, "session", (data: { patch: SessionPatch }) => {
      if (!current() || !l.session) return;
      l.session = applyPatch(l.session, data.patch);
      touch(l);
    });
    listen(source, "status", (data) => current() && onStatus(id, data));
    listen(source, "removed", () => dropped(id));
  } else if (!wanted && l.source) {
    closeConnection(l.source);
    l.source = null;
    // What it had is no longer kept current.
    l.session = null;
  }
}

// ── the API ──────────────────────────────────────────────────────────────────

// Upload an image file to a session's image store. POSTs raw bytes with the
// blob's type as Content-Type; returns { id, mediaType } from the server.
export async function uploadImage(sessionId: string, blob: Blob): Promise<ImageRef> {
  const res = await fetch(`/api/sessions/${sessionId}/images`, {
    method: "POST",
    headers: { "Content-Type": blob.type, ...sessionHeaders() },
    body: blob,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(errorText(data, `Upload failed: ${res.status}`), res.status, data);
  return data as ImageRef;
}

// The view of this session's run: live while it runs, or the last one of a run
// that ended and still needs the user.
export const getView = (id: string): RunnerView | undefined => lives.get(id)?.view ?? stopped.get(id);

// Every known run's view, for the "needs you" dots.
export const allViews = (): RunnerView[] => [...[...lives.values()].map((l) => l.view), ...stopped.values()];

// Calls fn with the view after every change to this session's run, including
// each streamed piece, and with the final view (status "stopped") when it ends.
// Returns the way to stop listening. It keeps listening across runs.
export function subscribe(id: string, fn: (view: RunnerView) => void): () => void {
  connect();
  let set = listeners.get(id);
  if (!set) listeners.set(id, (set = new Set()));
  set.add(fn);
  syncWatch(id);
  return () => {
    set.delete(fn);
    if (!set.size && listeners.get(id) === set) listeners.delete(id);
    syncWatch(id);
  };
}

// Calls fn when any run's status or ask changes, when one ends, and when one
// is dismissed: never per streamed piece.
export function subscribeAll(fn: (event: RunnerEvent) => void): () => void {
  connect();
  allListeners.add(fn);
  return () => allListeners.delete(fn);
}

// Forgets the kept view of a run that ended unseen (its session was opened).
export function dismiss(id: string) {
  if (stopped.delete(id)) notifyAll({ id, kind: "dismissed", view: null });
}

// A command that can't be done because there is no run (it ended a moment ago)
// is not worth a message: the view already says so.
const quiet = (p: Promise<unknown>) =>
  p.then(
    () => {},
    (e) => {
      if (!(e instanceof ApiError && e.data.reason === "not running")) throw e;
    },
  );

// Starts the plan of a saved session. Save the session first: the server runs
// what is on disk. Throws an ApiError, a plain refusal ("already running" when
// a second window started it first). Answers with the session the plan runs
// in, once its run shows, so a guard that asks "is it running?" afterwards
// finds it so. That is `id`, except for a plan that hadn't started: the
// server moves it into a new thread and the answer is the thread's id.
export async function startRun(id: string, options: RunOptions): Promise<string> {
  const before = generation.get(id) ?? 0;
  const { sessionId = id } = await sendCommand(id, "run", { ...options });
  // A thread is new, so no run of it has been seen before.
  const seen = sessionId === id ? before : 0;
  await waitUntil(() => (generation.get(sessionId) ?? 0) !== seen, START_WAIT_MS);
  return sessionId;
}

// Stop: the plan card's Pause, and a reply's Stop. The model's request ends at
// once; a tool call that is running is let finish, unless `force` (Stop
// everything), which cuts it short. The plan stays. Answers once the run is
// over and its final session is in hand (see subscribe), so what the page does
// next starts from that.
export async function stop(id: string, opts: { force?: boolean } = {}): Promise<void> {
  await quiet(sendCommand(id, "stop", opts.force ? { force: true } : {}));
  await waitUntil(() => !lives.has(id) && !ending.has(id), STOP_WAIT_MS);
}

// A message for the running plan. The server folds it in before the next step
// and answers with which step that is (the run's view lists it as a note until
// then); with no step left it refuses, an ApiError with the reason in plain
// words, and the caller keeps the text where the user typed it.
export async function sendMessage(id: string, text: string): Promise<{ step: number; messageId: string }> {
  const r = await sendCommand(id, "message", { text });
  return { step: r.step!, messageId: r.messageId! };
}

// A message to a session with no run: the server runs one chat reply (a turn)
// and streams it as events, so the view shows kind "turn" until it ends. The
// session must be saved first, as for a plan: the history is what is saved
// (Resend saves it cut short), and `text` is the new message. `planning`: the
// reply only writes a plan. Throws an ApiError (a plain refusal: the server
// isn't in the list any more, a plan is running); the caller keeps
// the text where the user typed it. Answers once the run shows. `replyTo`: the
// text of the response the message replies to; the server saves it on the
// message, and the model never gets it.
// While a reply is streaming the server doesn't refuse the message: it puts it
// in the session's queue, with these choices, and sends it when the reply ends.
// Then the answer is { queued: true } at once (no new run shows), and the
// session the page gets from the server carries the queue. Don't save the
// session first in that case: the running reply owns it. A full queue is an
// ApiError ("queue full") and the text stays in the box.
export async function sendChat(
  id: string,
  text: string,
  options: RunOptions & { planning: boolean; images?: ImageRef[]; replyTo?: string; compact?: boolean },
): Promise<{ queued: boolean }> {
  const before = generation.get(id) ?? 0;
  const r = await sendCommand(id, "message", { text, ...options });
  if (r.queued) return { queued: true };
  await waitUntil(() => (generation.get(id) ?? 0) !== before, START_WAIT_MS);
  return { queued: false };
}

// Takes one waiting message out of the session's queue: the Remove button, and
// Edit (the caller then puts the text back in the box). Throws an ApiError with
// reason "not queued" if it was sent or removed already (another window).
export const queueRemove = (id: string, messageId: string): Promise<unknown> => sendCommand(id, "queue-remove", { id: messageId });

// Empties the session's queue and clears its pause.
export const queueClear = (id: string): Promise<unknown> => sendCommand(id, "queue-clear");

// Sends the first waiting message now and un-pauses the queue ("Send next").
// The server starts it as a normal reply with the choices it was queued with;
// answers once the run shows. Throws an ApiError: "reply running" (a run is
// going), "nothing to run" (the queue is empty).
export async function queueSend(id: string): Promise<void> {
  const before = generation.get(id) ?? 0;
  await sendCommand(id, "queue-send");
  await waitUntil(() => (generation.get(id) ?? 0) !== before, START_WAIT_MS);
}

// A side question while a plan runs: the server answers it beside the plan
// (which never sees it) and writes both into the session, so they show in the
// run's view as the session patches arrive. Answers once the question has
// begun. Throws an ApiError, a plain refusal: reason "not running" (no plan
// runs any more: send it as a normal message), "aside running" (one is being
// answered), "no connector". The caller keeps the text where the user typed it.
export async function askAside(id: string, text: string, options: RunOptions): Promise<void> {
  await sendCommand(id, "ask", { text, ...options });
}

// Stops only the side question being answered; the plan goes on. Quiet if there
// is none (it may have just ended).
export const stopAside = (id: string): Promise<void> => quiet(sendCommand(id, "stop", { aside: true }));

// Yes or no to an access or approval question (a no also turns down a
// question that asks for a path).
// `plan`: not now, make it a plan (a command approval in a chat turn); it
// is sent as a no that also asks for a plan.
export const approve = (id: string, askId: string, allow: boolean, always?: AutoKind, plan?: boolean) =>
  sendCommand(id, "approve", { askId, allow, ...(always ? { always } : {}), ...(plan ? { plan: true } : {}) });

// Turns an approval for the rest of the session on or off (the chip in the chat).
export const setAutoApprove = (id: string, kind: AutoKind, on: boolean) => sendCommand(id, "autoapprove", { kind, on });

// The files or folders picked for a question that asks for a path.
export const answer = (id: string, askId: string, paths: Picked[]) => sendCommand(id, "answer", { askId, paths });

// The answer behind a view's `ask.decide`: a refusal shows as the run's error
// until the next event, except for a question that was answered already (the
// first answer wins; the events show what happened).
async function decide(id: string, askId: string, answerGiven: Answer, always?: AutoKind) {
  try {
    if (answerGiven === "plan") await approve(id, askId, false, undefined, true);
    else if (typeof answerGiven === "boolean") await approve(id, askId, answerGiven, always);
    else await answer(id, askId, answerGiven);
  } catch (e) {
    if (e instanceof ApiError && e.data.reason === "stale ask") return;
    const l = lives.get(id);
    if (!l) return;
    l.commandError = e instanceof Error ? e.message : String(e);
    touch(l);
  }
}

// For tests: closes every stream and forgets everything.
export function resetRunClient() {
  for (const l of lives.values()) closeConnection(l.source);
  globalEvents?.release();
  globalEvents = null;
  resetAppEvents();
  lives.clear();
  stopped.clear();
  listeners.clear();
  allListeners.clear();
  ending.clear();
  generation.clear();
  waiters.clear();
}
