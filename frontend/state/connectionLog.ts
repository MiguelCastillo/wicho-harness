// The page's record of its live-updates connections, for the server log's
// `page.connection` line (POST /api/page-connection, backend/api/pageConnection.ts).
// It notes, with the page's clock, each stream opening and each `error` the
// browser fires on it (with the EventSource's readyState then: 0 means the
// browser is retrying, 2 that it gave up), each stream the page closes, and the
// tab turning visible or hidden and the network going or coming back. Built to
// see what a phone's page does between a restart dropping its streams and its
// next connection, which the server can't see.
//
// It only listens: it never opens, closes or reopens a stream itself (closing
// goes through closeConnection, which closes exactly as before and notes it).
// The entries wait in a bounded buffer (oldest dropped first) and are sent
// after each open and every CONNECTION_LOG_SEND_MS while a stream is open;
// after CONNECTION_LOG_MAX_FAILS failed sends in a row the buffer is dropped.
// Numbers and fixed labels only (shared/state/pageConnection.ts), never page text.

import { sendPageConnection } from "../../shared/api";
import {
  PAGE_CONNECTION_MAX_ENTRIES,
  type PageConnectionEntry,
  type PageConnectionKind,
  type PageConnectionStream,
} from "../../shared/state/pageConnection";

/** How often the buffer is sent while a stream is open, in ms. */
export const CONNECTION_LOG_SEND_MS = 10_000;
/** Failed sends in a row after which the buffer is dropped. */
export const CONNECTION_LOG_MAX_FAILS = 3;

type Send = (body: { entries: PageConnectionEntry[] }) => Promise<void>;
// One watched stream: which it is, when it last dropped, and what removes its listeners.
type Watched = { stream: PageConnectionStream; drop: number | null; off: () => void };

let send: Send = sendPageConnection;
let buffer: PageConnectionEntry[] = [];
const watched = new Map<EventSource, Watched>();
// The last drop on any stream, for the page's own moments (visible, online...).
let lastDrop: number | null = null;
let fails = 0;
let sending = false;
let timer: ReturnType<typeof setInterval> | null = null;
let pageOff: (() => void) | null = null;

function record(kind: PageConnectionKind, w?: Watched, source?: EventSource) {
  const t = Date.now();
  const drop = w ? w.drop : lastDrop;
  const readyState = source?.readyState;
  buffer.push({
    t,
    kind,
    ...(w ? { stream: w.stream } : {}),
    ...(typeof readyState === "number" ? { readyState } : {}),
    ...(drop !== null ? { msSinceDrop: t - drop } : {}),
  });
  if (buffer.length > PAGE_CONNECTION_MAX_ENTRIES) buffer.splice(0, buffer.length - PAGE_CONNECTION_MAX_ENTRIES);
}

async function flush() {
  if (sending || !buffer.length) return;
  sending = true;
  const batch = buffer.slice();
  try {
    await send({ entries: batch });
    const sent = new Set(batch);
    buffer = buffer.filter((e) => !sent.has(e));
    fails = 0;
  } catch {
    if (++fails >= CONNECTION_LOG_MAX_FAILS) {
      buffer = [];
      fails = 0;
    }
  } finally {
    sending = false;
  }
}

function stopTimer() {
  if (timer) clearInterval(timer);
  timer = null;
}

// Sends while some stream is open; stops by itself once none is.
function startTimer() {
  timer ??= setInterval(() => {
    if (![...watched.keys()].some((s) => s.readyState === 1)) return stopTimer();
    void flush();
  }, CONNECTION_LOG_SEND_MS);
}

// The tab's visibility and the network, noted while any stream is watched.
function watchPage() {
  if (pageOff || typeof window === "undefined" || typeof document === "undefined") return;
  const onVisibility = () => record(document.visibilityState === "hidden" ? "hidden" : "visible");
  const onOnline = () => record("online");
  const onOffline = () => record("offline");
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  pageOff = () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
    pageOff = null;
  };
}

/** Note this stream's opens and drops. A source that can't be listened to (a test's stand-in) is left alone. */
export function watchConnection(source: EventSource, stream: PageConnectionStream): void {
  if (typeof source.addEventListener !== "function" || watched.has(source)) return;
  const w: Watched = { stream, drop: null, off: () => {} };
  const onOpen = () => {
    record("open", w, source);
    startTimer();
    void flush();
  };
  // msSinceDrop on an error is the time since the previous one: the browser's retry gap.
  const onError = () => {
    record("error", w, source);
    w.drop = lastDrop = Date.now();
  };
  source.addEventListener("open", onOpen);
  source.addEventListener("error", onError);
  w.off = () => {
    source.removeEventListener?.("open", onOpen);
    source.removeEventListener?.("error", onError);
  };
  watched.set(source, w);
  watchPage();
}

/** Close a stream, as source.close() does, and note it if it was watched. */
export function closeConnection(source: EventSource | null | undefined): void {
  if (!source) return;
  source.close();
  const w = watched.get(source);
  if (!w) return;
  watched.delete(source);
  w.off();
  record("closed", w, source);
  if (!watched.size) {
    stopTimer();
    pageOff?.();
  }
}

// For tests: forgets every stream and entry, and sends with `fn` from now on.
export function resetConnectionLog(fn: Send = sendPageConnection) {
  for (const w of watched.values()) w.off();
  watched.clear();
  stopTimer();
  pageOff?.();
  send = fn;
  buffer = [];
  lastDrop = null;
  fails = 0;
  sending = false;
}
