// POST /api/page-connection: what a page saw of its live-updates connections
// (shared/state/pageConnection.ts), written to the server log as one
// `page.connection` line. Only numbers and fixed labels are kept; anything else
// is dropped, so no page text can get in. The line carries `receivedAt` (this
// server's clock, epoch ms) and the device (as api.request's `who`), so the
// page's `t` can be set against the server's `events.open` / `events.close`.

import { HttpError, type Route, readBody, sendJson } from "./http.ts";
import { log } from "../platform/log.ts";
import { whoOf } from "../platform/audit.ts";
import { PAGE_CONNECTION_KINDS, PAGE_CONNECTION_MAX_ENTRIES, PAGE_CONNECTION_STREAMS } from "../../shared/state/pageConnection.ts";

export const PAGE_CONNECTION_MAX_BYTES = 16 * 1024;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
const oneOf = (list: readonly string[], v: unknown): string | null => (typeof v === "string" && list.includes(v) ? v : null);
const ready = (v: unknown): number | null => (v === 0 || v === 1 || v === 2 ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** The report as it may go into the log, or an error message. */
export function cleanConnectionReport(body: unknown): { ok: true; line: Record<string, unknown> } | { ok: false; error: string } {
  const b = obj(body);
  if (!b) return { ok: false, error: "Expected an object" };
  if (!Array.isArray(b.entries)) return { ok: false, error: "Expected a list of entries" };
  const entries = b.entries.slice(0, PAGE_CONNECTION_MAX_ENTRIES).flatMap((x) => {
    const e = obj(x);
    return e
      ? [{
        t: num(e.t),
        kind: oneOf(PAGE_CONNECTION_KINDS, e.kind) ?? "other",
        stream: oneOf(PAGE_CONNECTION_STREAMS, e.stream),
        readyState: ready(e.readyState),
        msSinceDrop: num(e.msSinceDrop),
      }]
      : [];
  });
  return { ok: true, line: { entries, ...(b.entries.length > entries.length ? { dropped: b.entries.length - entries.length } : {}) } };
}

export async function pageConnectionRoutes({ req, res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "page-connection" || parts.length !== 1 || method !== "POST") return false;
  const receivedAt = Date.now();
  const buf = await readBody(req);
  if (buf.length > PAGE_CONNECTION_MAX_BYTES) throw new HttpError(413, "Connection report too large");
  let body: unknown;
  try {
    body = JSON.parse(buf.toString("utf8"));
  } catch {
    throw new HttpError(400, "Request body is not JSON");
  }
  const clean = cleanConnectionReport(body);
  if (!clean.ok) throw new HttpError(400, clean.error);
  log("page.connection", { receivedAt, device: whoOf(req), ...clean.line });
  sendJson(res, 200, { ok: true });
  return true;
}
