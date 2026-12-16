// The model proxy records each model request when the Dev switch ("Record
// model traffic", preferences.recordWire) is on, read per request: the
// request and its streamed reply land in <data folder>/wire/<chat>/<request id>/
// (backend/platform/wireRecording.ts), filed under the chat the server
// accepted for the request (plugin.ts, sessionFromHeader) or no-chat. The
// reply to the caller is the same either way, a recording that can't be
// written never breaks it, and the connector's key never reaches the disk.
//
// A plain node server stands in for the model server; the request goes
// through the app's real /api handler.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// A home of this file's own: these tests turn the switch on and save a
// connector, which must not race other files sharing the run's temp home.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { load, save } = await import("../sessions/store.ts");
const { handler } = await import("../api/plugin.ts");
const { sessionFile } = await import("../sessions/sessionFile.ts");
const { logsDir } = await import("../platform/log.ts");
const { NO_CHAT, wireDir } = await import("../platform/wireRecording.ts");
const { REQUEST_ID_HEADER } = await import("../../shared/connections/tap.ts");

const KEY = "sk-wire-proxy-SECRET-0123456789";
const COOKIE = "upstream-SECRET-cookie-42";

// A Messages stream, sent in pieces that cut lines in half.
const STREAM = [
  'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","model":"claude-x","usage":{"input_tokens":5,"output_tokens":1}}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
].join("");
const CUTS = [40, 200];

let upstream: Server;
let front: Server;
let frontUrl = "";
const seenByUpstream: { body: string; auth?: string }[] = [];

const setSwitch = async (on: boolean) => {
  const store = await load();
  await save({ ...store, preferences: { ...store.preferences, recordWire: on } });
};

const saveChat = (id: string) => {
  mkdirSync(path.dirname(sessionFile(id)), { recursive: true });
  writeFileSync(sessionFile(id), JSON.stringify({ id, title: "Wire chat", messages: [] }));
};

const BODY = JSON.stringify({ model: "claude-x", stream: true, messages: [{ role: "user", content: "héllo" }] });

