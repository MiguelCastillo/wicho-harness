// Commands: what a page asks of a session's run. Events (events.ts) carry the
// run to the page; these are the way back, ordinary requests.
//
//   POST /api/sessions/<id>/commands/<name>     body: JSON
//
//   Every run (run, message, ask, and queued messages) uses the chat's stored
//   connection and model from its session.json. A connectorId or model in the
//   body is ignored; a chat with neither stored is refused (409, "no model")
//   and nothing is sent.
//
//   run      { toolsOn, modelOptions? }  start the
//            plan's open steps. The session must be saved first: the run reads
//            it from the server, not from the page, and looks up the server
//            (connector), its models and the tools itself (see runStart.ts).
//            A plan that hasn't started moves into a new thread and runs
//            there; the answer says which session it runs in (`sessionId`)
//            and the page opens it.
//   stop     end the run now; answers once it is over. The plan stays, the
//            step in flight goes back to pending, and `run` picks it up. A plan
//            card calls it Pause, a chat reply Stop. With { aside: true } it
//            stops only the side question being answered (the plan goes on),
//            or is refused ("not running") if none is.
//   approve  { askId, allow, always? }   yes or no to an access or approval question;
//            always (changes, git or commands) also approves that kind for the
//            rest of the session (see autoApprove.ts)
//   takeover  ends another server's live run in this session now: it is settled
//            as interrupted and its record removed (the old server stops itself
//            at its next check-in). Refused ("not running elsewhere") when no
//            run is live or this server holds it. Writes one audit line.
//   autoapprove { kind, on }   turns one of those on or off
//            (a no also turns down a question that asks for a path)
//   answer   { askId, paths: [{ path, kind, asWorkingDir? }] }   the files or
//            folders picked for a question that asks for a path; asWorkingDir
//            (a folder, in a chat with no working directory) sets it as the
//            working directory instead of attaching it
//   message  { text }   a message to the session.
//            While a plan runs, it is folded in before the next step (after
//            Pause's hold), which gets it in its prompt; the answer says
//            which step: { ok, revision, messageId, step, stepId }, and an
//            `ack` event says it too. Never queued silently: with no step
//            left to start it is refused ("no step left").
//            With no run, it is a chat turn, run here: the body also carries
//            the run's choices ({ connectorId, model, toolsOn, modelOptions }, as
//            for `run`) and `planning` (true when the reply should only write
//            a plan) and, optionally, `replyTo` (the text of the response the
//            message replies to: saved on the message so the chat shows it,
//            cut at MAX_REPLY_QUOTE characters, never sent to the model).
//            The session must be saved first: the history is what is
//            saved, and `text` is the new message. The answer is { ok,
//            revision } once the reply has begun; it streams as events. While
//            a reply streams, another message (it needs some text) is put in
//            the session's queue with the same choices (and images, replyTo)
//            instead, and the answer is { ok, revision, queued: true,
//            messageId }. With MAX_QUEUE waiting already it is refused
//            ("queue full"). The queue is saved with the session.
//
//   queue-remove { id }   takes one waiting message out of the queue (the page's
//            Remove, and Edit, which then puts the text back in the box). A
//            message no longer there is refused ("not queued"). Emptying the
//            queue this way also clears its pause.
//   queue-clear  empties the queue and clears the pause.
//   queue-send   sends the first waiting message now, as a normal reply with
//            the choices it was queued with, and un-pauses the queue. Refused
//            while a run is going ("reply running") and with nothing waiting
//            ("nothing to run"). A reply that can't start puts the message
//            back at the front.
//            A queue is paused when its reply was stopped or failed (see
//            runners.ts): nothing is sent from it until queue-send or
//            queue-clear.
//
//   ask      { text, connectorId, model, toolsOn, modelOptions? }   a side question
//            while a plan runs: answered beside the plan, written into the
//            session as messages marked `aside`, and never shown to a step (see
//            aside.ts). It can only read. The answer is { ok, revision } once
//            the question has begun; the reply streams as events. With no plan
//            running it is refused ("not running": the page sends a normal
//            message); while another side question is answered, "aside running".
//
// An answer is { ok: true, revision }: the session's revision once the command
// is done (for `run`, also { sessionId }, and the revision is that session's). A command that can't be done is a 409 with a plain `error` and a
// `reason`: "already running" (a second window starting the same plan),
// "not running", "stale ask" (that question was answered already: the first
// answer wins), "nothing to run", "wrong answer", "no step left", "stale revision",
// "reply running" (images sent to a plan), "queue full", "not queued", "aside running", "not a plan" (Pause for a single reply),
// "no connector" (the chat's stored server isn't in the list any more), "no
// model" (the chat has no stored connection or model). A run
// that can't reach the model server or its tools is a 502, reason "unreachable".

