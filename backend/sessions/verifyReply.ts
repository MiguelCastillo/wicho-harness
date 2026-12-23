// Manual verification: the user clicks the verify button on a reply, and this
// runs the same check the turn loop runs automatically. The verdict is stamped
// on the message; if it says FIX, the correction prompt is sent and a new
// reply streams in.

import { verifyAnswer, verificationCorrectionPrompt, chatSoFar, CHECK_TOOLS, attachedPaths, isHandoff } from "../../shared/harness/index.ts";
import type { ChatMessage, ToolCall, VerificationResult } from "../../shared/types/index.ts";
import { getConnectors, getToolContext, modelWithholdsTools } from "../../shared/api.ts";
import { cleanPersona } from "../../shared/state/persona.ts";
import { HttpError } from "../api/http.ts";
import * as hub from "./runHub.ts";
import { readSession } from "./sessionFile.ts";
import { serverHost } from "./harnessHost.ts";
import { startTurnFromOptions, storedModel } from "./runStart.ts";
import { isRunning } from "./runners.ts";

// Verifies one reply in a session. Finds the question it answers, runs the
// check with the same read-only tools the automatic check uses, and if the
// verdict is FIX, sends the correction prompt and lets the model write a new
// reply. The corrected reply arrives through the normal session event stream.
export async function verifyReply(
  sessionId: string,
  messageIndex: number,
): Promise<{ ok: true; verdict: VerificationResult["verdict"] }> {
  const session = await readSession(sessionId);
  if (!session) throw new HttpError(404, "That session doesn't exist.", { reason: "no session" });

  // A reply is being written: verifying now would race it.
  if (isRunning(sessionId)) throw new HttpError(409, "A reply is still being written, so this reply can't be verified yet.", { reason: "reply running" });

  // Find the message to verify.
  if (!Number.isInteger(messageIndex) || messageIndex < 0 || messageIndex >= session.messages.length) {
    throw new HttpError(404, "That message doesn't exist in this session.", { reason: "no message" });
  }

  const message = session.messages[messageIndex] as ChatMessage;
  if (message.role !== "assistant") {
    throw new HttpError(400, "That message is not a reply.", { reason: "not a reply" });
  }

  // The chat's stored connection and model (never the page's), or a 409.
  const stored = storedModel(session);

  // Find the question this reply answers: the last user message before it that
  // isn't a plan-step note, a side question, a compaction or a plan handoff
  // request (the app's, not the user's).
  let questionIndex = -1;
  for (let i = messageIndex - 1; i >= 0; i--) {
    const m = session.messages[i] as ChatMessage;
    if (m.role === "user" && !m.seenByStep && !m.notSeen && !m.aside && !m.compaction && !isHandoff(m)) {
      questionIndex = i;
      break;
    }
  }

  if (questionIndex === -1) {
    throw new HttpError(400, "No question found for this reply.", { reason: "no question" });
  }

  const question = session.messages[questionIndex].content;
  const replyMessages = session.messages.slice(questionIndex + 1, messageIndex + 1);

  // The connection's own kind and api, from the server's list (the saved
  // session doesn't hold them), or a 409 when it's gone.
  const { connectors } = await getConnectors();
  const connector = connectors.find((c) => c.id === stored.connectorId);
  if (!connector) throw new HttpError(409, "That server isn't in your list any more, so this reply can't be verified.", { reason: "no connector" });

  // The read-only tools the automatic check uses, built the same way (the
  // working directory and attachments of the chat), so a manual check reads
  // with the same tools and under the same limits.
  const attachments = Array.isArray(session.attachments) ? session.attachments : [];
  const workingDir: string | null = typeof session.workingDir === "string" ? session.workingDir : null;
  const promptDir = session.promptDir === undefined ? workingDir : session.promptDir;
  const toolContext = await getToolContext(
    workingDir,
    attachedPaths(attachments),
    promptDir,
    typeof session.id === "string" ? session.id : undefined,
    cleanPersona(session.persona),
    typeof session.personaText === "string" ? session.personaText : undefined,
    session.projectInstructions === null || typeof session.projectInstructions === "object" ? session.projectInstructions : undefined,
    await modelWithholdsTools(connector.id, stored.model, connector.kind),
  );
  const tools = toolContext.definitions.filter((d: any) => CHECK_TOOLS.has(d?.function?.name));
  const read = async (call: ToolCall) => {
    const out = await serverHost.runTool(
      call,
      { chatId: `${sessionId}:verification`, workingDir, attachments: attachedPaths(attachments) },
      undefined,
    );
    return "result" in out ? out.result : "Error: that isn't attached to this session";
  };

  // Mark the reply as being checked, so the page's live line can say so.
  await hub.edit(sessionId, (s) => {
    const msg = s.messages[messageIndex] as any;
    if (msg) s.messages[messageIndex] = { ...msg, answerChecking: true };
  });

  // Run the verification.
  const controller = new AbortController();
  let result: VerificationResult;
  try {
    result = await verifyAnswer(
      serverHost,
      { connectorId: connector.id, kind: connector.kind, api: connector.api, model: stored.model, options: {}, tools, read },
      question,
      chatSoFar(session.messages.slice(0, questionIndex)),
      replyMessages,
      controller.signal,
    );
  } catch (err: any) {
    // Verification failed: clear the checking flag and report the error.
    await hub.edit(sessionId, (s) => {
      const msg = s.messages[messageIndex] as any;
      if (msg) {
        const { answerChecking, ...rest } = msg;
        s.messages[messageIndex] = rest;
      }
    });
    throw new HttpError(500, `Verification failed: ${err?.message ?? err}`, { reason: "verification failed" });
  }

  // Stamp the verdict on the message.
  await hub.edit(sessionId, (s) => {
    const msg = s.messages[messageIndex] as any;
    if (msg) {
      const { answerChecking, ...rest } = msg;
      s.messages[messageIndex] = { ...rest, answerCheck: result };
    }
  });

  // If FIX, send the correction prompt and let the model write a new reply.
  if (result.verdict === "fix") {
    const correctionPrompt = verificationCorrectionPrompt(result.fix ?? "", question);
    await startTurnFromOptions(
      sessionId,
      correctionPrompt,
      { connectorId: connector.id, model: stored.model, toolsOn: true, modelOptions: {}, planning: false },
    );
  }

  return { ok: true, verdict: result.verdict };
}