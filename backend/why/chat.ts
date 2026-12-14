// The saved facts about one chat, for the `why` command (see docs/guide.md).
//
// Read only: this file reads session.json files and writes nothing. It is not
// recovery code. Recovery (restart.ts, runRecord.ts, settleStale in runHub.ts)
// must never depend on it, and it takes its facts from the saved session only.
//
// It never returns message text, drafts, prompts or queued messages. What it
// does return: the title, ids, each plan step's status and note, how the last
// run ended, the queue's size and pause, the run record's owner, and counts of
// what each reply's request carried about thinking (per step and in all).
//
// `root` is the app data folder (by default the one under home), so a test can
// point it at a temp folder.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { dataDir } from "../platform/dataDir.ts";

export const defaultRoot = () => dataDir();

const NOTE_MAX = 300;
const clip = (s: unknown): string | null => {
  if (typeof s !== "string" || !s) return null;
  return s.length > NOTE_MAX ? `${s.slice(0, NOTE_MAX)}…` : s;
};
const str = (s: unknown): string | null => (typeof s === "string" && s ? s : null);

// What a group of replies' requests carried about thinking, from each
// assistant message's saved replyLog. A count is over the replies that
// recorded it; `recorded` says how many did, so a reply saved before a field
// existed counts as "not recorded", never as zero.
export interface Counted {
  count: number;
  recorded: number;
}

export interface ThinkingFacts {
  requests: number; // assistant messages, one request each
  asked: Counted; // requests that asked the model to think
  withReasoning: number; // replies whose saved message holds thinking text
  // Efforts sent, by value ("none" when a recording reply sent none). Recorded
  // only on replies that also saved thinkingBack, the two being saved together.
  efforts: { values: Record<string, number>; recorded: number };
  sentBack: Counted; // requests that sent at least one earlier turn's thinking
  // Replies whose request recorded read-backs of dropped thinking
  // (replyLog.thinkingReads), and the calls in them. Recorded only on replies
  // that made calls, so a reply without them counts as not recorded, not zero.
  readBacks: Counted;
}

export interface StepFacts {
  n: number; // 1-based position
  status: string;
  summary: string | null;
  note: string | null;
  thinking: ThinkingFacts;
  compaction: StepCompactionFacts;
}

// A plan step's own compactions (`stepContext` "compact"): how many got a
// summary (one saved compaction request each; one that got none is taken back
// out), and the requests cut as in trim mode because every try failed
// (replyLog.compactionFallback), by the last try's reason.
export interface StepCompactionFacts {
  summaries: number;
  fellBack: number;
  reasons: Record<string, number>;
}

const REASON_MAX = 40;

export function stepCompactionFacts(messages: any[]): StepCompactionFacts {
  const c: StepCompactionFacts = { summaries: 0, fellBack: 0, reasons: {} };
  for (const m of messages) {
    if (m?.role === "user" && m.compaction === true) c.summaries++;
    const f = m?.role === "assistant" && m.replyLog && typeof m.replyLog === "object" ? m.replyLog.compactionFallback : null;
    if (!f || typeof f !== "object") continue;
    c.fellBack++;
    const r = typeof f.reason === "string" && f.reason ? f.reason.slice(0, REASON_MAX) : "unknown";
    c.reasons[r] = (c.reasons[r] ?? 0) + 1;
  }
  return c;
}

export interface RunFacts {
  status: string | null;
  kind: "turn" | "plan";
  startedAt: number | null;
  endedBy: string | null;
  owner: { port: number | null; pid: number | null; serverId: string | null; checkedAt: number | null } | null;
  checkInAgeSeconds: number | null; // null when the owner has no check-in time
}

export interface ChatFacts {
  id: string;
  title: string; // the title the list shows: userName, else modelName, else title
  updatedAt: number | null;
  parentId: string | null;
  // Set when the parent's saved threads list names this chat.
  thread: { parentId: string; parentTitle: string | null; summary: string | null; outcome: string | null } | null;
  // Threads this chat started, from its own threads list.
  threads: { sessionId: string; summary: string | null; outcome: string | null }[];
  plan: StepFacts[] | null;
  thinking: ThinkingFacts; // over the whole chat
  endedBy: string | null; // saved apart from the run record
  failed: string | null;
  queue: { length: number; paused: boolean };
  run: RunFacts | null; // null: the session has no run record
}

export interface Match {
  id: string;
  title: string;
  updatedAt: number | null;
}

export type FindResult =
  | { kind: "found"; chat: ChatFacts }
  | { kind: "ambiguous"; query: string; matches: Match[] }
  | { kind: "missing"; query: string };

const displayTitle = (s: any): string => str(s?.userName) ?? str(s?.modelName) ?? str(s?.title) ?? "(untitled)";

async function readJson(file: string): Promise<any | null> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null; // missing or not valid: counts as not found
  }
}

const sessionPath = (root: string, id: string) => path.join(root, "sessions", id, "session.json");

