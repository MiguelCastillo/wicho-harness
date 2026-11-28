// POST /api/page-watch: one recording from the page watch (shared/state/pageWatch.ts),
// written to the server log as one `page.watch` line. Only numbers and short
// labels are kept; anything else is dropped, so no page text can get in.

import { HttpError, type Route, readBody, sendJson } from "./http.ts";
import { log } from "../platform/log.ts";
import { PAGE_WATCH_KINDS, PAGE_WATCH_MAX_ENTRIES } from "../../shared/state/pageWatch.ts";
import { LABEL_SHAPE } from "../../shared/scroll/scrollTrace.ts";

export const PAGE_WATCH_MAX_BYTES = 64 * 1024;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const lbl = (v: unknown): string => (typeof v === "string" && LABEL_SHAPE.test(v) ? v : "other");
const kind = (v: unknown): string => (typeof v === "string" && (PAGE_WATCH_KINDS as readonly string[]).includes(v) ? v : "other");
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** The recording as it may go into the log, or an error message. */
export function cleanWatch(body: unknown): { ok: true; line: Record<string, unknown> } | { ok: false; error: string } {
  const b = obj(body);
  if (!b) return { ok: false, error: "Expected an object" };
  const entries = (Array.isArray(b.entries) ? b.entries.slice(0, PAGE_WATCH_MAX_ENTRIES) : []).flatMap((x) => {
    const e = obj(x);
    return e ? [{ t: num(e.t), kind: kind(e.kind), what: lbl(e.what), a: num(e.a), b: num(e.b) }] : [];
  });
  const s = obj(b.summary) ?? {};
  const bf = obj(s.before);
  const summary = {
    entries: num(s.entries),
    scrollBefore: num(s.scrollBefore),
    scrollLowest: num(s.scrollLowest),
    wentToZero: s.wentToZero === true ? 1 : 0,
    zeroAt: num(s.zeroAt),
    before: bf ? { t: num(bf.t), kind: kind(bf.kind), what: lbl(bf.what), a: num(bf.a), b: num(bf.b) } : null,
  };
  return { ok: true, line: { summary, entries } };
}

export async function pageWatchRoutes({ req, res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "page-watch" || parts.length !== 1 || method !== "POST") return false;
  const buf = await readBody(req);
  if (buf.length > PAGE_WATCH_MAX_BYTES) throw new HttpError(413, "Page watch too large");
  let body: unknown;
  try {
    body = JSON.parse(buf.toString("utf8"));
  } catch {
    throw new HttpError(400, "Request body is not JSON");
  }
  const clean = cleanWatch(body);
  if (!clean.ok) throw new HttpError(400, clean.error);
  log("page.watch", clean.line);
  sendJson(res, 200, { ok: true });
  return true;
}
