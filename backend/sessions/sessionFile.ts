// Reading and writing one session's session.json, shared by the sessions routes
// and the run hub. Nothing here knows about runs: it is files and the shape of
// the sessions list row.

import { readFile } from "node:fs/promises";
import { remove, removeEmptyDir, writeAtomicBatched } from "../io/fs.ts";
import path from "node:path";
import { sessionsDir } from "../tools/disk.ts";
import { withFileLock } from "../platform/fileLock.ts";
import { HttpError } from "../api/http.ts";
import type { QueuedMessage } from "../../shared/types/index.ts";
import { readQueue } from "../../shared/state/queue.ts";

// Ids come from the browser and become folder names, so only plain ones pass.
const SESSION_ID_SHAPE = /^[a-z0-9-]{1,64}$/;

// Whether a string is a session id's shape: an id shaped like a path, or
// holding anything else, is not (the trajectory routes refuse one with this
// before it gets near the disk).
export const isSessionId = (id: string) => SESSION_ID_SHAPE.test(id);

export function sessionFolder(id: string): string {
  if (!isSessionId(id)) throw new HttpError(400, "Bad session id");
  return path.join(sessionsDir, id);
}

const sessionFolderName = (id: string) => path.basename(sessionFolder(id));

export function sessionFile(id: string): string {
  return path.join(sessionFolder(id), "session.json");
}

// A session saved before chats had an explicit working directory (no
// `workingDir` key) used the first folder attachment as one. This is the one
// place that rule lives: that folder becomes workingDir and leaves the
// attachments (none: null). A session that has the key, even null, is
// returned as it is. The next save writes the result. Pure, so it is tested
// without files.
export function convertWorkingDir(session: any): any {
  if (!session || typeof session !== "object" || "workingDir" in session) return session;
  const attachments: any[] = Array.isArray(session.attachments) ? session.attachments : [];
  const i = attachments.findIndex((a) => a?.kind === "folder" && typeof a.path === "string");
  if (i < 0) return { ...session, workingDir: null };
  return { ...session, workingDir: attachments[i].path, attachments: attachments.filter((_, j) => j !== i) };
}

// The queue fields a session file holds, read as a valid queue (see readQueue):
// a list of at most MAX_QUEUE messages with an id, text and options, and a
// pause that is true or false. A file that has neither field gets neither, so
// a session that never queued anything is saved as before. Pure.
export function queueFieldsOf(session: any): { queue?: QueuedMessage[]; queuePaused?: boolean } {
  if (!session || typeof session !== "object") return {};
  const out: { queue?: QueuedMessage[]; queuePaused?: boolean } = {};
  if ("queue" in session) out.queue = readQueue(session.queue);
  if ("queuePaused" in session) out.queuePaused = session.queuePaused === true;
  return out;
}

// The session with its queue fields cleaned up, so a hand-edited or shared
// file can't hand the server a bad queue to send. Anything else is untouched.
export function convertQueue(session: any): any {
  const fields = queueFieldsOf(session);
  return Object.keys(fields).length ? { ...session, ...fields } : session;
}

export async function readSession(id: string): Promise<any | null> {
  try {
    return convertQueue(convertWorkingDir(JSON.parse(await readFile(sessionFile(id), "utf8"))));
  } catch (e: any) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

// Write-then-rename so a crash mid-write can't leave a truncated file.
// `sync`: not resolved until the disk has it (see BatchedOptions).
function writeText(file: string, text: string, sync = false) {
  return writeAtomicBatched(file, text, { mode: 0o600, dirMode: 0o700, ...(sync ? { sync } : {}) }, { why: "session.save" });
}

// Holds the lock on one session's file while `fn` reads and writes it, so
// another wicho process on this folder can't write in between (fileLock.ts).
export const lockSession = <T>(id: string, fn: () => Promise<T>): Promise<T> => withFileLock(`session-${sessionFolderName(id)}`, fn);

export const writeSession = (id: string, session: unknown, opts: { sync?: boolean } = {}) =>
  writeText(sessionFile(id), JSON.stringify(session), opts.sync);

// Deletes a session's session.json. A worktree in its folder is the user's
// work, so the folder only goes if it is empty. Callers go through the hub
// (remove), which refuses while a run is live.
export async function deleteSession(id: string): Promise<void> {
  const file = sessionFile(id);
  await remove(file, { force: true }, { why: "session.delete" });
  // Remove the images folder if it exists.
  const imagesDir = path.join(path.dirname(file), "images");
  await remove(imagesDir, { recursive: true, force: true }, { why: "session.delete" }).catch(() => {});
  await removeEmptyDir(path.dirname(file), { why: "session.delete" }).catch(() => {});
}

// The number of times the server has written this session. A session saved
// before revisions existed has none, which counts as 0.
export function revisionOf(session: any): number {
  const r = session?.revision;
  return Number.isInteger(r) && r >= 0 ? r : 0;
}

// A session's open todos as the list carries them: id and summary, no
// description, to keep the list light. Sessions saved before todos have none.
export function openTodoList(todos: unknown): { id: string; summary: string }[] {
  if (!Array.isArray(todos)) return [];
  return todos
    .filter((t) => t?.status === "open" && typeof t.id === "string" && typeof t.summary === "string")
    .map((t) => ({ id: t.id, summary: t.summary }));
}

// The unsent text a session holds as its draft. Missing, not text, or blank
// (from an older chat or a bad save) is "".
export const draftOf = (draft: unknown): string => (typeof draft === "string" && draft.trim() ? draft : "");

// The row the sessions list shows for a saved session. The list, a save and a
// rename all answer with it, so the client can swap a row for the answer
// without losing a field (a nested session would jump to the top level
// without its parentId).
export function summaryOf(s: any) {
  const draft = draftOf(s.draft);
  const hasMessages = Array.isArray(s.messages) && s.messages.length > 0;
  return {
    // The start of the unsent text, only while the session has no message yet:
    // that is what makes the list show it as a draft. Null otherwise.
    draft: draft && !hasMessages ? draft.slice(0, 200) : null,
    id: String(s.id),
    title: String(s.title),
    updatedAt: Number(s.updatedAt),
    modelName: s.modelName ?? null,
    userName: s.userName ?? null,
    group: typeof s.group === "string" && s.group ? s.group : null,
    todos: openTodoList(s.todos),
    parentId: typeof s.parentId === "string" ? s.parentId : null,
  };
}
