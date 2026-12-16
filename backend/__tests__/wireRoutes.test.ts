// The wire viewer's routes (backend/api/wireRoutes.ts) through the app's real
// /api handler: list, read one, keep and delete wire recordings
// (backend/platform/wireRecording.ts). A key never comes back in any answer,
// a well-shaped id with no recording is a 404, an id shaped like a path is a
// 400 that touches nothing, and the routes sit behind the pairing gate.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A home of this file's own: the list reads the whole wire folder, which
// other test files write recordings into.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { handler } = await import("../api/plugin.ts");
const { sessionFile } = await import("../sessions/sessionFile.ts");
const w = await import("../platform/wireRecording.ts");
const { remove } = await import("../io/fs.ts");
const { dataDir } = await import("../platform/dataDir.ts");

const KEY = "sk-wire-routes-SECRET-0123456789";
const T0 = Date.parse("2030-02-01T10:00:00Z");

const MESSAGES_STREAM = [
  'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-x","usage":{"input_tokens":7,"cache_read_input_tokens":100,"cache_creation_input_tokens":3,"output_tokens":1}}}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":9}}\n\n',
];
const LLAMA_STREAM = 'data: {"model":"qwen","choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}],"timings":{"prompt_n":11,"cache_n":20,"predicted_n":4}}\n\ndata: [DONE]\n\n';
// Not UTF-8: must come back byte for byte.
const ODD_BYTES = new Uint8Array([0x7b, 0xff, 0xfe, 0x00, 0xc3, 0x7d]);

let front: Server;
let url = "";

async function record(opts: { chat?: string; id: string; at: number; path?: string; body?: Uint8Array; chunks: (string | Uint8Array)[]; status?: number }) {
  let t = opts.at;
  const rec = w.startRecording(
    {
      id: opts.id,
      chat: opts.chat,
      connector: "Studio",
      method: "POST",
      path: opts.path ?? "/v1/messages",
      model: "claude-x",
      requestHeaders: { "content-type": "application/json", authorization: `Bearer ${KEY}`, "x-api-key": KEY, "anthropic-version": "2023-06-01" },
      requestBody: opts.body ?? new TextEncoder().encode('{"model":"claude-x"}'),
    },
    () => (t += 10),
  );
  rec.response(opts.status ?? 200, { "content-type": "text/event-stream", "request-id": "req_up_1", "set-cookie": `c=${KEY}` });
  for (const c of opts.chunks) rec.chunk(typeof c === "string" ? new TextEncoder().encode(c) : c);
  await rec.end("done");
}

const saveChat = (id: string, title: string) => {
  mkdirSync(path.dirname(sessionFile(id)), { recursive: true });
  writeFileSync(sessionFile(id), JSON.stringify({ id, title, messages: [] }));
};

