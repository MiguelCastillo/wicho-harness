// Starts a plan run from what the page chose: the `run` command's real
// starter. The page sends only the choices (which server, which model, tools
// and thinking on or off); everything else is looked up here, so a run is
// built from what is saved, not from what a page happens to hold.
//
//  - The session comes from its session.json (the page saves before it runs).
//    A plan that has not started is moved into a new thread first (the thread
//    is the session that runs); see startFromOptions.
//  - The connector comes from the server's list, which says whether a key is
//    set (`hasKey`) and never holds the key itself. The key stays in
//    settings.json, and the proxy adds it to each request the run makes, so
//    nothing in a run, its events or the saved session has one.
//  - The models and the tool context come from the server's own /api, the way
//    the page asks for them (see setApiOrigin in shared/api.ts).
//
// Then it starts the runner (backend/sessions/runners.ts), which runs shared/agent's
// runPlan with shared/harness/runnerReply's makeReply unless a test passes fakes.

import { randomUUID } from "node:crypto";
import { serverHost } from "./harnessHost.ts";
import { getConnectors, getToolContext, listModels, modelWithholdsTools } from "../../shared/api.ts";
import type { Connector, Model, Session, ToolContext } from "../../shared/types/index.ts";
import { cleanPersona } from "../../shared/state/persona.ts";
import { isFreshPlan, planToThread, repairPlanAnchors } from "../../shared/harness/index.ts";
import { attachedPaths } from "../../shared/harness/index.ts";
import type { RunnerEnv } from "../../shared/harness/index.ts";
import { type AsideDeps, startAside } from "./aside.ts";
import { chooseThread } from "../work/chooseThread.ts";
import type { RunOptions } from "./commands.ts";
import { HttpError } from "../api/http.ts";
import * as hub from "./runHub.ts";
import { type RunnerDeps, isRunning, startRunner, startTurn } from "./runners.ts";
import { CREATE_ITEMS, environmentChanges, environmentForCreate, requiredProblems } from "./sessionEnvironment.ts";
import { deleteSession, readSession, revisionOf } from "./sessionFile.ts";
import { logEnvironment } from "./sessions.ts";
import { load } from "./store.ts";
import { stepCheckEnv } from "./stepCheckKinds.ts";
import { answerVerificationEnv } from "./verificationKinds.ts";
import { type MakeWorktree, threadWorktree, withWorktreeRules } from "../work/threadWorktree.ts";

// Runs one request to the server's own /api. A failure is a plain sentence
// for the page, not a stack: the server being unreachable is the likely cause.
async function ask<T>(what: string, request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (e: any) {
    throw new HttpError(502, `The plan didn't start: ${what}. ${e?.message ?? e}`, { reason: "unreachable" });
  }
}

// A chat with no connection or no model stored runs nothing: the page's choice
// is never a stand-in for the stored one.
export const NO_MODEL_TO_RUN = "This chat has no model chosen, so nothing was sent. Choose a model and send again.";

// The stored connection and model every run uses (replies, plan steps,
// threads, queued messages), or a 409 when either is missing. The refusal's
// `fields` names each missing one, for the page to mark its picker.
export function storedModel(session: any): { connectorId: string; model: string } {
  const connectorId = typeof session?.connectorId === "string" ? session.connectorId : "";
  const model = typeof session?.model === "string" ? session.model : "";
  if (!connectorId || !model) throw new HttpError(409, NO_MODEL_TO_RUN, { reason: "no model", fields: requiredProblems(session ?? {}) });
  return { connectorId, model };
}

// What a run needs besides the session. The connection and model are the
// session's stored ones (storedModel), never what the page sent; the options
// carry only the other switches (tools, model settings).
export async function buildEnv(session: any, options: RunOptions): Promise<RunnerEnv> {
  const stored = storedModel(session);
  const { connectors } = await ask("couldn't read the list of servers", getConnectors());
  // The list's own entries: `hasKey`, never the key.
  const connector: Connector | undefined = connectors.find((c) => c.id === stored.connectorId);
  if (!connector) {
    throw new HttpError(409, "That server isn't in your list any more, so the plan didn't start. Pick a server and run it again.", {
      reason: "no connector",
      fields: requiredProblems(session, connectors),
    });
  }
  const { preferences } = await ask("couldn't read the settings", load());
  const attachments = Array.isArray(session.attachments) ? session.attachments : [];
  // Fixed for the session's first reply, so its system prompt never changes
  // (see makeReply); until then it is the working directory.
  const workingDir: string | null = typeof session.workingDir === "string" ? session.workingDir : null;
  const promptDir = session.promptDir === undefined ? (session.workingDir ?? null) : session.promptDir;
  const models: Model[] = await ask(`couldn't ask ${connector.name} for its models`, listModels(connector.id));
  const toolContext: ToolContext = await ask(
    "couldn't read the tools",
    getToolContext(
      workingDir,
      attachedPaths(attachments),
      promptDir,
      typeof session.id === "string" ? session.id : undefined,
      cleanPersona(session.persona),
      typeof session.personaText === "string" ? session.personaText : undefined,
      session.projectInstructions === null || typeof session.projectInstructions === "object" ? session.projectInstructions : undefined,
      await modelWithholdsTools(connector.id, stored.model, connector.kind),
      true,
    ),
  );
  return {
    connector,
    model: stored.model,
    models,
    host: serverHost,
    toolContext,
    toolsOn: options.toolsOn,
    modelOptions: options.modelOptions,
    // Settings → Agent, "Verification loop": the chosen verification kind, resolved by id.
    ...answerVerificationEnv(preferences),
    // Settings → Agent, "Step check": whether plan steps get the model check, fixed for this run.
    ...stepCheckEnv(preferences),
    ...(typeof preferences.reasoningEffort === "string" && preferences.reasoningEffort !== "" ? { reasoningEffort: preferences.reasoningEffort } : {}),
    // Settings → Agent, "Smart trimming", for chat replies and plan steps, fixed for this run.
    smartTrimming: preferences.smartTrimming,
  };
}