import { HttpError, type Route, readJson, sendJson } from "../api/http.ts";
import * as hub from "./runHub.ts";
import * as restartState from "./restartState.ts";
import { startAsideFromOptions, startFromOptions, startTurnFromOptions, storedModel } from "./runStart.ts";
import { noteUserMessage } from "./jobWakeStart.ts";
import * as runners from "./runners.ts";
import { AUTO_KINDS, type AutoKind, withAuto } from "../../shared/state/autoApprove.ts";
import { readSession, sessionFolder } from "./sessionFile.ts";
import { takeOverSession } from "../platform/restart.ts";
import { audit, noteSession, whoOf } from "../platform/audit.ts";
import { validateRefs } from "../tools/images.ts";
import { randomUUID } from "node:crypto";
import { MAX_QUEUE, MAX_REPLY_QUOTE } from "../../shared/api.ts";
import type { ImageRef, ModelOptions, QueuedMessage } from "../../shared/types/index.ts";
import { checkOptions } from "../models/modelOptions.ts";

export interface RunOptions {
  connectorId: string;
  model: string;
  toolsOn: boolean;
  // The model's settings for this message (Settings → Models), checked
  // against its connection. They travel with the message: the server never
  // looks them up.
  modelOptions: ModelOptions;
  // Image refs for a chat turn (validated refs to files in the session's images folder).
  images?: { id: string; mediaType: string }[];
}

export interface CommandDeps {
  // Starts the run of a saved session from what the page chose. Says which
  // session the plan runs in; nothing means the one it was sent to.
  start: (id: string, options: RunOptions) => Promise<{ sessionId: string } | void>;
  // Starts one chat reply for the saved session (a message to a session with
  // no run). Tests pass a fake.
  chat?: (id: string, text: string, options: RunOptions & { planning: boolean; replyTo?: string; compact?: boolean }) => Promise<void>;
  // Starts a side question in a session whose plan runs (see aside.ts); answers
  // once it has begun. Tests pass a fake.
  aside?: (id: string, text: string, options: RunOptions) => Promise<void>;
}

// The real starters build the run from the page's choices (see runStart.ts);
// tests pass their own to start a run from a fake.
const defaultDeps: Required<CommandDeps> = {
  start: (id, options) => startFromOptions(id, options),
  chat: (id, text, options) => startTurnFromOptions(id, text, options),
  aside: (id, text, options) => startAsideFromOptions(id, text, options),
};

// The run's choices: the chat's stored connection and model (read from its
// session.json, never from the body: a connectorId or model the page sends is
// ignored), and the page's other switches. A chat with no stored connection
// or model is a 409 ("no model") and nothing is sent; no session is a 404.
async function parseRunOptions(id: string, body: any): Promise<RunOptions> {
  const session = await readSession(id);
  if (!session) throw new HttpError(404, "No such session");
  const { connectorId, model } = storedModel(session);
  // `modelOptions` is the settings object. A page that hasn't reloaded since
  // it was one still sends `thinkOn` and `effort` beside each other.
  const given = body.modelOptions;
  if (given !== undefined && (typeof given !== "object" || given === null || Array.isArray(given))) {
    throw new HttpError(400, "modelOptions must be an object");
  }
  const raw = given ?? { think: body.thinkOn, effort: body.effort };
  if (typeof body.toolsOn !== "boolean") throw new HttpError(400, "toolsOn must be true or false");
  return {
    connectorId,
    model,
    toolsOn: body.toolsOn,
    modelOptions: await checkOptions(connectorId, model, raw),
  };
}

