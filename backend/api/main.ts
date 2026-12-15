// The production server: serves the built client from genfiles/dist/ and the same /api as
// the Vite plugin (backend/api/plugin.ts), in a plain Node process. Unlike `vite`, it
// isn't restarted when a source file changes, so replies streaming from a llama
// server (and runs) survive edits to wicho's own files. Run it with
// `npm run prod`; HTTPS_PORT and HTTP_PORT come from the environment. It
// listens twice: https on every interface, port HTTPS_PORT (default 5173; other
// devices are let in only when Settings → Phone allows it, see lan.ts;
// the certificate is generated at startup with selfsigned so no static cert
// files are needed; the microphone and phones need this one), and plain http
// on 127.0.0.1:HTTP_PORT (default 5172, this computer only), which
// inspect_page can open without a certificate warning.

// First import on purpose: it moves an old data folder to its new name before any other module reads it.
import "../platform/dataDir.ts";
import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from "node:http";
import { createSecureServer, type Http2SecureServer, type Http2Session } from "node:http2";
import type { Duplex } from "node:stream";
import { selfSignedCert } from "../platform/cert.ts";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadOtherDevices } from "../platform/lan.ts";
import { logServing } from "../platform/lifecycle.ts";
import { log } from "../platform/log.ts";
import { handler, whenServing } from "./plugin.ts";
import { liveRunIds, runOptionsOf, stopAllRuns } from "../sessions/runners.ts";
import { cutAllRuns, drainUntilQuiet } from "../sessions/runHub.ts";
import * as restartState from "../sessions/restartState.ts";
import { takeRestartSecret } from "../platform/restartSecret.ts";
import { setServesBuiltPage, startUpdateWatch } from "../sessions/buildFreshness.ts";
import { prepareLoginEnv } from "../tools/terminal.ts";
import { loadExtraTools } from "../tools/tools.ts";
import { openRequests } from "../platform/upstreamLog.ts";
import { noteShutdown } from "./events.ts";
import { handOverJobs } from "../work/jobs.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".webmanifest": "application/manifest+json",
};

const defaultDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "genfiles", "dist");

// When this process started. The app-wide stream (api/events.ts) reads it to
// work out the restart event's `kind`: an ask older than this process's start
// can only be the server that went down (see restartKind there).
export const startedAt = Date.now();

// The restart manager tells the app that comes back when the restart began
// (WICHO_RESTART_ASKED_AT, see manager/supervisor.ts): the time of the ask
// that began the restart, from the manager's own clock, which outlives both
// app processes. The app names it as its restart state's ask time, so its
// first `restart` event can say the restart is done (the event's `kind`, see
// api/events.ts): an ask older than this process's start can only be the
// server that went down. A plain start names nothing and begins idle. The
// value is the manager's own number, never a key or a secret.
// The variable is removed from the environment once read: it is a message for
// this process only, and left in place every command the server starts (a
// tool, the git hook's `npm run check`) would inherit it, so a test started
// that way would see a restart that never happened.
const restartAskedAtEnv = Number(process.env.WICHO_RESTART_ASKED_AT);
delete process.env.WICHO_RESTART_ASKED_AT;
if (Number.isFinite(restartAskedAtEnv) && restartAskedAtEnv > 0) {
  restartState.setAskedAt(restartAskedAtEnv);
}

// The manager's restart secret (WICHO_RESTART_SECRET), taken into memory for
// the restart tool and removed from the environment here, before anything is
// started, so no command the server runs inherits it (see restartSecret.ts).
takeRestartSecret();

function plain(res: ServerResponse, status: number, text: string) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.end(text);
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

// The file a request path names inside `dist`, or null if it names none (or
// tries to leave dist). The path is decoded first, so %2e%2e counts as "..".
export function resolveInside(dist: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const full = path.resolve(dist, "." + path.posix.normalize("/" + decoded));
  return full === dist || full.startsWith(dist + path.sep) ? full : null;
}

