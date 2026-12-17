// Wire recordings (backend/platform/wireRecording.ts): only allow-listed
// headers reach the disk, the dropped ones are only counted, and bodies are
// kept byte for byte. The test home is a temp folder (support/globalSetup.ts).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { flushBatches } from "../io/fs.ts";
import { dataDir } from "../platform/dataDir.ts";
import { NO_CHAT, WIRE_HEADER_ALLOW_LIST, keepHeaders, recordingDir, startRecording, wireDir } from "../platform/wireRecording.ts";

const SECRETS = ["sk-ant-SECRET-KEY-1234", "Bearer SECRET-TOKEN-5678", "session=SECRET-COOKIE-9", "SECRET-UNKNOWN-VALUE"];
const SECRET_NAMES = ["authorization", "x-api-key", "cookie", "x-made-up-header", "set-cookie"];

// Every file under the data folder (recordings, audit, log), as bytes.
function everyFile(dir = dataDir()): [string, Buffer][] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? everyFile(full) : [[full, readFileSync(full)] as [string, Buffer]];
  });
}

// Bytes that are not valid UTF-8 on their own, to prove nothing is re-encoded.
const binaryish = new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff, 0x00, 0xe2, 0x82, 0x7d, 0x0a]);

describe("wire recordings", () => {
  it("keeps only allow-listed headers, counts the rest, and writes the bodies exactly", async () => {
    let clock = 1_000_000;
    const now = () => clock;
    const requestBody = new Uint8Array([...new TextEncoder().encode('{"model":"m","messages":[{"content":"héllo"}]}'), ...binaryish]);
    const rec = startRecording(
      {
        id: "req01",
        chat: "chat-abc",
        connector: "Local llama",
        method: "POST",
        path: "/v1/chat/completions?key=SECRET-UNKNOWN-VALUE",
        model: "m",
        requestHeaders: {
          "Content-Type": "application/json",
          Authorization: SECRETS[1],
          "x-api-key": SECRETS[0],
          cookie: SECRETS[2],
          "x-made-up-header": SECRETS[3],
          "anthropic-version": "2023-06-01",
        },
        requestBody,
      },
      now,
    );
    clock += 40;
    rec.response(
      200,
      new Headers({ "content-type": "text/event-stream", "request-id": "req_upstream_1", "set-cookie": SECRETS[2], "x-made-up-header": SECRETS[3] }),
    );
    const pieces = [new TextEncoder().encode("data: {\"a\":1}\n\n"), binaryish, new TextEncoder().encode("data: [DONE]\n\n")];
    for (const p of pieces) {
      clock += 15;
      rec.chunk(p);
    }
    clock += 5;
    await rec.end("done");
    flushBatches(); // the audit lines too, so they are scanned below

    const dir = recordingDir("chat-abc", "req01");
    expect(dir).toBe(path.join(wireDir(), "chat-abc", "req01"));
    expect(new Uint8Array(readFileSync(path.join(dir, "request.bin")))).toEqual(requestBody);
    const expected = Buffer.concat(pieces.map((p) => Buffer.from(p)));
    expect(readFileSync(path.join(dir, "response.bin")).equals(expected)).toBe(true);

    const chunks = readFileSync(path.join(dir, "chunks.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(chunks).toEqual([
      { t: 55, offset: 0, bytes: pieces[0].byteLength },
      { t: 70, offset: pieces[0].byteLength, bytes: binaryish.byteLength },
      { t: 85, offset: pieces[0].byteLength + binaryish.byteLength, bytes: pieces[2].byteLength },
    ]);

    const meta = JSON.parse(readFileSync(path.join(dir, "meta.json"), "utf8"));
    expect(meta).toMatchObject({
      id: "req01",
      chat: "chat-abc",
      connector: "Local llama",
      method: "POST",
      path: "/v1/chat/completions",
      model: "m",
      startedAt: new Date(1_000_000).toISOString(),
      endedAt: new Date(1_000_090).toISOString(),
      outcome: "done",
      keep: false,
      request: { headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" }, droppedHeaders: 4, bytes: requestBody.byteLength },
      response: {
        status: 200,
        headers: { "content-type": "text/event-stream", "request-id": "req_upstream_1" },
        droppedHeaders: 2,
        bytes: expected.length,
        chunks: 3,
      },
    });

    // No secret value, and no dropped header's name, in any file the run wrote.
    const files = everyFile();
    expect(files.some(([f]) => f.endsWith("meta.json"))).toBe(true);
    for (const [file, bytes] of files) {
      const text = bytes.toString("latin1").toLowerCase();
      for (const s of SECRETS) expect(text, `${file} holds a secret`).not.toContain(s.toLowerCase());
      if (file.startsWith(wireDir())) for (const n of SECRET_NAMES) expect(text, `${file} names ${n}`).not.toContain(n);
    }
    // Private files.
    expect(statSync(path.join(dir, "meta.json")).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it("drops every header not on the list, whatever its case or shape", () => {
    const kept = keepHeaders(
      { AUTHORIZATION: "x", "X-Api-Key": "y", Cookie: ["a", "b"], "x-whatever": "z", "Content-Type": "application/json", missing: undefined },
      WIRE_HEADER_ALLOW_LIST.request,
    );
    expect(kept).toEqual({ headers: { "content-type": "application/json" }, droppedHeaders: 4 });
    expect(keepHeaders(undefined, WIRE_HEADER_ALLOW_LIST.response)).toEqual({ headers: {}, droppedHeaders: 0 });
    // The list itself: no credential-bearing name ever gets on it.
    const all = [...WIRE_HEADER_ALLOW_LIST.request, ...WIRE_HEADER_ALLOW_LIST.response];
    for (const n of ["authorization", "x-api-key", "cookie", "set-cookie", "proxy-authorization"]) expect(all).not.toContain(n);
  });

  it("files a request without a usable chat under no-chat and refuses an unsafe id", async () => {
    expect(recordingDir(undefined, "r1")).toBe(path.join(wireDir(), NO_CHAT, "r1"));
    expect(recordingDir("../../etc", "r1")).toBe(path.join(wireDir(), NO_CHAT, "r1"));
    expect(() => recordingDir("chat", "../x")).toThrow();

    const rec = startRecording({ id: "nochat1", connector: "c", method: "POST", path: "/v1/messages" });
    await rec.end("connect-failed");
    const meta = JSON.parse(readFileSync(path.join(wireDir(), NO_CHAT, "nochat1", "meta.json"), "utf8"));
    expect(meta).toMatchObject({ chat: null, model: null, response: null, outcome: "connect-failed", request: { bytes: 0, droppedHeaders: 0 } });
    expect(readFileSync(path.join(wireDir(), NO_CHAT, "nochat1", "request.bin")).length).toBe(0);
  });

  it("never shows the end marker in meta.json before the body is on disk", async () => {
    const rec = startRecording({ id: "end1", chat: "c1", connector: "c", method: "POST", path: "/v1/messages" });
    rec.response(200, undefined);
    const pieces = [new Uint8Array(40).fill(1), new Uint8Array(70).fill(2), new Uint8Array(90).fill(3)];
    for (const p of pieces) rec.chunk(p);
    const total = pieces.reduce((n, p) => n + p.byteLength, 0);
    const dir = recordingDir("c1", "end1");
    let done = false;
    const ending = rec.end("done").then(() => {
      done = true;
    });
    // Look at the folder between every write, until the recorder says it's done.
    const early: string[] = [];
    let sawEnd = false;
    while (!done) {
      try {
        const meta = JSON.parse(readFileSync(path.join(dir, "meta.json"), "utf8"));
        if (meta.endedAt) {
          sawEnd = true;
          const bin = statSync(path.join(dir, "response.bin")).size;
          const lines = readFileSync(path.join(dir, "chunks.jsonl"), "utf8").split("\n").filter(Boolean).length;
          if (bin !== total || lines !== pieces.length) early.push(`endedAt shown with response.bin ${bin}/${total} and ${lines}/${pieces.length} chunk lines`);
        }
      } catch {
        // A file the recorder hasn't made yet.
      }
      await new Promise((r) => setImmediate(r));
    }
    await ending;
    expect(early).toEqual([]);
    expect(sawEnd || JSON.parse(readFileSync(path.join(dir, "meta.json"), "utf8")).endedAt).toBeTruthy();
    expect(statSync(path.join(dir, "response.bin")).size).toBe(total);
  });

  it("does not write over a keep mark set while the request runs", async () => {
    const rec = startRecording({ id: "keep1", chat: "c1", connector: "c", method: "POST", path: "/v1/messages" });
    rec.response(200, undefined);
    const file = path.join(recordingDir("c1", "keep1"), "meta.json");
    // The recorder is idle once the last thing response() queued (the empty
    // response.bin) exists. meta.json having a response is not enough: a
    // snapshot that already read the keep mark can still be waiting to rename
    // over a mark written now.
    await vi.waitFor(() => expect(existsSync(path.join(recordingDir("c1", "keep1"), "response.bin"))).toBe(true));
    const { write } = await import("../io/fs.ts");
    const meta = JSON.parse(readFileSync(file, "utf8"));
    await write(file, JSON.stringify({ ...meta, keep: true }), undefined, { why: "test.keep" });
    await rec.end("done");
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ keep: true, outcome: "done" });
  });
});