const askIdOf = (body: any): string => {
  if (typeof body.askId !== "string" || !body.askId) throw new HttpError(400, "askId must be given");
  return body.askId;
};

const autoKindOf = (v: unknown): AutoKind => {
  if (typeof v === "string" && (AUTO_KINDS as readonly string[]).includes(v)) return v as AutoKind;
  throw new HttpError(400, `kind must be one of ${AUTO_KINDS.join(", ")}`);
};

// The response a message replies to: left out, or a string. Blank is the same
// as none, and one longer than MAX_REPLY_QUOTE is cut short with "…".
const replyToOf = (v: unknown): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new HttpError(400, "replyTo must be text");
  if (!v.trim()) return undefined;
  return v.length > MAX_REPLY_QUOTE ? `${v.slice(0, MAX_REPLY_QUOTE).trimEnd()}…` : v;
};

// Puts a message sent during a reply at the end of the session's queue, with the
// choices it was typed with, and answers its id. Done on the session as the run
// holds it (hub.edit), so it is saved with the run and every window sees it.
// Answers null, queueing nothing, if the reply has ended by the time the edit
// runs: the caller then sends the message as a normal reply. A full queue
// (MAX_QUEUE) is a 409, "queue full".
async function queueMessage(
  id: string,
  text: string,
  options: QueuedMessage["options"],
  images: ImageRef[] | undefined,
  replyTo: string | undefined,
): Promise<string | null> {
  const { connectorId, model, toolsOn, modelOptions, planning } = options;
  const message: QueuedMessage = {
    id: randomUUID(),
    text,
    options: { connectorId, model, toolsOn, modelOptions, planning },
    ...(images?.length ? { images } : {}),
    ...(replyTo ? { replyTo } : {}),
    queuedAt: Date.now(),
  };
  let queued = false;
  await hub.edit(id, (s) => {
    if (!runners.isRunning(id) || hub.liveRun(id)?.kind !== "turn") return;
    const queue: QueuedMessage[] = Array.isArray(s.queue) ? s.queue : [];
    if (queue.length >= MAX_QUEUE) {
      throw new HttpError(409, `${MAX_QUEUE} messages are already waiting in this chat. Wait for one to be sent, or remove one. Your message is still in the box.`, {
        reason: "queue full",
      });
    }
    s.queue = [...queue, message];
    queued = true;
  });
  return queued ? message.id : null;
}

// A message sent while a restart was asked for: it waits in the session's
// queue (paused, so nothing is sent from it until the server that comes back
// says so) instead of starting a reply or being refused. The answer says the
// message is waiting, with the reason the page shows. A full queue (MAX_QUEUE)
// is a 409, "queue full".
async function queueWhileRestarting(
  id: string,
  text: string,
  options: QueuedMessage["options"],
  images: ImageRef[] | undefined,
  replyTo: string | undefined,
): Promise<string> {
  const message: QueuedMessage = {
    id: randomUUID(),
    text,
    options: { connectorId: options.connectorId, model: options.model, toolsOn: options.toolsOn, modelOptions: options.modelOptions, planning: options.planning },
    ...(images?.length ? { images } : {}),
    ...(replyTo ? { replyTo } : {}),
    queuedAt: Date.now(),
  };
  await hub.edit(id, (s) => {
    const queue: QueuedMessage[] = Array.isArray(s.queue) ? s.queue : [];
    if (queue.length >= MAX_QUEUE) {
      throw new HttpError(409, `${MAX_QUEUE} messages are already waiting in this chat. Wait for the server to come back, or remove one.`, {
        reason: "queue full",
      });
    }
    s.queue = [...queue, message];
    s.queuePaused = true;
  });
  return message.id;
}

// Takes one queued message out of the session's queue (by id), or all of them
// when no id is given. A queue left empty is no longer paused, so the next
// message queued is sent when its reply ends. A message that is not in the
// queue (another window removed or sent it) is a 409, "not queued".
async function unqueue(id: string, messageId?: string): Promise<void> {
  await hub.edit(id, (s) => {
    const queue: QueuedMessage[] = Array.isArray(s.queue) ? s.queue : [];
    if (messageId !== undefined && !queue.some((m) => m.id === messageId)) {
      throw new HttpError(409, "That message is not waiting any more: it was sent or removed already.", { reason: "not queued" });
    }
    const rest = messageId === undefined ? [] : queue.filter((m) => m.id !== messageId);
    s.queue = rest;
    if (!rest.length) s.queuePaused = false;
  });
}