async function serveStatic(dist: string, req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return plain(res, 405, "Method not allowed");
  }
  const index = path.join(dist, "index.html");
  if (!(await isFile(index))) {
    return plain(res, 503, "wicho hasn't been built yet. Run `npm run build` (or `npx vite build`), then start this server again.");
  }
  const pathname = new URL(req.url ?? "/", "http://x").pathname;
  const target = resolveInside(dist, pathname);
  if (target === null) return plain(res, 400, "Bad request");
  let file = target;
  if (target === dist || !(await isFile(target))) {
    // A missing hashed asset is a 404, not the page: answering with HTML would
    // make a stale tab fail with a confusing script error.
    if (pathname.startsWith("/assets/")) return plain(res, 404, "Not found");
    file = index;
  }
  const isIndex = file === index;
  const body = await readFile(file);
  res.statusCode = 200;
  res.setHeader("Content-Type", TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream");
  res.setHeader("Content-Length", body.length);
  res.setHeader("Cache-Control", isIndex ? "no-cache" : pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
  res.end(req.method === "HEAD" ? undefined : body);
}

// What answers requests: /api, then the built client in `dist`.
function makeApp(dist: string): RequestListener {
  const root = path.resolve(dist);
  return (req, res) => {
    const url = req.url ?? "/";
    // The restart request, loopback only (the restart manager is the only
    // caller, and it never proxies): the server marks itself restart-pending
    // and tells the pages through their event streams, before it goes down.
    if (url === "/api/restart") {
      const peer = req.socket.remoteAddress ?? "";
      const loopback = peer === "127.0.0.1" || peer === "::1" || peer.startsWith("127.") || peer === "::ffff:127.0.0.1";
      const proxied = ["x-forwarded-for", "forwarded", "x-real-ip"].some((h) => req.headers[h] !== undefined);
      if (!loopback || proxied) return plain(res, 403, "The restart route only answers calls made directly from this computer.");
      if (req.method !== "POST") return plain(res, 405, "The restart route is a POST.");
      log("server.restart-requested", { runs: liveRunIds() });
      restartState.begin(); // the pages hear the state go pending right away
      res.statusCode = 202;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ restarting: true }));
      return;
    }
    // The drain, loopback only, and only once a restart was asked for: a
    // WAIT, not a cut. It answers only once every open LLM request of this
    // process has closed on its own — with NO timeout; a wedged request is
    // cleared only by Stop or a take-over, never by a timer. A run parked at
    // a question has no request in flight, so it never keeps the wait going.
    // Nothing is marked or dropped here; the run records keep their last
    // state (a parked question stays parked). The manager asks, waits for
    // this answer, then signals.
    if (url === "/api/restart/drain") {
      const peer = req.socket.remoteAddress ?? "";
      const loopback = peer === "127.0.0.1" || peer === "::1" || peer.startsWith("127.") || peer === "::ffff:127.0.0.1";
      const proxied = ["x-forwarded-for", "forwarded", "x-real-ip"].some((h) => req.headers[h] !== undefined);
      if (!loopback || proxied) return plain(res, 403, "The drain route only answers calls made directly from this computer.");
      if (req.method !== "POST") return plain(res, 405, "The drain route is a POST.");
      if (!restartState.isAsked()) return plain(res, 409, "No restart was asked for, so there is nothing to drain.");
      // The runs the wait is for, taken now: once the wait ends they are gone
      // (the wait ends only when no run is working any more), so the answer
      // names what the server waited on, not what is left.
      const waiting = liveRunIds();
      // Awaited so the route answers once the wait really ended: the manager
      // may signal the server the moment it gets the answer. The runs' own
      // requests close on their own terms; the wait ends right after the last
      // one does, however long that takes.
      void drainUntilQuiet().then(() => {
        restartState.markWaited(); // the clean shutdown may now save and go
        log("server.drained", { runs: waiting });
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ drained: waiting }));
      });
      return;
    }
    if (url === "/api" || url.startsWith("/api/") || url.startsWith("/api?")) {
      // Mounted at /api the way connect does it, so the handler sees the path under it.
      req.url = url.slice("/api".length) || "/";
      if (!req.url.startsWith("/")) req.url = "/" + req.url;
      return void handler(req, res, () => plain(res, 404, "Not found"));
    }
    serveStatic(root, req, res).catch((e) => {
      if (res.headersSent) return void res.end();
      plain(res, 500, `Couldn't serve that: ${e?.message ?? e}`);
    });
  };
}