async function ask(headers: Record<string, string> = {}, route = "/c/up/v1/messages") {
  const res = await fetch(`${frontUrl}${route}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: BODY });
  const text = await res.text();
  return { status: res.status, text, id: res.headers.get(REQUEST_ID_HEADER) ?? "" };
}

// The finished recording's folder and meta, once its end is on disk.
async function finished(chat: string, id: string) {
  const dir = path.join(wireDir(), chat, id);
  let meta: any;
  await vi.waitFor(() => {
    meta = JSON.parse(readFileSync(path.join(dir, "meta.json"), "utf8"));
    expect(meta.endedAt).toBeDefined();
  }, PATIENT);
  return { dir, meta };
}

// Every recording folder with this request id, under any chat.
const foldersFor = (id: string) =>
  existsSync(wireDir()) ? readdirSync(wireDir()).filter((chat) => existsSync(path.join(wireDir(), chat, id))) : [];

// Other test files share the temp home and may be writing recordings (a temp
// file renamed away) while this looks, so a file that vanishes is skipped.
const gone = (e: any) => e?.code === "ENOENT" || e?.code === "ENOTDIR";
const everyFile = (dir: string): string[] => {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (gone(e)) return [];
    throw e;
  }
  return names.flatMap((n) => {
    const full = path.join(dir, n);
    try {
      return statSync(full).isDirectory() ? everyFile(full) : [full];
    } catch (e) {
      if (gone(e)) return [];
      throw e;
    }
  });
};
const readIfThere = (file: string): Buffer | undefined => {
  try {
    return readFileSync(file);
  } catch (e) {
    if (gone(e)) return undefined;
    throw e;
  }
};
// The whole run shares a machine with hundreds of other tests: be patient.
const PATIENT = { timeout: 5_000, interval: 25 };

const logLines = (): any[] =>
  !existsSync(logsDir())
    ? []
    : readdirSync(logsDir())
        .filter((n) => /^server-.*\.log$/.test(n))
        .flatMap((n) => readFileSync(path.join(logsDir(), n), "utf8").split("\n").filter(Boolean))
        .map((l) => JSON.parse(l));

beforeAll(async () => {
  upstream = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (b) => parts.push(b));
    req.on("end", () => {
      seenByUpstream.push({ body: Buffer.concat(parts).toString(), auth: req.headers.authorization });
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("x-request-id", "upstream-req-1");
      res.setHeader("Set-Cookie", COOKIE);
      res.write(STREAM.slice(0, CUTS[0]));
      setTimeout(() => {
        res.write(STREAM.slice(CUTS[0], CUTS[1]));
        setTimeout(() => res.end(STREAM.slice(CUTS[1])), 5);
      }, 5);
    });
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

  // The app's /api handler, mounted at the root as Vite mounts it at /api.
  front = createServer((req, res) => (handler as any)(req, res, () => {}));
  await new Promise<void>((r) => front.listen(0, "127.0.0.1", r));
  frontUrl = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;

  await save({ ...(await load()), connectors: [{ id: "up", name: "Studio", url: upstreamUrl, apiKey: KEY, kind: "llama", api: "anthropic" }] });
});

afterAll(async () => {
  await setSwitch(false);
  upstream.closeAllConnections();
  front.closeAllConnections();
  upstream.close();
  front.close();
});

describe("recording model requests through the proxy", () => {
  it("writes a complete recording when the switch is on, filed under the chat the server accepted", async () => {
    expect(wireDir().startsWith(home.dir)).toBe(true);
    saveChat("wire-chat-1");
    await setSwitch(true);
    const r = await ask({ "x-llama-session": "wire-chat-1" });
    // The caller gets the stream whole, as without recording.
    expect(r.status).toBe(200);
    expect(r.text).toBe(STREAM);
    expect(r.id).toMatch(/^[a-z0-9]+$/);

    const { dir, meta } = await finished("wire-chat-1", r.id);
    expect(readFileSync(path.join(dir, "request.bin"), "utf8")).toBe(BODY);
    expect(readFileSync(path.join(dir, "response.bin"), "utf8")).toBe(STREAM);
    const chunks = readFileSync(path.join(dir, "chunks.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.reduce((n, c) => n + c.bytes, 0)).toBe(Buffer.byteLength(STREAM));
    expect(meta).toMatchObject({
      id: r.id,
      chat: "wire-chat-1",
      connector: "Studio",
      method: "POST",
      path: "/v1/messages",
      model: "claude-x",
      outcome: "done",
      keep: false,
      // Read by the Messages wire's tap from the stream's usage events.
      tokens: { input: 5, cacheRead: 0, cacheWrite: 0, output: 2 },
      stopReason: "end_turn",
      // Authorization was sent upstream and dropped here; content-type kept.
      request: { headers: { "content-type": "application/json" }, droppedHeaders: 1, bytes: Buffer.byteLength(BODY) },
      response: { status: 200, headers: { "content-type": "text/event-stream", "x-request-id": "upstream-req-1" }, bytes: Buffer.byteLength(STREAM), chunks: chunks.length },
    });
    expect(meta.response.droppedHeaders).toBeGreaterThan(0);

    // The key did go to the model server, and never to the disk.
    expect(seenByUpstream.at(-1)?.auth).toBe(`Bearer ${KEY}`);
    for (const file of everyFile(wireDir())) {
      const bytes = readIfThere(file);
      if (!bytes) continue;
      const text = bytes.toString("latin1");
      expect(text, `${file} holds the key`).not.toContain(KEY);
      expect(text, `${file} holds the cookie`).not.toContain(COOKIE);
      expect(text.toLowerCase(), `${file} names authorization`).not.toContain("authorization");
    }
  });

  it("files a request under no-chat when the chat it names has no saved file", async () => {
    await setSwitch(true);
    const r = await ask({ "x-llama-session": "wire-no-such-chat" });
    expect(r.text).toBe(STREAM);
    const { meta } = await finished(NO_CHAT, r.id);
    expect(meta.chat).toBeNull();
    expect(foldersFor(r.id)).toEqual([NO_CHAT]);
    // And with no header at all.
    const plain = await ask();
    expect((await finished(NO_CHAT, plain.id)).meta.outcome).toBe("done");
  });

  it("writes nothing when the switch is off, and reads the switch for each request", async () => {
    saveChat("wire-chat-2");
    await setSwitch(false);
    const off = await ask({ "x-llama-session": "wire-chat-2" });
    expect(off.status).toBe(200);
    expect(off.text).toBe(STREAM);
    // Give a stray write time to show up.
    await new Promise((r) => setTimeout(r, 100));
    expect(foldersFor(off.id)).toEqual([]);
    expect(existsSync(path.join(wireDir(), "wire-chat-2"))).toBe(false);

    // Turned on, with nothing restarted: the next request is recorded.
    await setSwitch(true);
    const on = await ask({ "x-llama-session": "wire-chat-2" });
    expect((await finished("wire-chat-2", on.id)).meta.outcome).toBe("done");
  });

  it("never records a GET, even with the switch on", async () => {
    await setSwitch(true);
    const res = await fetch(`${frontUrl}/c/up/v1/models`);
    await res.text();
    await new Promise((r) => setTimeout(r, 100));
    const all = everyFile(wireDir())
      .filter((f) => f.endsWith("meta.json"))
      .map((f) => readIfThere(f))
      .filter((b): b is Buffer => !!b)
      .map((b) => JSON.parse(b.toString("utf8")));
    expect(all.some((m) => m.path === "/v1/models")).toBe(false);
  });

  it("keeps the reply whole when the recording can't be written", async () => {
    saveChat("wire-chat-broken");
    await setSwitch(true);
    // A file where the chat's folder would go: every write under it fails.
    mkdirSync(wireDir(), { recursive: true });
    writeFileSync(path.join(wireDir(), "wire-chat-broken"), "not a folder");
    const r = await ask({ "x-llama-session": "wire-chat-broken" });
    expect(r.status).toBe(200);
    expect(r.text).toBe(STREAM);
    await vi.waitFor(() => expect(logLines().some((l) => l.event === "wire.record-failed" && l.id === r.id)).toBe(true), PATIENT);
    // The request's own log line says it went fine.
    await vi.waitFor(() => expect(logLines().find((l) => l.event === "upstream.end" && l.id === r.id)?.outcome).toBe("done"), PATIENT);
  });
});