export interface StartDeps extends RunnerDeps {
  // Ids for new threads; tests choose their own.
  newId?: () => string;
  // Makes a thread's worktree; git unless a test passes a fake.
  makeWorktree?: MakeWorktree;
}

// A plan that has not started moves into a thread of its own, and runs there
// (the choice of thread is chooseThread's). The thread is saved first, then
// the session it came from, without the plan and with a note where it was;
// only then does the run start on the thread. Nothing is saved until the
// server and the tools have answered, so a refusal leaves no thread behind.
// If the session changed since it was read (a save from a page, or a second
// window starting the same plan), the thread is deleted again and nothing
// started. If the run itself can't begin after both are saved, the thread
// stays: it holds the plan, and Run there starts it in place.
// A thread is a new chat, so it goes through the same create check as a
// draft's first Send (environmentForCreate): its environment is the parent's
// stored connection, model, folders and persona, never the page's. A parent
// with no connection or model, or a connection no longer in Settings, moves
// nothing: a 409 before anything is asked or written.
const NO_MODEL_FOR_THREAD = "This chat has no model chosen, so the plan wasn't moved to a new chat. Choose a model and run it again.";

async function threadEnvironment(parent: any): Promise<Record<string, unknown>> {
  const { connectors } = await load();
  const check = environmentForCreate(parent, connectors);
  if (check.ok) return check.environment;
  if (check.fields.some((f) => f.field === "connectorId" && f.problem === "unknown")) {
    throw new HttpError(
      409,
      `This chat's connection "${parent.connectorId}" isn't in Settings, so the plan wasn't moved to a new chat. Choose another connection and run it again.`,
      { reason: "no connector", fields: check.fields },
    );
  }
  throw new HttpError(409, NO_MODEL_FOR_THREAD, { reason: "no model", fields: check.fields });
}

async function startInThread(
  id: string,
  disk: any,
  moved: { parent: Session; child: Session },
  options: RunOptions,
  deps: StartDeps,
): Promise<string> {
  const childId = moved.child.id;
  const environment = await threadEnvironment(disk);
  // The child's environment is exactly what the check gave: an item it left
  // out (no persona, say) is left out, not copied as it happened to be.
  const bare: Record<string, unknown> = { ...moved.child };
  for (const key of CREATE_ITEMS) delete bare[key];
  const checked = { ...bare, ...environment } as unknown as Session;
  moved = { ...moved, child: checked };
  const env = await buildEnv(moved.child, options);
  // With the planWorktrees switch on, the thread gets its own copy of the project
  // first; its record (or the note that it couldn't be made) goes in the thread.
  const own = await threadWorktree(moved.child, deps.makeWorktree);
  // With a copy, every step runs in it: its folder is the thread's working
  // directory, and its path, branch and rules go in the plan's context.
  const child: Session = own.worktree
    ? { ...moved.child, workingDir: own.worktree.path, planContext: withWorktreeRules(moved.child.planContext, own.worktree) }
    : moved.child;
  const runEnv = own.worktree ? await buildEnv(child, options) : env;
  const now = Date.now();
  await hub.replace(childId, () => ({
    ...child,
    messages: [...(moved.child.messages ?? []), ...own.messages],
    title: moved.child.title.slice(0, 100),
    modelName: null,
    userName: null,
    createdAt: now,
    updatedAt: now,
  }));
  logEnvironment(childId, "created", environmentChanges(undefined, child));
  try {
    await hub.replace(id, () => ({ ...moved.parent, updatedAt: now }), revisionOf(disk));
  } catch (e) {
    await hub.remove(childId, () => deleteSession(childId)).catch(() => {});
    if (e instanceof HttpError && e.extra.reason === "stale revision") {
      throw new HttpError(409, "This session changed just now, so the plan wasn't started. Look at the session again and run it.", {
        reason: "stale revision",
      });
    }
    if (e instanceof HttpError && e.extra.reason === "run active") {
      throw new HttpError(409, "This plan is already running.", { reason: "already running" });
    }
    throw e;
  }
  await startRunner(childId, runEnv, deps);
  return childId;
}

