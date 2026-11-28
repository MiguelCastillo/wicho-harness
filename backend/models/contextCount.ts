// The exact size of a chat's system prompt and tool definitions, for the
// context popover: the provider's own counting call (a connection's countPlan,
// free), made with the chat's STORED connection and model, never the page's.
//
//   POST /api/sessions/<id>/context-count → {source:"counted", system, tools,
//     skills, conversation} or {source:"unavailable"}
//
// System and tools are exact. The conversation and the skills are what is left
// of the stored real prompt (contextTokens minus outputTokens) after them, split
// by the stored rows' ratio (exactBuckets). A provider that can't count, fails,
// is rate limited, or a chat with no stored usage answers "unavailable" (never
// an error). Only an unknown chat is a 404. No key is in the answer.
//
// The two exact numbers are kept per chat, keyed by a hash of the system prompt,
// the tool definitions, the model and the connection, so reopening the popover
// makes no calls and a changed prompt or tool list asks again. The rows are
// worked out again from the current stored usage on every answer.
//
// Later layer (not built): count the conversation too, or count in the
// background when the scale factor jumps, to show an uncounted piece.

import { createHash } from "node:crypto";
import { attachedPaths } from "../../shared/state/runnerReply.ts";
import { connection } from "../../shared/connections/index.ts";
import { modelWithholdsTools } from "../../shared/api.ts";
import { cleanPersona } from "../../shared/state/persona.ts";
import { exactBuckets } from "../../shared/state/contextBuckets.ts";
import { apiOf, callConnector, kindOf } from "./connectors.ts";
import { HttpError, type Route, sendJson } from "../api/http.ts";
import { readSession, sessionFolder } from "../sessions/sessionFile.ts";
import { load } from "../sessions/store.ts";
import { toolContextAnswer } from "../tools/tools.ts";

type Exact = { system: number; tools: number };
const cache = new Map<string, { key: string; exact: Exact }>();
const inFlight = new Map<string, Promise<Exact | undefined>>();

// For tests: forget what was counted.
export function forgetCounts() {
  cache.clear();
  inFlight.clear();
}

const unavailable = { source: "unavailable" } as const;

async function count(id: string, session: any, host: unknown): Promise<Exact | undefined> {
  const connectorId = typeof session.connectorId === "string" ? session.connectorId : "";
  const model = typeof session.model === "string" ? session.model : "";
  const connector = (await load()).connectors.find((c) => c.id === connectorId);
  if (!connector || !model) return undefined;
  const attachments = Array.isArray(session.attachments) ? session.attachments : [];
  const promptDir = session.promptDir === undefined ? (session.workingDir ?? null) : session.promptDir;
  const context = await toolContextAnswer(
    {
      workingDir: typeof session.workingDir === "string" ? session.workingDir : null,
      attachments: attachedPaths(attachments),
      promptDir,
      chatId: id,
      persona: cleanPersona(session.persona) ?? undefined,
      personaText: typeof session.personaText === "string" ? session.personaText : undefined,
      projectInstructions: session.projectInstructions === null || typeof session.projectInstructions === "object" ? session.projectInstructions : undefined,
      withoutTools: await modelWithholdsTools(connector.id, model, kindOf(connector)),
    },
    host,
  );
  const plan = connection(kindOf(connector)).countPlan(apiOf(connector), model, context.systemPrompt, context.definitions);
  if (plan === "unsupported") return undefined;
  const key = createHash("sha256").update(JSON.stringify([connectorId, model, context.systemPrompt, context.definitions])).digest("hex");
  const kept = cache.get(id);
  if (kept?.key === key) return kept.exact;
  const ask = (r: { path: string; headers: Record<string, string>; body: Record<string, unknown> }) => callConnector(connector, r.path, r.headers, r.body).then((a) => (a === undefined ? undefined : plan.read(a)));
  const [base, withSystem, withTools] = await Promise.all([ask(plan.baseline), ask(plan.withSystem), ask(plan.withTools)]);
  if (base === undefined || withSystem === undefined || withTools === undefined) return undefined;
  const exact = { system: Math.max(0, withSystem - base), tools: Math.max(0, withTools - base) };
  cache.set(id, { key, exact });
  return exact;
}

export async function contextCountRoutes({ req, res, parts, method }: Route): Promise<boolean> {
  if (!(parts[0] === "sessions" && parts.length === 3 && parts[2] === "context-count" && method === "POST")) return false;
  const id = parts[1];
  sessionFolder(id); // a bad id is a 400
  const session = await readSession(id);
  if (!session) throw new HttpError(404, "No such session");
  const usage = session.usage;
  const real = typeof usage?.contextTokens === "number" ? usage.contextTokens - (usage.outputTokens ?? 0) : 0;
  const stored = usage?.buckets;
  if (!(real > 0) || !stored) {
    sendJson(res, 200, unavailable);
    return true;
  }
  // One count at a time per chat: a second open while one is out shares it.
  let pending = inFlight.get(id);
  if (!pending) {
    pending = count(id, session, req.headers?.host)
      .catch(() => undefined)
      .finally(() => inFlight.delete(id));
    inFlight.set(id, pending);
  }
  const exact = await pending;
  if (!exact) {
    sendJson(res, 200, unavailable);
    return true;
  }
  sendJson(res, 200, { source: "counted", ...exactBuckets(real, exact.system, exact.tools, stored, usage.toolsInRequest === true) });
  return true;
}
