// Wire relay: a pass-through between wicho and a model server that records what
// really went over the wire. It forwards every request and response untouched
// and streaming (no parsing, no re-encoding) and saves a copy of each exchange.
//
//   npm run wire:relay -- --target <url> [--port 9940] [--label relay] [--out tmp/wire/<label>-<date>]
//
// Point a connection's URL at http://127.0.0.1:<port> instead of the model
// server. Per exchange N (001, 002, …) the out folder gets:
//   N.req.json          time, method, path, headers, body exactly as sent
//   N.req.body          the request body bytes, untouched
//   N.res.meta.json     status, headers, end time, total bytes, any error
//   N.res.raw           the response bytes as received (still compressed if the server compressed them)
//   N.res.chunks.jsonl  one line per chunk: ms since the request arrived, bytes
// Keys are never saved: authorization, cookies and any header whose name holds
// "key", "token" or "secret" are written as "[masked]".
// Other scripts can run it in-process with startRelay().
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { request as httpRequest, createServer } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const CHECKOUT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface RelayOptions {
  target: string;
  port?: number;
  out?: string;
  label?: string;
}

export interface Relay {
  port: number;
  out: string;
  exchanges: () => number;
  close: () => Promise<void>;
}

// Header names whose values must never reach a saved file.
export function isSecretHeader(name: string) {
  const n = name.toLowerCase();
  return n === "authorization" || n === "proxy-authorization" || n === "cookie" || n === "set-cookie" || /key|token|secret/.test(n);
}

export function maskHeaders(headers: IncomingHttpHeaders) {
  const out: Record<string, string | string[] | undefined> = {};
  for (const [name, value] of Object.entries(headers)) out[name] = isSecretHeader(name) ? "[masked]" : value;
  return out;
}

function defaultOut(label: string) {
  const date = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return resolve(CHECKOUT, "tmp/wire", `${label.replace(/[^\w.-]+/g, "_")}-${date}`);
}

// The body as text when it is valid UTF-8 (it is for JSON), otherwise base64.
function bodyField(bytes: Buffer) {
  const text = bytes.toString("utf8");
  return Buffer.from(text, "utf8").equals(bytes) ? { body: text, bodyEncoding: "utf8" } : { body: bytes.toString("base64"), bodyEncoding: "base64" };
}

export function startRelay(options: RelayOptions): Promise<Relay> {
  const target = new URL(options.target);
  if (target.protocol !== "http:" && target.protocol !== "https:") throw new Error(`--target must be http:// or https://, got ${options.target}`);
  const out = options.out ? resolve(options.out) : defaultOut(options.label ?? "relay");
  mkdirSync(out, { recursive: true });
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  // The target's own path prefix, if any, goes in front of each request's path.
  const prefix = target.pathname.replace(/\/$/, "");
  let count = 0;
  const pending = new Set<Promise<void>>();

  const server = createServer((req: IncomingMessage, res) => {
    const n = String(++count).padStart(3, "0");
    const started = performance.now();
    const ms = () => Math.round((performance.now() - started) * 10) / 10;
    const file = (suffix: string) => resolve(out, `${n}.${suffix}`);
    const bodyParts: Buffer[] = [];
    let done!: () => void;
    const saved = new Promise<void>((r) => (done = r));
    pending.add(saved);
    void saved.then(() => pending.delete(saved));

    const headers: OutgoingHttpHeaders = { ...req.headers, host: target.host };
    const upstream = send(
      { protocol: target.protocol, hostname: target.hostname, port: target.port || undefined, method: req.method, path: prefix + (req.url ?? "/"), headers },
      (up) => {
        const meta = { status: up.statusCode, statusMessage: up.statusMessage, headers: maskHeaders(up.headers), firstByteMs: null as number | null, endMs: null as number | null, bytes: 0, error: null as string | null };
        writeFileSync(file("res.meta.json"), JSON.stringify(meta, null, 2));
        const raw = createWriteStream(file("res.raw"));
        const chunks = createWriteStream(file("res.chunks.jsonl"));
        res.writeHead(up.statusCode ?? 502, up.statusMessage, up.rawHeaders);
        up.on("data", (chunk: Buffer) => {
          const at = ms();
          meta.firstByteMs ??= at;
          meta.bytes += chunk.length;
          raw.write(chunk);
          chunks.write(JSON.stringify({ ms: at, bytes: chunk.length }) + "\n");
          res.write(chunk);
        });
        const finish = (error: string | null) => {
          if (meta.endMs !== null) return;
          meta.endMs = ms();
          meta.error = error;
          writeFileSync(file("res.meta.json"), JSON.stringify(meta, null, 2));
          let open = 2;
          const closed = () => --open === 0 && done();
          raw.end(closed);
          chunks.end(closed);
          res.end();
        };
        up.on("end", () => finish(null));
        up.on("error", (e) => finish(e.message));
        up.on("aborted", () => finish("upstream aborted"));
      },
    );
    upstream.on("error", (e) => {
      writeFileSync(file("res.meta.json"), JSON.stringify({ status: null, headers: {}, endMs: ms(), bytes: 0, error: e.message }, null, 2));
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end(`wire relay: could not reach ${target.origin}: ${e.message}\n`);
      done();
    });
    // The client went away mid-reply: stop asking the server too.
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy(new Error("client closed"));
    });

    req.on("data", (chunk: Buffer) => {
      bodyParts.push(chunk);
      upstream.write(chunk);
    });
    req.on("end", () => {
      upstream.end();
      const body = Buffer.concat(bodyParts);
      writeFileSync(file("req.body"), body);
      writeFileSync(
        file("req.json"),
        JSON.stringify({ time: new Date().toISOString(), method: req.method, path: req.url, target: target.origin + prefix, headers: maskHeaders(req.headers), bytes: body.length, ...bodyField(body) }, null, 2),
      );
    });
  });

  return new Promise((resolveStart, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 9940, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : (options.port ?? 9940);
      resolveStart({
        port,
        out,
        exchanges: () => count,
        // Stop taking new requests, let replies in flight finish saving, then drop idle keep-alive sockets.
        close: async () => {
          const closed = new Promise<void>((r) => server.close(() => r()));
          server.closeIdleConnections();
          await Promise.all(pending);
          server.closeAllConnections();
          await closed;
        },
      });
    });
  });
}

function arg(args: string[], name: string) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const target = arg(args, "--target");
  if (!target) {
    console.error("Usage: npm run wire:relay -- --target <url> [--port 9940] [--label relay] [--out tmp/wire/<label>-<date>]");
    process.exit(2);
  }
  const relay = await startRelay({ target, port: Number(arg(args, "--port") ?? 9940), out: arg(args, "--out"), label: arg(args, "--label") });
  console.log(`Relaying http://127.0.0.1:${relay.port} -> ${target}`);
  console.log(`Saving to ${relay.out}`);
  const stop = async () => {
    await relay.close();
    console.log(`Saved ${relay.exchanges()} exchange(s) in ${relay.out}`);
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
