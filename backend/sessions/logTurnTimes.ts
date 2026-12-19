// What wicho's server log (backend/platform/log.ts) kept about a chat's model
// requests, for the trajectory view: turn times for chats saved before each
// assistant message recorded its own (`turnMs`), and every turn's token
// counts, which a saved message doesn't keep (only its output tokens). A
// saved reply's `replyLog.requestId` is the `id` of its request's
// `upstream.end` line, whose `ms` is that one request's time — the same span
// `turnMs` measures (sending the request to its stream ending) — and whose
// `tokens` are its counts (backend/platform/upstreamLog.ts): `input` (sent
// fresh), `cacheRead` (sent, read from the cache) and `output` (written).
//
// Only the server log is read: `server-<day>.log` files in logsDir(). The
// audit log is write-only for the app and is never opened here (guard:
// backend/__tests__/recoveryNeverReadsAudit.test.ts). Nothing is written.
//
// A missing log or a missing line leaves the id out of the answer; a line
// without a usable `ms` or `tokens` leaves that part out, so the turn stays
// untimed or without counts; nothing is guessed. Tool times are not looked
// up: the server log records no tool calls.
//
// To stay cheap, only the days a request could have ended on are read: an id
// starts with the time it was made in base 36 (track() in
// backend/platform/upstreamLog.ts, then a two-character serial), so its line
// is in that day's file or, for a request still running at midnight (UTC, as
// in the file names), the next day's. An id without that shape makes every
// server log be searched.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { logsDir } from "../platform/log.ts";
import type { RequestTokens, ServerLogRequest } from "../../shared/sessions/trajectory.ts";

// How the lookup reaches the log, so tests can hand it a fake.
export interface ServerLogReader {
  // The file names in the server's log folder.
  list(): Promise<string[]>;
  // One file's text, by a name list() gave.
  read(name: string): Promise<string>;
}

export const serverLogReader: ServerLogReader = {
  list: () => readdir(logsDir()).catch(() => [] as string[]),
  read: (name) => readFile(path.join(logsDir(), name), "utf8"),
};

const LOG_NAME = /^server-(\d{4}-\d{2}-\d{2})\.log$/;
const DAY_MS = 86_400_000;
// Ids made between 2001 and 2100: anything else isn't track()'s shape.
const EARLIEST = Date.UTC(2001, 0, 1);
const LATEST = Date.UTC(2100, 0, 1);

// The UTC days whose files may hold this id's upstream.end line, or null when
// the id doesn't say when it was made.
function daysFor(id: string): string[] | null {
  if (!/^[0-9a-z]{3,}$/.test(id)) return null;
  const made = parseInt(id.slice(0, -2), 36);
  if (!Number.isFinite(made) || made < EARLIEST || made > LATEST) return null;
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  return [day(made), day(made + DAY_MS)];
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

// A line's token counts, only when all three are there as counts: a partial
// set would be a guess at the rest.
function tokensOf(t: any): RequestTokens | undefined {
  if (!t || !count(t.input) || !count(t.cacheRead) || !count(t.output)) return undefined;
  return { input: t.input, cacheRead: t.cacheRead, output: t.output };
}

// What the server log still has about each id's request, from its
// `upstream.end` line: its time (`ms`) and token counts (`tokens`), each only
// when the line has it. An id the log doesn't have, or whose line has
// neither, is left out.
export async function upstreamRequests(ids: Iterable<string>, reader: ServerLogReader = serverLogReader): Promise<Map<string, ServerLogRequest>> {
  const wanted = new Set([...ids].filter((id) => typeof id === "string" && id !== ""));
  const found = new Map<string, ServerLogRequest>();
  if (wanted.size === 0) return found;

  let names: string[];
  try {
    names = (await reader.list()).filter((n) => LOG_NAME.test(n));
  } catch {
    return found;
  }
  let days: Set<string> | null = new Set();
  for (const id of wanted) {
    const d = daysFor(id);
    if (!d) {
      days = null;
      break;
    }
    d.forEach((x) => days!.add(x));
  }
  const toRead = days ? names.filter((n) => days!.has(LOG_NAME.exec(n)![1])) : names;

  for (const name of toRead.sort()) {
    let text: string;
    try {
      text = await reader.read(name);
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      // A cheap test first: most lines aren't upstream.end lines.
      if (!line.includes('"upstream.end"')) continue;
      let entry: any;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry?.event !== "upstream.end" || !wanted.has(entry.id) || found.has(entry.id)) continue;
      const request: ServerLogRequest = {};
      if (count(entry.ms)) request.ms = entry.ms;
      const tokens = tokensOf(entry.tokens);
      if (tokens) request.tokens = tokens;
      if (request.ms !== undefined || request.tokens) found.set(entry.id, request);
    }
    if (found.size === wanted.size) break;
  }
  return found;
}

// The request ids of a saved chat's assistant messages: the ones worth looking
// up, since every turn's token counts are only in the log.
export function requestIds(session: any): string[] {
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  const ids: string[] = [];
  for (const m of messages) {
    if (m?.role !== "assistant") continue;
    const id = m.replyLog?.requestId;
    if (typeof id === "string" && id !== "") ids.push(id);
  }
  return ids;
}