// Folder names are session ids; only plain ones are looked at.
async function sessionIds(root: string): Promise<string[]> {
  try {
    const entries = await readdir(path.join(root, "sessions"), { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && /^[a-z0-9-]{1,64}$/.test(e.name)).map((e) => e.name);
  } catch {
    return [];
  }
}

function runFacts(run: any, now: number): RunFacts | null {
  if (!run || typeof run !== "object") return null;
  const o = run.owner && typeof run.owner === "object" ? run.owner : null;
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const checkedAt = num(o?.checkedAt);
  return {
    status: str(run.status),
    kind: run.kind === "turn" ? "turn" : "plan",
    startedAt: num(run.startedAt),
    endedBy: str(run.endedBy),
    owner: o ? { port: num(o.port), pid: num(o.pid), serverId: str(o.serverId), checkedAt } : null,
    checkInAgeSeconds: checkedAt === null ? null : Math.max(0, Math.round((now - checkedAt) / 1000)),
  };
}

const outcomeOf = (t: any): string | null => str(t?.status); // "done" | "failed" | "unfinished"

const EFFORT_MAX = 40;
const hasReasoning = (m: any): boolean =>
  (typeof m.reasoning === "string" && m.reasoning.trim() !== "") ||
  (Array.isArray(m.blocks) && m.blocks.some((b: any) => b?.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim() !== ""));

// Counts what the given messages' requests carried about thinking. Only
// assistant messages count; nothing of their text is returned.
export function thinkingFacts(messages: any[]): ThinkingFacts {
  const t: ThinkingFacts = {
    requests: 0,
    asked: { count: 0, recorded: 0 },
    withReasoning: 0,
    efforts: { values: {}, recorded: 0 },
    sentBack: { count: 0, recorded: 0 },
    readBacks: { count: 0, recorded: 0 },
  };
  for (const m of messages) {
    if (m?.role !== "assistant") continue;
    t.requests++;
    if (hasReasoning(m)) t.withReasoning++;
    const log = m.replyLog && typeof m.replyLog === "object" ? m.replyLog : null;
    if (typeof log?.thinking === "boolean") {
      t.asked.recorded++;
      if (log.thinking) t.asked.count++;
    }
    if (typeof log?.thinkingBack === "number") {
      t.sentBack.recorded++;
      if (log.thinkingBack > 0) t.sentBack.count++;
      // effort is left out when none was sent, so it is known only next to thinkingBack.
      t.efforts.recorded++;
      const e = typeof log.effort === "string" && log.effort ? log.effort.slice(0, EFFORT_MAX) : "none";
      t.efforts.values[e] = (t.efforts.values[e] ?? 0) + 1;
    }
    if (typeof log?.thinkingReads === "number") {
      t.readBacks.recorded++;
      t.readBacks.count += log.thinkingReads;
    }
  }
  return t;
}

async function factsOf(root: string, s: any, now: number): Promise<ChatFacts> {
  const id = String(s.id);
  const messages: any[] = Array.isArray(s.messages) ? s.messages : [];
  let thread: ChatFacts["thread"] = null;
  const parentId = str(s.parentId);
  if (parentId && /^[a-z0-9-]{1,64}$/.test(parentId)) {
    const parent = await readJson(sessionPath(root, parentId));
    const link = Array.isArray(parent?.threads) ? parent.threads.find((t: any) => t?.sessionId === id) : null;
    if (link) thread = { parentId, parentTitle: parent ? displayTitle(parent) : null, summary: clip(link.summary), outcome: outcomeOf(link) };
  }
  return {
    id,
    title: displayTitle(s),
    updatedAt: typeof s.updatedAt === "number" ? s.updatedAt : null,
    parentId,
    thread,
    threads: (Array.isArray(s.threads) ? s.threads : [])
      .filter((t: any) => typeof t?.sessionId === "string")
      .map((t: any) => ({ sessionId: t.sessionId, summary: clip(t.summary), outcome: outcomeOf(t) })),
    plan: Array.isArray(s.plan)
      ? s.plan.map((p: any, i: number) => {
          const own = typeof p?.id === "string" ? messages.filter((m) => m?.planStep === p.id) : [];
          return {
            n: i + 1,
            status: str(p?.status) ?? "unknown",
            summary: clip(p?.summary),
            note: clip(p?.note),
            thinking: thinkingFacts(own),
            compaction: stepCompactionFacts(own),
          };
        })
      : null,
    thinking: thinkingFacts(messages),
    endedBy: str(s.endedBy),
    failed: clip(s.failed),
    queue: { length: Array.isArray(s.queue) ? s.queue.length : 0, paused: s.queuePaused === true },
    run: runFacts(s.run, now),
  };
}

// Finds one chat by its id (whole, or the start of it, six characters or more)
// or by title words: every word must appear in the title, the user's name or
// the model's name for it, in any case. Several chats match: they are listed,
// newest first, and nothing is chosen. `now` is passed in for tests.
export async function findChat(query: string, root: string = defaultRoot(), now: number = Date.now()): Promise<FindResult> {
  const q = query.trim();
  if (!q) return { kind: "missing", query };

  const exact = /^[a-z0-9-]{1,64}$/.test(q) ? await readJson(sessionPath(root, q)) : null;
  if (exact && String(exact.id) === q) return { kind: "found", chat: await factsOf(root, exact, now) };

  const words = q.toLowerCase().split(/\s+/);
  const prefix = /^[a-z0-9-]{6,}$/.test(q) ? q : null;
  const hits: any[] = [];
  for (const id of await sessionIds(root)) {
    const s = await readJson(sessionPath(root, id));
    if (!s || typeof s !== "object") continue;
    const sid = String(s.id ?? id);
    if (prefix && sid.startsWith(prefix)) {
      hits.push(s);
      continue;
    }
    const names = [s.title, s.userName, s.modelName].filter((x) => typeof x === "string").join(" ").toLowerCase();
    if (words.every((w) => names.includes(w))) hits.push(s);
  }
  if (!hits.length) return { kind: "missing", query };
  if (hits.length === 1) return { kind: "found", chat: await factsOf(root, hits[0], now) };
  hits.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  return {
    kind: "ambiguous",
    query,
    matches: hits.map((s) => ({ id: String(s.id), title: displayTitle(s), updatedAt: typeof s.updatedAt === "number" ? s.updatedAt : null })),
  };
}