// HTTP/2 requests and replies are typed apart from IncomingMessage and
// ServerResponse, but have the parts the listener uses (url, method, headers,
// setHeader, end, ...).
type Http2Listener = Parameters<typeof createSecureServer>[1] & {};

// The https server speaks HTTP/2, and HTTP/1.1 to clients that don't.
export type AppServer = Server | Http2SecureServer;

// The timeouts an HTTP/1 connection reads from its server. An HTTP/2 server
// doesn't declare them, but its HTTP/1.1 fallback reads them off it all the same.
type Http1Limits = { requestTimeout: number; headersTimeout: number; keepAliveTimeout: number };

function limits(server: AppServer) {
  // Replies stream for minutes: no cap on a request, and a keep-alive that
  // outlives the gap between a page's requests.
  const s = server as unknown as Http1Limits;
  s.requestTimeout = 0;
  s.headersTimeout = 60_000;
  s.keepAliveTimeout = 65_000;
}

// The server, not yet listening. `dist` is where the built client is.
// `watchUpdate` (default true) starts the update watch (buildFreshness.ts):
// the watch on the build folder and its assets subfolder, the `update`
// announcements when the file-name set moves, and the slow safety-net poll;
// a test passes false so it never watches the user's build folder and the
// update answer stays "no update".
export function createApp(dist: string = defaultDist, options: { https?: boolean; httpPort?: number; watchUpdate?: boolean } = {}): AppServer {
  const app = makeApp(dist);
  const server: AppServer = options.https ? createSecureServer({ ...selfSignedCert(), allowHTTP1: true }, app as unknown as Http2Listener) : createServer(app);
  limits(server);
  if (options.watchUpdate !== false) {
    // This server serves the built page from disk on every request, so the
    // update answer also names the bundle on disk (see buildFreshness.ts).
    setServesBuiltPage(true);
    // Start the watch: the first look records the set silently, a change from
    // here on is announced once on the app-wide stream.
    startUpdateWatch(path.resolve(dist));
  }
  // whenServing and logServing take a plain http Server (Vite's own HTTP/2 server
  // goes through them the same way); they use only what both kinds share.
  whenServing(server as Server, app, options.httpPort);
  return server;
}

// Http2 servers have no closeIdleConnections / closeAllConnections: their
// sessions are tracked here so a shutdown can end them too.
function trackConnections(server: AppServer) {
  const sessions = new Set<Http2Session>();
  const sockets = new Set<Duplex>();
  if (!("closeAllConnections" in server)) {
    server.on("session", (s) => {
      sessions.add(s);
      s.once("close", () => sessions.delete(s));
    });
    server.on("secureConnection", (s) => {
      sockets.add(s);
      s.once("close", () => sockets.delete(s));
    });
  }
  return {
    // Stops taking new requests on each HTTP/2 session; open ones finish.
    closeIdle() {
      if ("closeIdleConnections" in server) server.closeIdleConnections();
      for (const s of sessions) s.close();
    },
    closeAll() {
      if ("closeAllConnections" in server) server.closeAllConnections();
      for (const s of sessions) s.destroy();
      for (const s of sockets) s.destroy();
    },
  };
}

// The grace a NON-restart shutdown gives before it force-closes: a plain stop
// (no restart asked) ends its runs through stopAllRuns, which waits for each
// run to finish what is in flight. A restart never takes this path: its drain
// is waited on with no timeout (see shutdown below), and only a second signal
// — the stop/take-over escape — cuts.
const GRACE_MS = 5_000;