// Sends the first queued message now, as a normal reply with the choices it was
// queued with, and un-pauses the queue (the ones after it follow as each reply
// ends). Refused while any run is going (409 "reply running"), and with nothing
// queued ("nothing to run"). The message leaves the queue before the reply
// starts, so no second reply can send it; if the reply can't start, it goes
// back to the front and the pause is as it was.
async function sendNext(id: string, chat: Required<CommandDeps>["chat"]): Promise<void> {
  const busy = () => new HttpError(409, "A reply is still being written. The queue sends the next message when it ends.", { reason: "reply running" });
  if (runners.isRunning(id)) throw busy();
  let item: QueuedMessage | undefined;
  let wasPaused = false;
  await hub.edit(id, (s) => {
    if (runners.isRunning(id)) throw busy();
    const queue: QueuedMessage[] = Array.isArray(s.queue) ? s.queue : [];
    if (!queue.length) throw new HttpError(409, "No messages are waiting in this chat.", { reason: "nothing to run" });
    item = queue[0];
    wasPaused = s.queuePaused === true;
    s.queue = queue.slice(1);
    s.queuePaused = false;
  });
  if (!item) return;
  const sent = item;
  try {
    await chat(id, sent.text, {
      connectorId: sent.options.connectorId ?? "",
      model: sent.options.model,
      toolsOn: sent.options.toolsOn,
      modelOptions: sent.options.modelOptions,
      planning: sent.options.planning === true,
      images: sent.images,
      replyTo: sent.replyTo,
    });
  } catch (err) {
    await hub
      .edit(id, (s) => {
        const queue: QueuedMessage[] = Array.isArray(s.queue) ? s.queue : [];
        if (!queue.some((m) => m.id === sent.id)) s.queue = [sent, ...queue];
        s.queuePaused = wasPaused;
      })
      .catch((editErr) => console.warn(`Couldn't put a queued message back in session ${id}: ${editErr}`));
    throw err;
  }
}

// Answers the pending ask and records it: 'ask.answered' once it took (the
// user's decision, approvedBy "user"), 'ask.refused' with the reason when it
// was refused (a second answer, the wrong kind of answer).
async function answeredAsk(req: Route["req"], id: string, askId: string, answer: Record<string, unknown>, doIt: () => Promise<void>): Promise<void> {
  const facts = runners.pendingAskFacts(id, askId);
  noteSession(id);
  const base = { session: id, askId, who: whoOf(req) };
  try {
    await doIt();
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) {
      audit("ask.refused", { ...base, reason: err.extra?.reason, attempted: answer.decision });
    }
    throw err;
  }
  audit("ask.answered", { ...base, ...facts, ...answer, approvedBy: "user" });
}