// Starts one chat reply for the saved session: the `message` command for a
// session with no run. The page saved the session first (the messages before
// this one, so Resend has cut the failed reply off); the model's history is
// that, plus `text`. Built from the same choices as a plan run, plus the
// planning switch. Answers once the run has begun; the reply streams after
// that. Refused (409) if a run began in the meantime; 404 for a session with
// no file.
export async function startTurnFromOptions(
  id: string,
  text: string,
  options: RunOptions & { planning: boolean; replyTo?: string; compact?: boolean },
  deps: RunnerDeps = {},
): Promise<void> {
  const disk = await readSession(id);
  if (!disk) throw new HttpError(404, "No such session");
  const env = await buildEnv(disk, options);
  // When this reply ends normally, the next message in the session's queue is
  // sent the same way, with the choices it was queued with.
  const next =
    deps.next ??
    ((nextId, item) =>
      startTurnFromOptions(
        nextId,
        item.text,
        {
          connectorId: item.options.connectorId ?? "",
          model: item.options.model,
          toolsOn: item.options.toolsOn,
          modelOptions: item.options.modelOptions,
          planning: item.options.planning === true,
          images: item.images,
          replyTo: item.replyTo,
        },
        deps,
      ));
  await startTurn(id, env, { text, planning: options.planning, images: options.images, replyTo: options.replyTo, compact: options.compact }, { ...deps, next });
}

// Starts the reply that answers a message sent while a plan runs (the
// `message` command's plan-run branch; see aside.ts). Built from the same
// choices as the run. Answers once the message is in the session; the answer
// streams after that. Refused (409) if no plan runs here or a reply is being
// answered beside the plan already; 404 for a session with no file.
export async function startAsideFromOptions(id: string, text: string, options: RunOptions, deps: AsideDeps = {}): Promise<void> {
  const disk = await readSession(id);
  if (!disk) throw new HttpError(404, "No such session");
  const env = await buildEnv(disk, options);
  await startAside(id, env, text, deps);
}

// Starts the saved session's plan and says which session it runs in. Answers
// once the run has begun (the hub marks that session as running); the run goes
// on after that. A plan that has not started moves into a new thread and runs
// there (the answer is the thread's id); one that has started, or that was
// moved in already, runs where it is (the answer is `id`). Refused (409) if it
// is running already, there's nothing to run, or the server isn't in the list;
// 404 for a session with no file.
export async function startFromOptions(id: string, options: RunOptions, deps: StartDeps = {}): Promise<{ sessionId: string }> {
  if (isRunning(id)) throw new HttpError(409, "This plan is already running.", { reason: "already running" });
  const disk = await readSession(id);
  if (!disk) throw new HttpError(404, "No such session");

  const { revision: _revision, run: _run, ...saved } = disk;
  const loaded = { ...saved, attachments: Array.isArray(saved.attachments) ? saved.attachments : [] } as Session;
  // A Resend or Edit may have cut the turn that wrote the plan. Positions are
  // repaired before anything is built from them, so a thread note is never
  // made with a position that points at nothing (see repairPlanAnchors).
  const session = repairPlanAnchors(loaded);
  const repaired = session !== loaded;
  // Written only for a session no run record belongs to (a record may be
  // another server's); a stale or live one is left alone, and the run start
  // below meets the same refusal it always did.
  const persist = async () => {
    if (!repaired || disk.run) return;
    await hub.replace(id, () => ({ ...session, updatedAt: Date.now() }), revisionOf(disk)).catch(() => {});
  };
  if (loaded.plan && !session.plan) {
    // A plan that never ran, whose turn is gone: there is nothing to run.
    await persist();
    throw new HttpError(409, "The message that wrote this plan was removed from the chat, so the plan can't run. Ask for the plan again.", {
      reason: "plan turn removed",
    });
  }
  if (!session.planMovedIn && session.plan && isFreshPlan(session.plan, session.messages ?? [])) {
    const choice = chooseThread(session, session.plan);
    switch (choice.kind) {
      case "new": {
        const moved = planToThread(serverHost, session, (deps.newId ?? randomUUID)());
        if (moved) return { sessionId: await startInThread(id, disk, moved, options, deps) };
      }
    }
  }

  const env = await buildEnv(session, options);
  await persist();
  await startRunner(id, env, deps);
  return { sessionId: id };
}
