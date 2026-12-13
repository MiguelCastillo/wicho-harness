// What a page may say about its live-updates connections in a connection report
// (POST /api/page-connection, backend/api/pageConnection.ts), shared so the page
// that sends it and the server that cleans it agree. Numbers and these labels
// only: anything else becomes `other` or is dropped on the server.

// What happened: the stream opened, the browser reported an error (a drop),
// the stream was closed, the tab became visible or hidden, the network came
// back or went away.
export const PAGE_CONNECTION_KINDS = ["open", "error", "closed", "visible", "hidden", "online", "offline", "other"] as const;
export type PageConnectionKind = (typeof PAGE_CONNECTION_KINDS)[number];

// Which stream: the app-wide one (GET /api/events) or a chat's (GET /api/sessions/<id>/events).
export const PAGE_CONNECTION_STREAMS = ["app", "session"] as const;
export type PageConnectionStream = (typeof PAGE_CONNECTION_STREAMS)[number];

// Most entries one report carries; the server keeps the first this many.
export const PAGE_CONNECTION_MAX_ENTRIES = 100;

// One moment: `t` the page's clock (epoch ms), `readyState` the EventSource's
// (0 connecting, 1 open, 2 closed), `msSinceDrop` ms since the last `error`.
export type PageConnectionEntry = {
  t: number;
  kind: PageConnectionKind;
  stream?: PageConnectionStream;
  readyState?: number;
  msSinceDrop?: number;
};
