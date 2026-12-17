// The reply a runner sends, for each plan step and for a chat turn: one reply
// without React (it used to be Chat's reply(), and Chat no longer has one).
// Everything runTurn reports is written into the runner's session, so the
// session is the same whether or not Chat is showing it. No React in this file.

import type { Attachment, Session, ToolCall } from "../types/index.ts";
import { type RunPlanCallbacks, type RunTurnCallbacks, runTurn, turnPurpose } from "./agent.ts";
import { verifyAnswer } from "./verification.ts";
import { CHECK_TOOLS } from "./plan.ts";
import { INTERRUPTED } from "./helpers.ts";
import { askForSessionName } from "./sessionNaming.ts";
import { splitAsides, weaveAsides } from "./asides.ts";
import { summaryOf } from "./compact.ts";
import { repeatedCalls } from "./forgottenCalls.ts";
import { threadsUpdate } from "./planThread.ts";
import { jobsUpdate, withoutJobsUpdate } from "./jobNotes.ts";
import { cutItemsFor, cutState, replyWindow, requestCount, turnCount } from "./toolResults.ts";
import { stepReports } from "./planReports.ts";
import type { RunnerHandle, TurnUsage } from "./runnerTypes.ts";

// The paths of the attachments, the extra files and folders the disk tools
// may use. The working directory is not one of them: it travels as its own
// `workingDir` (see Session.workingDir).
export const attachedPaths = (as: Attachment[]): string[] => as.map((a) => a.path);

// Asks the server, fresh, whether the model is loaded, before a reply is made:
// Chat doesn't check first when you send a message, so this is where "not
// loaded" and "still loading" are said, in the reply. A server that doesn't
// report status has nothing to load, and one that can't be asked is left to
// fail the request with its own error. Not loaded: the runner's error says so.
export async function modelLoaded(h: RunnerHandle): Promise<boolean> {
  const { connector, model } = h.env;
  if (!connector || !model) return false;
  let status: string | undefined;
  try {
    status = (await h.env.host.listModels(connector.id)).find((m) => m.id === model)?.status;
  } catch {
    return true;
  }
  if (!status || status === "unknown" || status === "loaded") return true;
  h.setError(
    status === "loading"
      ? `${model} is still loading, so nothing was sent yet. Try again in a moment.`
      : `${model} isn't loaded, so nothing was sent. Load it with ▶ in the model menu, then try again.`,
  );
  return false;
}

