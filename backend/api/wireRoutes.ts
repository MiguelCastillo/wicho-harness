// Routes for the dev-only wire viewer: list, read, keep and delete the wire
// recordings (backend/platform/wireRecording.ts). Like every route module they
// sit behind plugin.ts's one gate (isAllowed). Nothing here is a model tool,
// and nothing is added to a prompt.
//
//   GET    /api/wire                    { recordings: WireRecordingSummary[] }, newest first
//   GET    /api/wire/<chat>/<id>        WireRecordingDetail: kept headers, dropped
//                                       counts, both bodies (base64) and chunk times
//   PUT    /api/wire/<chat>/<id>/keep   { keep } marks or unmarks one recording
//   PUT    /api/wire/<chat>/keep        { keep } the same for all of a chat's
//   DELETE /api/wire/<chat>/<id>        deletes one recording, kept or not
//   DELETE /api/wire/<chat>             deletes all of a chat's
//
// <chat> is a chat id or "no-chat". A chat or id that isn't the shape a
// recording folder can have (an id shaped like a path included) is a 400
// before it gets near the disk; a well-shaped one with no recording is a 404.
//
// Keys: a recording never holds one (the allow-list drops every header off
// it), and the headers served are filtered by the same list again on the way
// out (servedHeaders), so an edited meta.json can't serve one either.

import { HttpError, type Route, readJson, sendJson } from "./http.ts";
import { readSession } from "../sessions/sessionFile.ts";
import type { WireRecordingDetail, WireRecordingSummary } from "../../shared/api.ts";
import {
  NO_CHAT,
  WIRE_HEADER_ALLOW_LIST,
  type RecordingMeta,
  deleteChatRecordings,
  deleteRecording,
  isChatName,
  isRequestId,
  listRecordings,
  readRecording,
  servedHeaders,
  setChatKeep,
  setKeep,
} from "../platform/wireRecording.ts";

const str = (v: unknown) => (typeof v === "string" ? v : null);
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

function tokensOf(v: unknown): WireRecordingSummary["tokens"] {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  return { input: count(t.input), cacheRead: count(t.cacheRead), cacheWrite: count(t.cacheWrite), output: count(t.output) };
}

// The list row for one recording, from its meta.json read defensively: a field
// of the wrong type becomes null or 0, never a crash or a stray value.
export function summarize(chat: string, meta: RecordingMeta, chatTitle: string | null): WireRecordingSummary {
  const res = meta.response && typeof meta.response === "object" ? meta.response : null;
  return {
    chat,
    chatTitle,
    id: String(meta.id),
    startedAt: String(meta.startedAt),
    endedAt: str(meta.endedAt),
    connector: String(meta.connector ?? ""),
    method: String(meta.method ?? ""),
    path: String(meta.path ?? ""),
    model: str(meta.model),
    keep: meta.keep === true,
    status: res && typeof res.status === "number" ? res.status : null,
    outcome: str(meta.outcome),
    requestBytes: count(meta.request?.bytes),
    responseBytes: count(res?.bytes),
    chunks: count(res?.chunks),
    droppedHeaders: {
      request: servedHeaders(meta.request, WIRE_HEADER_ALLOW_LIST.request).droppedHeaders,
      response: res ? servedHeaders(res, WIRE_HEADER_ALLOW_LIST.response).droppedHeaders : 0,
    },
    tokens: tokensOf(meta.tokens),
    stopReason: str(meta.stopReason),
  };
}

// Chat titles, read once per chat for one answer. no-chat, a chat that is
// gone and a file that can't be read all have none.
function titles() {
  const known = new Map<string, Promise<string | null>>();
  return (chat: string): Promise<string | null> => {
    if (chat === NO_CHAT) return Promise.resolve(null);
    let t = known.get(chat);
    if (!t) {
      t = readSession(chat).then(
        (s) => (s && typeof s.title === "string" ? s.title : null),
        () => null,
      );
      known.set(chat, t);
    }
    return t;
  };
}

// A path part as the route names it, decoded; a chat or id that isn't a
// recording folder's shape is refused here.
function decodePart(raw: string, what: "chat" | "id"): string {
  let v: string;
  try {
    v = decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, `Not a recording ${what}`);
  }
  if (what === "chat" ? !isChatName(v) : !isRequestId(v)) throw new HttpError(400, `Not a recording ${what}: ${JSON.stringify(v.slice(0, 100))}`);
  return v;
}

async function keepFrom(req: Route["req"]): Promise<boolean> {
  const body = await readJson(req);
  if (typeof body?.keep !== "boolean") throw new HttpError(400, "keep must be true or false");
  return body.keep;
}

// Handles /api/wire/*; returns false for anything else.
export async function wireRoutes({ req, res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "wire") return false;

  if (parts.length === 1 && method === "GET") {
    const title = titles();
    const recordings = await Promise.all((await listRecordings()).map(async ({ chat, meta }) => summarize(chat, meta, await title(chat))));
    sendJson(res, 200, { recordings });
    return true;
  }

  if (parts.length < 2 || parts.length > 4) return false;
  const chat = decodePart(parts[1], "chat");

  // Chat-wide: keep or delete all of a chat's recordings.
  if (parts.length === 3 && parts[2] === "keep" && method === "PUT") {
    const keep = await keepFrom(req);
    sendJson(res, 200, { keep, marked: await setChatKeep(chat, keep) });
    return true;
  }
  if (parts.length === 2 && method === "DELETE") {
    sendJson(res, 200, { deleted: await deleteChatRecordings(chat) });
    return true;
  }

  if (parts.length === 2) return false;
  const id = decodePart(parts[2], "id");

  if (parts.length === 3 && method === "GET") {
    const rec = await readRecording(chat, id);
    if (!rec) throw new HttpError(404, "No such recording");
    const summary = summarize(chat, rec.meta, await titles()(chat));
    const sent = servedHeaders(rec.meta.request, WIRE_HEADER_ALLOW_LIST.request);
    const r = rec.meta.response && typeof rec.meta.response === "object" ? rec.meta.response : null;
    const detail: WireRecordingDetail = {
      ...summary,
      request: { ...sent, bytes: rec.request.byteLength, base64: rec.request.toString("base64") },
      response:
        r && rec.response
          ? {
              status: typeof r.status === "number" ? r.status : 0,
              ...servedHeaders(r, WIRE_HEADER_ALLOW_LIST.response),
              bytes: rec.response.byteLength,
              base64: rec.response.toString("base64"),
            }
          : null,
      chunkTimes: rec.chunks,
    };
    sendJson(res, 200, detail);
    return true;
  }
  if (parts.length === 4 && parts[3] === "keep" && method === "PUT") {
    const keep = await keepFrom(req);
    if (!(await setKeep(chat, id, keep))) throw new HttpError(404, "No such recording");
    sendJson(res, 200, { keep });
    return true;
  }
  if (parts.length === 3 && method === "DELETE") {
    if (!(await deleteRecording(chat, id))) throw new HttpError(404, "No such recording");
    sendJson(res, 200, { deleted: 1 });
    return true;
  }

  return false;
}