// Handles POST /api/sessions/<id>/commands/<name>; returns false for anything else.
export async function commandRoutes({ req, res, parts, method }: Route, given: CommandDeps = defaultDeps): Promise<boolean> {
  const deps = { ...defaultDeps, ...given };
  if (parts.length !== 4 || parts[0] !== "sessions" || parts[2] !== "commands") return false;
  if (method !== "POST") throw new HttpError(405, "Commands are sent with POST");
  const id = parts[1];
  sessionFolder(id); // a bad id is a 400
  const body = await readJson(req);
  // The session the command ended up acting on: the one it was sent to, except
  // for a `run` that moved a new plan into a thread.
  let target = id;
  let extra: Record<string, unknown> = {};

  // Commands that are refused while a restart was asked for and the drain is
  // waiting: a new run must not begin while open requests are still closing.
  // The `message` command is not one of them: a message sent meanwhile waits
  // in the session's queue instead (see queueWhileRestarting below).
  const messageCommand = parts[3] === "message";
  if (restartState.isAsked() && !messageCommand) {
    throw new HttpError(409, "The server is restarting. Wait for it to come back, then try again.", { reason: "restarting" });
  }

  switch (parts[3]) {
    case "run": {
      const started = await deps.start(id, await parseRunOptions(id, body));
      target = started?.sessionId ?? id;
      extra = { sessionId: target };
      break;
    }
    case "stop":
      if (body.aside === true) {
        // Only the side question; the plan goes on.
        if (!runners.abortAside(id)) {
          throw new HttpError(409, "No side question is being answered.", { reason: "not running" });
        }
        break;
      }
      // force: Stop everything, which also cuts short a tool call that is running.
      await runners.stopRun(id, { force: body.force === true });
      break;
    case "message": {
      const images = body.images;
      const text = body.text ?? "";
      if (typeof text !== "string") throw new HttpError(400, "text must be given");
      // A user message arrived in this chat: a wake's cap of replies in a row
      // starts again (jobWake.ts), and a wake the message made stale is dropped
      // by its already-reported check. Nothing is installed in a test server:
      // this is a no-op there.
      noteUserMessage(id);
      // A restart was asked for: the message waits in the session's queue
      // (paused), instead of starting a reply or being folded into a run.
      if (restartState.isAsked()) {
        if (body.planning !== undefined && typeof body.planning !== "boolean") throw new HttpError(400, "planning must be true or false");
        if (body.compact !== undefined && typeof body.compact !== "boolean") throw new HttpError(400, "compact must be true or false");
        if (!text.trim()) throw new HttpError(400, "Add some text to the message. Your message is still in the box.");
        const validated = images ? await validateRefs(id, images) : undefined;
        const options = await parseRunOptions(id, body);
        const queued = await queueWhileRestarting(id, text, { ...options, planning: body.planning === true }, validated, replyToOf(body.replyTo));
        extra = { queued: true, messageId: queued, reason: "restarting" };
        break;
      }
      const running = runners.isRunning(id);
      const replyRunning = running && hub.liveRun(id)?.kind === "turn";
      if (running && !replyRunning) {
        // A plan: folded in before the next step; the answer says which one.
        // Images are refused (a plan message has no images field).
        if (images) throw new HttpError(409, "Images can't be attached while a plan is running. Send the text without the image and try again.", {
          reason: "reply running",
        });
        if (!text.trim()) throw new HttpError(400, "text must be given");
        extra = await runners.sendNote(id, text);
      } else {
        // No run: one chat reply, run here. While a reply streams: the message
        // waits in the session's queue (see queueMessage).
        if (body.planning !== undefined && typeof body.planning !== "boolean") throw new HttpError(400, "planning must be true or false");
        if (body.compact !== undefined && typeof body.compact !== "boolean") throw new HttpError(400, "compact must be true or false");
        // The Compact session button: the model is asked for a summary (shared/harness/compact.ts).
        // It waits for a reply that is streaming; it is never put in the queue.
        if (body.compact === true && replyRunning) {
          throw new HttpError(409, "A reply is still running. Wait for it to finish, then compact.", { reason: "reply running" });
        }
        if (replyRunning && !text.trim()) {
          throw new HttpError(400, "Add some text to the message to send it while a reply is running. Your message is still in the box.");
        }
        // Validate image refs (empty list is fine — no images is fine too).
        const validated = images ? await validateRefs(id, images) : undefined;
        const options = await parseRunOptions(id, body);
        const replyTo = replyToOf(body.replyTo);
        const queued = replyRunning ? await queueMessage(id, text, { ...options, planning: body.planning === true }, validated, replyTo) : null;
        if (queued) {
          extra = { queued: true, messageId: queued };
        } else {
          // (A reply that ended while the message was on its way is no reason to queue it.)
          await deps.chat(id, text, { ...options, planning: body.planning === true, images: validated, replyTo, ...(body.compact === true ? { compact: true } : {}) });
        }
      }
      break;
    }
    case "queue-remove":
      if (typeof body.id !== "string" || !body.id) throw new HttpError(400, "id must be given");
      await unqueue(id, body.id);
      break;
    case "queue-clear":
      await unqueue(id);
      break;
    case "queue-send":
      await sendNext(id, deps.chat);
      break;
    case "ask": {
      // A side question: answered beside the running plan, which never sees it.
      const text = body.text;
      if (typeof text !== "string" || !text.trim()) throw new HttpError(400, "text must be given");
      const options = await parseRunOptions(id, body);
      // Only a plan has something to ask beside; with none, the page sends the
      // question as an ordinary message.
      if (!runners.isRunning(id) || hub.liveRun(id)?.kind === "turn") {
        throw new HttpError(409, "No plan is running in this session, so there is nothing to ask beside. Send it as a normal message.", {
          reason: "not running",
        });
      }
      await deps.aside(id, text, options);
      break;
    }
    case "approve":
      if (typeof body.allow !== "boolean") throw new HttpError(400, "allow must be true or false");
      // `always`: also approve this kind of thing for the rest of the session.
      // Set first, so the next question of that kind is already approved.
      if (body.allow && body.always !== undefined) {
        // A command in the dangerous-commands list is approved one time only.
        const open = hub.liveRun(id)?.ask;
        if (open?.kind === "approval" && (open.details as { dangerous?: unknown[] }).dangerous?.length) {
          throw new HttpError(400, "This command is in the list of dangerous commands, so it is approved one time only. Answer without the session-wide option.");
        }
        const kind = autoKindOf(body.always);
        await hub.edit(id, (s) => void (s.autoApprove = withAuto(s.autoApprove, kind, true)));
        noteSession(id);
        audit("autoapprove.changed", { session: id, kind, on: true, via: "always", who: whoOf(req) });
      }
      if (body.plan !== undefined && typeof body.plan !== "boolean") throw new HttpError(400, "plan must be true or false");
      // "Make plan" is a no that asks for a plan; it can't come with a yes.
      if (body.plan === true && body.allow) throw new HttpError(400, "plan can't go with allow: true");
      {
        const askId = askIdOf(body);
        const answer = body.plan === true ? "plan" : body.allow;
        const always = body.allow && body.always !== undefined ? autoKindOf(body.always) : undefined;
        await answeredAsk(req, id, askId, { decision: answer === "plan" ? "plan" : answer ? "allow" : "deny", approved: answer === true, ...(always ? { always } : {}) }, () =>
          runners.answerAsk(id, askId, answer),
        );
      }
      break;
    case "takeover": {
      // Another server's live run is ended here and the session is settled as
      // interrupted; the old server stops itself at its next check-in.
      const { port, reason } = await takeOverSession(id);
      noteSession(id);
      audit("run.takenOver", { session: id, fromPort: port, reason, who: whoOf(req) });
      break;
    }
    case "autoapprove": {
      // Turns an approval-for-the-session on or off, from the chip in the chat.
      const kind = autoKindOf(body.kind);
      if (typeof body.on !== "boolean") throw new HttpError(400, "on must be true or false");
      await hub.edit(id, (s) => void (s.autoApprove = withAuto(s.autoApprove, kind, body.on)));
      noteSession(id);
      audit("autoapprove.changed", { session: id, kind, on: body.on, via: "autoapprove", who: whoOf(req) });
      break;
    }
    case "answer": {
      if (body.text !== undefined) {
        throw new HttpError(409, "Nothing is waiting for typed text. A step that asked a question is answered on the plan card, and the plan is run again.", {
          reason: "wrong answer",
        });
      }
      const paths = body.paths;
      const valid =
        Array.isArray(paths) &&
        paths.length > 0 &&
        paths.every((p) => typeof p?.path === "string" && p.path && (p.kind === "file" || p.kind === "folder"));
      if (!valid) throw new HttpError(400, "paths must be a list of { path, kind }, with kind file or folder");
      const picked = paths.map((p: any) => ({ path: p.path, kind: p.kind, ...(p.asWorkingDir === true && p.kind === "folder" && { asWorkingDir: true }) }));
      const askId = askIdOf(body);
      await answeredAsk(req, id, askId, { decision: "paths", approved: true, paths: picked }, () => runners.answerAsk(id, askId, picked));
      break;
    }
    default:
      throw new HttpError(404, "Unknown command");
  }
  sendJson(res, 200, { ok: true, revision: await hub.currentRevision(target), ...extra });
  return true;
}