function main() {
  // Read now, so a slow or broken login profile shows up at startup (see terminal.ts).
  prepareLoginEnv();
  void loadExtraTools();
  void loadOtherDevices();
  const host = "0.0.0.0";
  const httpsPort = Number(process.env.HTTPS_PORT ?? 5173);
  const httpPort = Number(process.env.HTTP_PORT ?? 5172);
  const server = createApp(undefined, { https: true, httpPort });
  logServing(server as Server, "prod");
  const connections = trackConnections(server);

  let open = 0;
  server.on("request", (_req, res) => {
    open++;
    res.once("close", () => open--);
  });

  server.on("error", (e: NodeJS.ErrnoException) => {
    log("server.error", { code: e.code, error: e.message, host, port: httpsPort });
    console.error(e.code === "EADDRINUSE" ? `wicho: ${host}:${httpsPort} is already in use. Set HTTPS_PORT to another port.` : `wicho: ${e.message}`);
    process.exit(1);
  });

  server.listen(httpsPort, host, () => {
    const a = server.address();
    const where = a && typeof a === "object" ? `${a.address}:${a.port}` : `${host}:${httpsPort}`;
    console.log(`wicho listening on https://${where} (pid ${process.pid})`);
  });

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) {
      // The second signal is the stop/take-over escape: the process is killed
      // anyway, so the runs are cut by the restart in their records (saved
      // with the sync write) and the process goes. This is the only place the
      // cut happens on a restart; the drain itself never cuts.
      log("server.shutdown", { signal, again: true, upstream: openRequests() });
      console.log(`wicho: ${signal} again, exiting now`);
      void cutAllRuns(runOptionsOf)
        .catch(() => {})
        .then(() => handOverJobs())
        .finally(() => process.exit(1));
    }
    closing = true;
    // Live-update streams that close from here on say `shutdown` in the log.
    noteShutdown();
    // A restart was asked for: the shutdown waits for every open LLM request
    // of the process to close on its own, with NO TIMEOUT — a wedged request
    // is cleared only by a second signal (Stop or a take-over), never by a
    // timer. A run parked at a question has no request in flight, so it never
    // keeps the wait going. Only when the last request closes does the clean
    // shutdown save every run's last state and go.
    const restart = restartState.isAsked();
    log("server.shutdown", { signal, open, upstream: openRequests(), runs: liveRunIds(), reason: "restart" });
    if (restart) {
      console.log(`wicho shutting down (${signal}): waiting for ${openRequests().length} open request(s) to close, no timeout`);
      server.close(() => {});
      connections.closeIdle();
      // The clean drain: the requests are already closed, so nothing is cut
      // and no run is marked — a run that finished fully keeps its last save
      // without the restart marker, and the page shows no restart line on it.
      // Only a run still parked at a question is stopped (it has no request to
      // wait for), and it keeps the marker: it did not finish.
      // Background jobs keep running: each is marked handed over, for the
      // server that comes back to take over (see handOverJobs in jobs.ts).
      void drainUntilQuiet()
        .then(() => stopAllRuns())
        .catch(() => {})
        .then(() => handOverJobs())
        .then(() => {
          // The last word of the restart state: pages hear it go back to idle
          // and then the server go, through their dropped event streams. The
          // state dies with this process; a fresh start begins idle, and the
          // page connecting to the server that comes back is told so.
          restartState.end();
          process.exit(0);
        });
      return;
    }
    // A stop that was not a restart: the runs end through the graceful path
    // below (stopAllRuns ends them with their last save), with a grace for
    // the connections. Forced: the process goes down after the grace, so a
    // run still going is cut, the way it always was.
    console.log(`wicho shutting down (${signal}): ${open} request${open === 1 ? "" : "s"} still open, ${GRACE_MS / 1000}s to finish`);
    // Background jobs keep running here too, handed over to the next server.
    const finish = async () => {
      await stopAllRuns({ force: true }).catch(() => {});
      await handOverJobs();
      process.exit(0);
    };
    server.close(() => void finish());
    connections.closeIdle();
    setTimeout(() => {
      log("server.force-close", { open, upstream: openRequests(), runs: liveRunIds(), reason: "stop" });
      connections.closeAll();
      setTimeout(() => void finish(), 1_000).unref();
    }, GRACE_MS).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

if (import.meta.main) main();
