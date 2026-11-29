import type { Session } from "../types/index.ts";
import { readTodos } from "../harness/index.ts";
import { closeOpenToolCalls } from "../harness/index.ts";
import { readQueue } from "./queue.ts";
import { isEndKind } from "../harness/index.ts";

// A session as chat opens it, with a default for every field it reads: shared
// or imported session.json files may lack some, and chat showed a blank page.
export function withSessionDefaults(s: Session): Session {
  const { connectorId, ...rest } = s;
  return {
    ...rest,
    // Left out when missing or not text, so an old chat has none.
    ...(typeof connectorId === "string" && connectorId ? { connectorId } : {}),
    messages: Array.isArray(s.messages) ? closeOpenToolCalls(s.messages) : [],
    contextStart: typeof s.contextStart === "number" ? s.contextStart : 0,
    attachments: Array.isArray(s.attachments) ? s.attachments : [],
    // Older files are converted when the server reads them (readSession).
    workingDir: typeof s.workingDir === "string" ? s.workingDir : null,
    usage: s.usage ?? null,
    failed: s.failed ?? null,
    endedBy: isEndKind(s.endedBy) ? s.endedBy : null,
    plan: Array.isArray(s.plan) ? s.plan : null,
    planSummary: typeof s.planSummary === "string" ? s.planSummary : null,
    pastPlans: Array.isArray(s.pastPlans) ? s.pastPlans : [],
    todos: readTodos(s.todos),
    parentId: typeof s.parentId === "string" ? s.parentId : null,
    threads: Array.isArray(s.threads) ? s.threads : [],
    titleHint: typeof s.titleHint === "string" ? s.titleHint : null,
    planMovedIn: s.planMovedIn === true,
    // The server's queue of messages sent during a reply (see readQueue).
    queue: readQueue(s.queue),
    queuePaused: s.queuePaused === true,
  };
}