// Builds the function that streams one reply for the runner: history from
// `before` (not the session's messages), the model's tool calls, a name for
// the session after its first good reply. Returns the messages it ended with
// and whether the model finished (not stopped, failed or cut off by a limit).
// `planStep`: the turn runs that plan step; its messages carry the step's id.
export function makeReply(h: RunnerHandle): RunPlanCallbacks["reply"] {
  return async (text, given, { planning = false, planStep, from, images, replyTo, compact = false, opensStep = false, retryNote = false, pickUpFull = false, answers } = {}) => {
    const { connector, model, toolsOn, modelOptions, toolContext } = h.env;
    // A plan step never sees a side question (see shared/harness/asides.ts): `before` is
    // the plan's own messages, and what the turn writes has them put back where
    // they were. A chat turn after the plan sees everything, side questions
    // included. As for the plan, `from` and the session's contextStart count the
    // messages without them.
    const { plain: before, groups: asides } = planStep ? splitAsides(given) : { plain: given, groups: [] };
    const first = h.getSession();
    // Where the model's history starts: the session's (moved by a compaction), or for
    // a plan step, the step's own first message (see runPlan).
    const start = Math.max(from ?? first.contextStart, first.contextStart);
    if (!connector) return { ok: false, messages: before };
    // Every request checks: the model may have been unloaded since the last.
    if (!(await modelLoaded(h))) return { ok: false, messages: before };
    // Fixed for the session's first reply, so its system prompt never changes.
    h.edit((s) => (s.promptDir === undefined ? { ...s, promptDir: s.workingDir ?? null } : s));
    // The persona the prompt was built for is saved by name the same way, unless
    // one was chosen already; after this nothing changes it (see persona.ts).
    h.edit((s) => h.env.host.withFrozenPersona(s, toolContext.persona));
    // The persona's text too, so editing its file waits for a compaction (which resets it) or a new chat.
    const fixedText = toolContext.personaText;
    h.edit((s) => (s.personaText === undefined && typeof fixedText === "string" ? { ...s, personaText: fixedText } : s));
    // And the project's instructions (null: fixed with no file).
    const fixedProject = toolContext.projectInstructions;
    h.edit((s) => (s.projectInstructions === undefined && fixedProject !== undefined ? { ...s, projectInstructions: fixedProject } : s));
    const forgotten = before.slice(0, start);
    // Attachments and tools that are off go the same way, as `update`, and
    // only when they changed since the last one the model saw.
    const seen = [...before.slice(start)].reverse().find((m) => m.update)?.update;

    // Collect every image ref from the history the model sees, plus the refs
    // of the message being sent (runTurn adds it to history later), read them
    // as base64, and build the map so streamChat gets the data (never saved).
    const history = before.slice(start);
    // What the cut counts: thinking shares the results' budget when the
    // connection says it goes back as plain text. The answer reaches the harness
    // through the host (Host.thinkingBack, the server's asks the connector the
    // way the request does, with this reply's purpose); asked once per reply,
    // since the environment is fixed. No member or no answer: results alone.
    const purpose = turnPurpose(0, { planning, planStep: !!planStep, aside: false });
    const items = cutItemsFor(await h.env.host.thinkingBack?.(connector.id, model, connector.kind, purpose).catch(() => undefined));
    // Old tool results this turn leaves out (shared/harness/toolResults.ts): decided once
    // here, from where the cut stood after the chat's last turn, so every
    // request of the turn starts as the one before it did. A plan step has a
    // history of its own, and its requests decide for themselves.
    // The model's context size, on every connection: it sets how heavy one
    // reply's results may get before the oldest go, and the end of the turn must
    // use the same window the requests did. Unknown keeps the fixed window.
    const contextSize = h.env.models.find((m) => m.id === model)?.contextSize;
    // Nothing is left out until the whole request reaches the start line: the
    // turn's first request's marks, its fixed part estimated from what it will
    // send and calibrated by the chat's last real count (replyWindow).
    const turnHistory = [...history, { role: "user", content: text }];
    const turnFixed = { messages: [...(toolContext.systemPrompt ? [{ role: "system", content: toolContext.systemPrompt }] : []), ...turnHistory], items, tools: toolsOn ? toolContext.definitions : undefined, scale: first.usage?.scale };
    const clearCount = planStep ? undefined : turnCount(turnHistory, first.toolResultCut, start, Date.now(), items, replyWindow(contextSize, turnFixed));
    if (clearCount !== undefined) {
      h.edit((s) => ({ ...s, toolResultCut: cutState(start, clearCount, s.toolResultCut?.lastRequestAt ?? 0, items) }));
    }
    // A chat message sends one report per step in place of the steps'
    // messages (shared/harness/planReports.ts): always for older plans (moved
    // aside when a new plan was written), and for the current plan once it
    // finished. Only what the requests carry changes: the saved chat keeps
    // every step message. A compaction gets the reports too, instead of the
    // steps' history, so a chat too full to send whole can still be
    // compacted. Only a plan step gets none (a side question doesn't come
    // here).
    const reports = planStep ? [] : stepReports([...history, { role: "user", content: text }], first.plan, first.pastPlans ?? []);
    // Mutable: a tool that saves an image mid-turn adds its bytes here, and
    // the turn loop's next request carries them.
    // Mutable: the turn loop adds bytes here for images a tool saves during
    // this turn, and they reach the wire on later requests.
    // The same object is passed to the turn loop: when a tool saves an image
    // mid-turn, its bytes are added here, and the loop's next request carries them.
    const imageMap: Record<string, string> = {};
    const refs = [...history.flatMap((m) => m.images ?? []), ...(images ?? [])];
    const tried = new Set<string>();
    for (const img of refs) {
      if (tried.has(img.id)) continue;
      tried.add(img.id);
      try {
        const buf = await h.readImage!(h.sessionId, img.id);
        imageMap[img.id] = buf.toString("base64");
      } catch {
        // Missing file: skip it (the wire step adds a note).
      }
    }

    // Jobs whose server is gone are marked lost first, so the update below can
    // say they ended. One that can't be checked is reported as it stands.
    await h.env.host.settleJobs?.(h.sessionId).catch(() => undefined);

    const controller = new AbortController();
    const started = performance.now();
    const now = h.getSession();

    // The saved copy says "interrupted" while a request is in flight, as Chat's
    // does, so a reload during a reply doesn't look like a finished one.
    let failed: string | null = null;
    let streaming = false;
    const syncFailed = () =>
      h.edit((s) => {
        const f = streaming ? INTERRUPTED : failed;
        // A new request is going out: the last ending no longer applies.
        const stale = streaming && !!s.endedBy;
        return s.failed === f && !stale ? s : { ...s, failed: f, ...(stale ? { endedBy: null } : {}) };
      });

    // Verification (verification.ts): only for a main-chat reply, never
    // a plan step or a compaction (runTurn skips side questions and the rest
    // too). It asks the session's stored connection and model, the same as the
    // reply, and reads with the read-only tools, limited to the chat's working
    // directory and attachments, under a chat id of its own, the way the step
    // check uses `:check`.
    const consumed = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, clearedResults: 0, clearedTokens: 0, rereads: 0, thinkingReads: 0 };
    let counted = false;
    // What a plan step's own compactions consumed (compact.ts): a line of its
    // own, round "compaction", so the step's line is its work alone.
    const compacting = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, contextTokens: 0, counted: false };
    // What verification consumed: added into `consumed` too, so the turn's
    // record, the daily totals and the daily limit count it, and kept apart so
    // the usage report can say which part was verification.
    let checkUsed: TurnUsage["answerCheck"];

    const verifyAnswers = h.env.verifyAnswers === true && !planStep && !compact;
    const verify: RunTurnCallbacks["verifyAnswer"] = verifyAnswers
      ? async (question, soFar, replyMessages, signal) => {
          const s = h.getSession();
          const read = async (call: ToolCall) => {
            const out = await h.env.host.runTool(
              call,
              { chatId: `${h.sessionId}:verification`, workingDir: s.workingDir ?? null, attachments: attachedPaths(s.attachments) },
              signal,
            );
            return "result" in out ? out.result : "Error: that isn't attached to this session";
          };
          const tools = toolContext.definitions.filter((d: any) => CHECK_TOOLS.has(d?.function?.name));
          const checked = await verifyAnswer(
            h.env.host,
            { connectorId: connector.id, kind: connector.kind, api: connector.api, model, options: modelOptions, tools, read },
            question,
            soFar,
            replyMessages,
            signal,
          );
          // The chosen verification kind, stamped as is (the harness doesn't
          // interpret it), so the saved result says which kind ran.
          const checkKind = h.env.verificationKind;
          const found = checkKind ? { ...checked, kind: checkKind } : checked;
          // A check that threw never gets here, and one stopped before its
          // verdict is dropped by the turn loop: neither adds anything, so what
          // is counted matches the check saved on the reply.
          if (found.usage && !signal.aborted) {
            const u = found.usage;
            consumed.input += u.input;
            consumed.output += u.output;
            consumed.cacheRead += u.cacheRead;
            consumed.cacheWrite += u.cacheWrite;
            counted = true;
            const was = checkUsed ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
            checkUsed = {
              input: was.input + u.input,
              output: was.output + u.output,
              cacheRead: was.cacheRead + u.cacheRead,
              cacheWrite: was.cacheWrite + u.cacheWrite,
              verdict: found.verdict,
              ...(checkKind ? { kind: checkKind } : {}),
            };
          }
          return found;
        }
      : undefined;

    // How full the conversation was at the turn's latest request.
    let contextTokens = 0;

    const callbacks: RunTurnCallbacks = {
      host: h.env.host,
      setMessages: (messages) => h.edit((s) => ({ ...s, messages: asides.length ? weaveAsides(messages, asides) : messages })),
      setError: h.setError,
      setFailed: (f) => {
        failed = f;
        syncFailed();
      },
      setUsage: (u, round) => {
        if (!u) return;
        if (round === "compaction") {
          h.edit((s) => ({ ...s, usage: u }));
          if (u.contextTokens > 0) compacting.contextTokens = u.contextTokens;
          if (u.inputTokens !== undefined || u.outputTokens !== undefined || u.cacheReadTokens !== undefined || u.cacheWriteTokens !== undefined) {
            compacting.input += u.inputTokens ?? 0;
            compacting.output += u.outputTokens ?? 0;
            compacting.cacheRead += u.cacheReadTokens ?? 0;
            compacting.cacheWrite += u.cacheWriteTokens ?? 0;
            compacting.counted = true;
          }
          return;
        }
        if (u.contextTokens > 0) contextTokens = u.contextTokens;
        // A request has just finished: the cache lives five minutes from now.
        h.edit((s) => ({
          ...s,
          usage: u,
          ...(clearCount !== undefined && s.toolResultCut ? { toolResultCut: { ...s.toolResultCut, lastRequestAt: Date.now() } } : {}),
        }));
        // A turn with tool calls makes several requests; add them up.
        if (u.inputTokens !== undefined || u.outputTokens !== undefined || u.cacheReadTokens !== undefined || u.cacheWriteTokens !== undefined) {
          consumed.input += u.inputTokens ?? 0;
          consumed.output += u.outputTokens ?? 0;
          consumed.cacheRead += u.cacheReadTokens ?? 0;
          consumed.cacheWrite += u.cacheWriteTokens ?? 0;
          // What leaving old tool results out saved, and what it cost (toolResults.ts).
          consumed.clearedResults += u.clearedResults ?? 0;
          consumed.clearedTokens += u.clearedTokens ?? 0;
          consumed.rereads += u.rereads ?? 0;
          // Calls that read back thinking the requests left out (replyLog's thinkingReads).
          consumed.thinkingReads += u.thinkingReads ?? 0;
          counted = true;
        }
      },
      setAbort: (c, kind) => {
        streaming = c !== null;
        syncFailed();
        h.setAbort(c, kind);
      },
      killSignal: h.killSignal,
      flush: h.flush,
      callEffect: h.callEffect ? (c) => h.callEffect!(c.name, c.arguments) : undefined,
      // Chat refreshes its own model list; there is nothing to refresh here.
      refreshModels: () => {},
      askUser: h.askUser,
      attach: (a) =>
        h.edit((s) => (s.attachments.some((x) => x.path === a.path) ? s : { ...s, attachments: [...s.attachments, a] })),
      // Only a chat with none; one that has a working directory keeps it.
      setWorkingDir: (path) => h.edit((s) => (s.workingDir ? s : { ...s, workingDir: path })),
      // Replaces any earlier proposal and its note together.
      setPlanProposal: (planProposal, planProposalNote) => h.edit((s) => ({ ...s, planProposal, planProposalNote })),
      setPastPlans: (fn) => h.edit((s) => ({ ...s, pastPlans: fn(s.pastPlans ?? []) })),
      setPlanAnchor: (planAnchor) => h.edit((s) => ({ ...s, planAnchor })),
      setPlanContext: (planContext) => h.edit((s) => ({ ...s, planContext })),
      setPlanSummary: (planSummary) => h.edit((s) => ({ ...s, planSummary })),
      setPlanId: (planId) => h.edit((s) => ({ ...s, planId })),
      changePlan: (plan) => {
        h.planRef.current = plan;
      },
      // The latest todos, for calls within one reply.
      todosRef: {
        get current() {
          return h.getSession().todos ?? [];
        },
        set current(todos) {
          h.edit((s) => ({ ...s, todos }));
        },
      },
      changeTodos: (todos) => h.edit((s) => ({ ...s, todos })),
      planRef: h.planRef,
      planRunningRef: h.planRunningRef,
      planAnchor: now.planAnchor ?? null,
      planContext: now.planContext ?? null,
      planSummary: now.planSummary ?? null,
      planId: now.planId ?? null,
      ...(verify ? { verifyAnswer: verify } : {}),
    };

    // A turn that throws before its own error handling (building the request,
    // say) would leave the saved copy at "interrupted" for good, with no reason.
    // Save the reason, then let the error go on as before.
    const guarded = async <T,>(run: () => Promise<T>): Promise<T> => {
      try {
        return await run();
      } catch (e) {
        if (!controller.signal.aborted && !planStep) failed = String(e);
        streaming = false;
        syncFailed();
        throw e;
      }
    };

    // A plan step's request has no create_plan and no text about it: a running
    // plan never changes. Without `step` (a context built for the page) a step
    // gets the main chat's. A step reply that is an answer (`answers`, say the
    // reply to a failed check) also gets that kind's answer tools, after the
    // others; no other request has them, the main chat's never.
    const step = toolContext.step;
    const sent = planStep && step
      ? { ...step, definitions: answers ? [...step.definitions, ...(step.answerDefinitions?.[answers] ?? [])] : step.definitions }
      : toolContext;

    const result = await guarded(() => runTurn(
      {
        connectorId: connector.id,
        kind: connector.kind,
        api: connector.api,
        model,
        toolsOn,
        modelOptions,
        cutItems: items,
        ...(h.env.reasoningEffort ? { reasoningEffort: h.env.reasoningEffort } : {}),
        planning,
        planStep,
        systemPrompt: sent.systemPrompt,
        toolDefinitions: sent.definitions,
        // How the chat's threads ended goes the same way: when one ends, the next
        // message carries it. Ended background jobs go last, each once, and
        // the last update is compared without them (jobNotes.ts).
        toolContextUpdate: [toolContext.update, threadsUpdate(now.threads), jobsUpdate(now.jobs, before)].filter(Boolean).join("\n\n"),
        seenUpdate: withoutJobsUpdate(seen ?? ""),
        history: before.slice(start),
        forgotten,
        workingDir: now.workingDir ?? null,
        // The folder the prompt names as its working directory: the same for the
        // whole reply, so the chat's own skills don't move under it.
        promptDir: now.promptDir ?? null,
        attached: attachedPaths(now.attachments),
        chatId: h.sessionId,
        controller,
        started,
        text,
        images,
        replyTo,
        ...(compact ? { compact: true } : {}),
        ...(opensStep ? { opensStep: true } : {}),
        ...(retryNote ? { retryNote: true } : {}),
        ...(pickUpFull ? { pickUpFull: true } : {}),
        // A plan step compacts instead of cutting when the user chose it.
        ...(planStep && h.env.stepContext ? { stepContext: h.env.stepContext } : {}),
        ...(verifyAnswers ? { verifyAnswers: true } : {}),
        imagesBase64: Object.keys(imageMap).length > 0 ? imageMap : undefined,
        // So a tool that saves an image mid-turn can add its bytes to imageMap
        // (see the tool-result push in agent.ts).
        readImage: h.readImage,
        ...(clearCount !== undefined ? { clearCount } : {}),
        ...(contextSize ? { contextSize } : {}),
        // The chat's last real tokens per estimated one (its saved usage), so
        // the first request's estimate of its fixed part is calibrated.
        ...(first.usage?.scale ? { fixedScale: first.usage.scale } : {}),
        ...(reports.length ? { stepReports: reports } : {}),
      },
      callbacks,
    ));

    // Where the cut ended: further on if the turn was heavy on its own, so the
    // next turn goes on from there instead of sending those results again.
    // Without marks from a real count, the first request's marks, from the same
    // estimate of the fixed part its request made (system prompt, tools, text).
    if (clearCount !== undefined) {
      const turnMessages = result.messages.slice(start);
      const scale = h.getSession().usage?.scale ?? first.usage?.scale;
      const fixed = { messages: [...(sent.systemPrompt ? [{ role: "system", content: sent.systemPrompt }] : []), ...turnMessages], items, tools: toolsOn ? sent.definitions : undefined, scale };
      const ended = requestCount(turnMessages, clearCount, result.resultsWindow ?? replyWindow(contextSize, fixed), items);
      h.edit((s) => (s.toolResultCut && ended > s.toolResultCut.count ? { ...s, toolResultCut: { ...s.toolResultCut, count: ended } } : s));
    }

    // A compaction that got its summary moves the history start to the request
    // (shared/harness/compact.ts): the model is sent the request and the summary from here
    // on, and every message stays. The token count is stale now, so it goes, and
    // the system prompt is made again for the next reply (the working directory,
    // the persona's text), which costs nothing since the history is short.
    // Claude signs its thinking against the whole conversation before it, and
    // from here on that conversation is not sent: the compaction turn's replies
    // lose their signed blocks and are sent as their text and calls (as any
    // reply without signed thinking is), or Claude would refuse them.
    if (compact && result.ok) {
      const done = summaryOf(result.messages);
      if (done) {
        h.edit((s) => ({
          ...s,
          messages: s.messages.map((m, i) => {
            if (i <= done.at || !m.blocks) return m;
            const { blocks: _signed, ...rest } = m;
            return rest;
          }),
          contextStart: done.at,
          usage: null,
          promptDir: undefined,
          personaText: undefined,
          projectInstructions: undefined,
        }));
      }
    }

    // The step's place in the plan, so a line can be matched to the step's
    // messages; a step the plan no longer holds has none.
    const stepNumber = planStep ? (h.planRef.current ?? []).findIndex((s) => s.id === planStep) + 1 : 0;

    // A plan step's own compactions, summed over the turn, as one compaction
    // line with the step's number, beside the step's line.
    if (compacting.counted && h.recordUsage) {
      try {
        await h.recordUsage({
          sessionId: h.sessionId,
          provider: connector.name,
          model,
          input: compacting.input,
          output: compacting.output,
          cacheRead: compacting.cacheRead,
          cacheWrite: compacting.cacheWrite,
          clearedResults: 0,
          clearedTokens: 0,
          rereads: 0,
          thinkingReads: 0,
          ...(compacting.contextTokens > 0 ? { contextTokens: compacting.contextTokens } : {}),
          round: "compaction",
          ...(stepNumber > 0 ? { step: stepNumber } : {}),
          compaction: true,
        });
      } catch {
        // The log is not worth failing a reply for.
      }
    }

    // One usage record per turn, even one that failed or was stopped: the
    // tokens were used. Nothing is written when the provider gave no counts.
    if (counted && h.recordUsage) {
      try {
        await h.recordUsage({
          sessionId: h.sessionId,
          provider: connector.name,
          model,
          ...consumed,
          ...(contextTokens > 0 ? { contextTokens } : {}),
          round: compact ? "compaction" : planStep ? "step" : planning ? "planning" : "chat",
          ...(stepNumber > 0 ? { step: stepNumber } : {}),
          ...(compact ? { compaction: true } : {}),
          ...(checkUsed ? { answerCheck: checkUsed } : {}),
          // Calls repeated from before the history start: a chat turn only, since a
          // plan step starts with a history of its own.
          ...(!planStep && start > 0 ? { forgottenRereads: repeatedCalls(result.messages.slice(before.length), result.messages.slice(0, start)) } : {}),
        });
      } catch {
        // The log is not worth failing a reply for.
      }
    }

    // After a successful reply, ask the model to name the session if it has
    // no name yet. The name goes into the run's session, which the run saves
    // (and the list follows its save). It is not also sent as a rename request
    // to the server: that request is not waited for, so it could land after the
    // run had ended, as one more write to the session. The page had read the
    // session as the run left it, so its revision was then one behind, and its
    // next save (attaching a folder in Session settings, say) was refused as stale
    // and dropped, with the message behind the dialog.
    if (result.ok && !h.getSession().modelName) {
      // A naming step that bails leaves a trace in the server's log, when the
      // runner injected one: a silent skip is what hid the earlier "New
      // session" mystery, and it must be findable afterwards. The facts only —
      // no prompt, no answer text.
      const trace = h.logEvent
        ? (fields: Record<string, unknown>) => h.logEvent!("session.naming", { chat: h.sessionId, connector: connector.name, model, ...fields })
        : undefined;
      const name = await askForSessionName(h.env.host, result.messages, connector.id, model, controller.signal, connector.api, connector.kind, trace);
      if (name) h.edit((s: Session) => ({ ...s, modelName: name, title: name }));
    }

    return { ok: result.ok, messages: result.messages, error: result.error };
  };
}