async function api(route: string, init: RequestInit = {}) {
  const res = await fetch(`${url}${route}`, init);
  const text = await res.text();
  return { status: res.status, text, json: text ? JSON.parse(text) : undefined };
}
const put = (route: string, body: unknown) => api(route, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const del = (route: string) => api(route, { method: "DELETE" });
const metaOf = (chat: string, id: string) => JSON.parse(readFileSync(path.join(w.wireDir(), chat, id, "meta.json"), "utf8"));

beforeAll(async () => {
  front = createServer((req, res) => (handler as any)(req, res, () => {}));
  await new Promise<void>((r) => front.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
});
afterAll(() => {
  front.closeAllConnections();
  front.close();
});
beforeEach(async () => {
  await remove(w.wireDir(), { recursive: true, force: true }, { why: "test.reset" });
  saveChat("wire-chat-a", "Debugging the cache");
  await record({ chat: "wire-chat-a", id: "older1", at: T0, chunks: MESSAGES_STREAM });
  await record({ id: "newer2", at: T0 + 60_000, path: "/v1/chat/completions", body: ODD_BYTES, chunks: [LLAMA_STREAM.slice(0, 30), LLAMA_STREAM.slice(30)] });
});

describe("wire routes", () => {
  it("lists every recording newest first, with the chat's title, sizes, kept, status and the tap's token counts", async () => {
    expect(w.wireDir().startsWith(home.dir)).toBe(true);
    const r = await api("/wire");
    expect(r.status).toBe(200);
    const [newer, older] = r.json.recordings;
    expect(r.json.recordings).toHaveLength(2);
    expect(older).toMatchObject({
      chat: "wire-chat-a",
      chatTitle: "Debugging the cache",
      id: "older1",
      startedAt: new Date(T0 + 10).toISOString(),
      connector: "Studio",
      method: "POST",
      path: "/v1/messages",
      model: "claude-x",
      keep: false,
      status: 200,
      outcome: "done",
      requestBytes: Buffer.byteLength('{"model":"claude-x"}'),
      responseBytes: Buffer.byteLength(MESSAGES_STREAM.join("")),
      chunks: 2,
      // authorization and x-api-key; set-cookie.
      droppedHeaders: { request: 2, response: 1 },
      tokens: { input: 7, cacheRead: 100, cacheWrite: 3, output: 9 },
      stopReason: "end_turn",
    });
    expect(typeof older.endedAt).toBe("string");
    expect(newer).toMatchObject({ chat: w.NO_CHAT, chatTitle: null, id: "newer2", requestBytes: ODD_BYTES.byteLength, tokens: { input: 11, cacheRead: 20, cacheWrite: 0, output: 4 }, stopReason: "stop" });
    expect(r.text).not.toContain(KEY);
  });

  it("gives null tokens when the wire's tap read none", async () => {
    await record({ id: "plain3", at: T0 + 120_000, path: "/v1/embeddings", chunks: ["{}"] });
    const r = await api("/wire");
    expect(r.json.recordings.find((x: any) => x.id === "plain3")).toMatchObject({ tokens: null, stopReason: null });
  });

  it("reads one recording: kept headers, dropped counts, exact bodies and chunk times, and never a key", async () => {
    const r = await api("/wire/no-chat/newer2");
    expect(r.status).toBe(200);
    const d = r.json;
    expect(d.request).toMatchObject({ headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" }, droppedHeaders: 2, bytes: ODD_BYTES.byteLength });
    expect(new Uint8Array(Buffer.from(d.request.base64, "base64"))).toEqual(ODD_BYTES);
    expect(d.response).toMatchObject({ status: 200, headers: { "content-type": "text/event-stream", "request-id": "req_up_1" }, droppedHeaders: 1, bytes: Buffer.byteLength(LLAMA_STREAM) });
    expect(Buffer.from(d.response.base64, "base64").toString("utf8")).toBe(LLAMA_STREAM);
    expect(d.chunkTimes).toEqual([
      { t: expect.any(Number), offset: 0, bytes: 30 },
      { t: expect.any(Number), offset: 30, bytes: Buffer.byteLength(LLAMA_STREAM) - 30 },
    ]);
    expect(d.chunkTimes[1].t).toBeGreaterThan(d.chunkTimes[0].t);
    expect(r.text).not.toContain(KEY);
    expect(r.text.toLowerCase()).not.toContain("authorization");
    expect((await api("/wire/wire-chat-a/older1")).json.chatTitle).toBe("Debugging the cache");
  });

  it("filters headers by the allow-list again when serving, so an edited meta.json can't serve a key", async () => {
    const file = path.join(w.wireDir(), "wire-chat-a", "older1", "meta.json");
    const meta = metaOf("wire-chat-a", "older1");
    meta.request.headers.authorization = `Bearer ${KEY}`;
    meta.response.headers["x-api-key"] = KEY;
    writeFileSync(file, JSON.stringify(meta));
    const one = await api("/wire/wire-chat-a/older1");
    expect(one.text).not.toContain(KEY);
    expect(one.json.request.droppedHeaders).toBe(3);
    expect(one.json.response.droppedHeaders).toBe(2);
    const list = await api("/wire");
    expect(list.text).not.toContain(KEY);
    expect(list.json.recordings.find((x: any) => x.id === "older1").droppedHeaders).toEqual({ request: 3, response: 2 });
  });

  it("answers 404 for a well-shaped id or chat with no recording", async () => {
    expect((await api("/wire/no-chat/nosuchid")).status).toBe(404);
    expect((await api("/wire/wire-chat-a/newer2")).status).toBe(404);
    expect((await put("/wire/no-chat/nosuchid/keep", { keep: true })).status).toBe(404);
    expect((await del("/wire/no-chat/nosuchid")).status).toBe(404);
    expect(existsSync(path.join(w.wireDir(), w.NO_CHAT, "nosuchid"))).toBe(false);
  });

  it("refuses an id or chat shaped like a path with a 400, and touches nothing", async () => {
    // Something a path could reach if it were let through.
    const sentinel = path.join(dataDir(), "sentinel.txt");
    mkdirSync(path.dirname(sentinel), { recursive: true });
    writeFileSync(sentinel, "still here");
    // (A bare ".." or "%2E%2E" segment never arrives: URLs resolve it away
    // before routing, so only an encoded slash can smuggle one in.)
    const bad = [
      "/wire/no-chat/..%2F..%2Fsentinel.txt",
      "/wire/no-chat/a%2Fb",
      "/wire/no-chat/.hidden",
      "/wire/..%2F..%2F/older1",
      "/wire/wire-chat-a%2F..%2Fno-chat/newer2",
      "/wire/no-chat/%E0%A4%A",
    ];
    for (const route of bad) {
      for (const r of [await api(route), await del(route), await put(`${route}/keep`, { keep: true })]) {
        expect(r.status, route).toBe(400);
        expect(r.json.error, route).toMatch(/Not a recording (chat|id)/);
      }
    }
    expect(await del("/wire/..%2F..")).toMatchObject({ status: 400 });
    expect(readFileSync(sentinel, "utf8")).toBe("still here");
    expect((await api("/wire")).json.recordings).toHaveLength(2);
  });

  it("marks and unmarks keep for one recording and for a whole chat", async () => {
    expect(await put("/wire/no-chat/newer2/keep", { keep: true })).toMatchObject({ status: 200, json: { keep: true } });
    expect(metaOf(w.NO_CHAT, "newer2").keep).toBe(true);
    expect((await api("/wire")).json.recordings.find((x: any) => x.id === "newer2").keep).toBe(true);
    expect(await put("/wire/no-chat/newer2/keep", { keep: false })).toMatchObject({ status: 200, json: { keep: false } });
    expect(metaOf(w.NO_CHAT, "newer2").keep).toBe(false);

    expect(await put("/wire/wire-chat-a/keep", { keep: true })).toMatchObject({ status: 200, json: { keep: true, marked: 1 } });
    expect(metaOf("wire-chat-a", "older1").keep).toBe(true);
    expect(metaOf(w.NO_CHAT, "newer2").keep).toBe(false);

    for (const body of [{}, { keep: "yes" }, { keep: 1 }]) {
      expect((await put("/wire/no-chat/newer2/keep", body)).status).toBe(400);
    }
  });

  it("deletes one recording, kept or not, and all of a chat's", async () => {
    await put("/wire/no-chat/newer2/keep", { keep: true });
    expect(await del("/wire/no-chat/newer2")).toMatchObject({ status: 200, json: { deleted: 1 } });
    expect(existsSync(path.join(w.wireDir(), w.NO_CHAT, "newer2"))).toBe(false);
    expect((await api("/wire/no-chat/newer2")).status).toBe(404);

    await record({ chat: "wire-chat-a", id: "second", at: T0 + 5, chunks: ["x"] });
    expect(await del("/wire/wire-chat-a")).toMatchObject({ status: 200, json: { deleted: 2 } });
    expect((await api("/wire")).json.recordings).toEqual([]);
  });

  it("is behind the pairing gate: a request that isn't from this computer is refused", async () => {
    const r = await api("/wire", { headers: { "x-forwarded-for": "203.0.113.9" } });
    expect(r.status).toBe(401);
    expect(r.text).not.toContain("older1");
    const d = await api("/wire/no-chat/newer2", { method: "DELETE", headers: { "x-forwarded-for": "203.0.113.9" } });
    expect(d.status).toBe(401);
    expect(existsSync(path.join(w.wireDir(), w.NO_CHAT, "newer2"))).toBe(true);
  });
});
