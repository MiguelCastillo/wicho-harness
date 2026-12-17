// The replay script's pure parts: reading a wire recording, working out a
// body file's wire path, picking the connector, and summarizing one reply.
// Fakes only: a recording is a temp folder with meta.json and request.bin,
// and a reply is a string of stream lines; nothing reaches a server or a key.
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pathForBody, pickConnector, readBodyFile, readRecording, summarizeReply } from "../../scripts/replay.ts";
import type { ReplyChunk } from "../../shared/connections/replyView.ts";

// --- fakes and helpers ------------------------------------------------------

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "replay-test-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const meta = (over: Record<string, unknown> = {}) => ({
  version: 1,
  id: "req1",
  chat: "chat1",
  connector: "llama",
  method: "POST",
  path: "/v1/chat/completions",
  model: "m1",
  startedAt: "2026-01-01T00:00:00.000Z",
  keep: false,
  request: { headers: { "content-type": "application/json" }, droppedHeaders: 0, bytes: 3 },
  response: null,
  ...over,
});

function recordingFolder(files: Record<string, string> = { "request.bin": "BODY" }): string {
  const dir = tempDir();
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  return dir;
}

const sse = (events: unknown[]) => events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("");
const chunksOf = (text: string): ReplyChunk[] => [{ t: 0, text }];
const delta = (d: object, finish: string | null = null) => ({ choices: [{ index: 0, delta: d, finish_reason: finish }] });

// --- reading a recording ------------------------------------------------------

describe("readRecording", () => {
  it("reads the body, the connector, the path and the kept headers", () => {
    const dir = recordingFolder({
      "meta.json": JSON.stringify(meta({ request: { headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" }, droppedHeaders: 2, bytes: 4 } })),
      "request.bin": "THE BODY",
    });
    const source = readRecording(dir);
    expect(Buffer.from(source.body).toString()).toBe("THE BODY");
    expect(source).toMatchObject({ connector: "llama", method: "POST", path: "/v1/chat/completions", from: "recording", chat: "chat1", requestId: "req1" });
    expect(source.requestHeaders).toEqual({ "content-type": "application/json", "anthropic-version": "2023-06-01" });
  });

  it("forwards only the allowed header names, so a hand-edited meta can't smuggle a key", () => {
    const dir = recordingFolder({
      "meta.json": JSON.stringify(meta({ request: { headers: { authorization: "Bearer secret", "content-type": "application/json", cookie: "x" }, droppedHeaders: 0, bytes: 4 } })),
      "request.bin": "BODY",
    });
    expect(readRecording(dir).requestHeaders).toEqual({ "content-type": "application/json" });
  });

  it("refuses a folder without meta.json, request.bin, or with an empty body", () => {
    expect(() => readRecording(recordingFolder({ "request.bin": "x" }))).toThrow(/no meta\.json/);
    expect(() => readRecording(recordingFolder({ "meta.json": JSON.stringify(meta()) }))).toThrow(/no request\.bin/);
    expect(() => readRecording(recordingFolder({ "meta.json": JSON.stringify(meta()), "request.bin": "" }))).toThrow(/empty/);
    expect(() => readRecording(recordingFolder({ "meta.json": "not json", "request.bin": "x" }))).toThrow(/not readable JSON/);
  });
});

describe("readBodyFile", () => {
  it("reads the bytes, and refuses a missing or empty file", () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "a.req.body"), "BODY");
    writeFileSync(path.join(dir, "empty.req.body"), "");
    expect(Buffer.from(readBodyFile(path.join(dir, "a.req.body"))).toString()).toBe("BODY");
    expect(() => readBodyFile(path.join(dir, "missing.body"))).toThrow(/No such file/);
    expect(() => readBodyFile(path.join(dir, "empty.req.body"))).toThrow(/empty/);
  });
});

// --- which wire a body file asked for -----------------------------------------

describe("pathForBody", () => {
  const body = (o: object) => Buffer.from(JSON.stringify(o));

  it("takes --path when given, and refuses one that isn't a path", () => {
    expect(pathForBody(body({}), { kind: "llama" }, "/v1/chat/completions")).toBe("/v1/chat/completions");
    expect(() => pathForBody(body({}), { kind: "llama" }, "v1/messages")).toThrow(/must start with \//);
  });

  it("reads the shape: a top-level system is Messages, a system role message is Chat Completions", () => {
    expect(pathForBody(body({ model: "m", system: "you are helpful", messages: [] }), { kind: "llama" })).toBe("/v1/messages");
    expect(pathForBody(body({ model: "m", messages: [{ role: "system", content: "x" }, { role: "user", content: "y" }] }), { kind: "llama" })).toBe(
      "/v1/chat/completions",
    );
  });

  it("falls back to the connector's own API", () => {
    const plain = body({ model: "m", messages: [{ role: "user", content: "y" }] });
    expect(pathForBody(plain, { kind: "anthropic" })).toBe("/v1/messages");
    expect(pathForBody(plain, { kind: "llama", api: "openai" })).toBe("/v1/chat/completions");
    expect(pathForBody(plain, { kind: "llama" })).toBe("/v1/messages");
  });

  it("asks for --path when the body isn't JSON", () => {
    expect(() => pathForBody(Buffer.from("not json"), { kind: "llama" })).toThrow(/--path/);
  });
});

// --- which connector the server has -------------------------------------------

describe("pickConnector", () => {
  const connectors = [
    { id: "1", name: "cube", kind: "llama", api: "openai" },
    { id: "2", name: "Anthropic", kind: "anthropic" },
  ];

  it("matches by name, and takes the only one when there is no name", () => {
    expect(pickConnector(connectors, "Anthropic").id).toBe("2");
    expect(pickConnector([{ id: "9", name: "solo" }], undefined).name).toBe("solo");
  });

  it("refuses an unknown name and a missing choice, saying what the server has", () => {
    expect(() => pickConnector(connectors, "llama")).toThrow(/No connector named "llama".*cube, Anthropic/);
    expect(() => pickConnector(connectors, undefined)).toThrow(/--connector <name>/);
    expect(() => pickConnector([], undefined)).toThrow(/no connectors/);
  });
});

// --- how one reply ended -------------------------------------------------------

describe("summarizeReply on a Chat Completions stream", () => {
  const path = "/v1/chat/completions";

  it("counts an acted reply with its text, tokens and reused tokens", () => {
    const reply = summarizeReply(
      200,
      path,
      chunksOf(
        sse([
          delta({ role: "assistant", content: null }),
          { model: "m1", ...delta({ reasoning_content: "thinking" }) },
          delta({ content: "Looking." }),
          delta({}, "stop"),
          { timings: { prompt_n: 10, cache_n: 6, predicted_n: 5 } },
        ]),
      ),
    );
    expect(reply.outcome).toBe("acted");
    expect(reply.stopReason).toBe("stop");
    expect(reply.model).toBe("m1");
    expect(reply.tokens).toEqual({ input: 10, cacheRead: 6, cacheWrite: null, output: 5 });
    expect(reply.textChars).toBe("Looking.".length);
    expect(reply.thinkingChars).toBe("thinking".length);
    expect(reply.streamed).toBe(true);
    expect(reply.error).toBeNull();
  });

  it("counts a reply that acted only through a tool call, with the call's name", () => {
    const reply = summarizeReply(
      200,
      path,
      chunksOf(
        sse([
          delta({ tool_calls: [{ index: 0, id: "c1", function: { name: "read_file", arguments: "" } }] }),
          delta({ tool_calls: [{ index: 0, function: { arguments: '{"path":"a.md"}' } }] }),
          delta({}, "tool_calls"),
        ]),
      ),
    );
    expect(reply.outcome).toBe("acted");
    expect(reply.toolCalls).toEqual(["read_file"]);
    expect(reply.textChars).toBe(0);
  });

  it("counts an empty stop, and a length stop, separately", () => {
    const empty = summarizeReply(200, path, chunksOf(sse([delta({ role: "assistant", content: "" }), delta({}, "stop")])));
    expect(empty.outcome).toBe("empty");
    expect(empty.stopReason).toBe("stop");

    const length = summarizeReply(200, path, chunksOf(sse([delta({ content: "half a" }), delta({}, "length")])));
    // Text first, then running out of room: the reply acted, and the summary
    // still says why it stopped.
    expect(length.outcome).toBe("acted");
    expect(length.stopReason).toBe("length");

    const onlyLength = summarizeReply(200, path, chunksOf(sse([delta({ reasoning_content: "hmm" }), delta({}, "length")])));
    expect(onlyLength.outcome).toBe("length");
  });

  it("counts an error status, an error inside the stream, and an unreadable body", () => {
    const status = summarizeReply(502, path, chunksOf(sse([delta({ content: "x" })])));
    expect(status.outcome).toBe("error");
    expect(status.error).toMatch(/x/);

    const stream = summarizeReply(200, path, chunksOf(sse([{ error: { type: "server_error", message: "bad" } }])));
    expect(stream.outcome).toBe("error");
    expect(stream.error).toBe("server_error: bad");

    const unreadable = summarizeReply(200, path, chunksOf("plain text, no events"));
    expect(unreadable.outcome).toBe("error");
    expect(unreadable.error).toMatch(/no wire|not a stream/);
    expect(unreadable.streamed).toBeNull();
  });

  it("reads a reply the server didn't stream", () => {
    const reply = summarizeReply(200, path, chunksOf(JSON.stringify({ model: "m1", choices: [{ message: { content: "Hi" }, finish_reason: "stop" }] })));
    expect(reply.outcome).toBe("acted");
    expect(reply.streamed).toBe(false);
    expect(reply.stopReason).toBe("stop");
  });
});

describe("summarizeReply on a Messages stream", () => {
  const path = "/v1/messages";

  it("counts an acted reply with reused tokens from usage", () => {
    const reply = summarizeReply(
      200,
      path,
      chunksOf(
        sse([
          { type: "message_start", message: { model: "claude-x", usage: { input_tokens: 7, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 } } },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
          { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } },
          { type: "message_stop" },
        ]),
      ),
    );
    expect(reply.outcome).toBe("acted");
    expect(reply.stopReason).toBe("end_turn");
    expect(reply.model).toBe("claude-x");
    expect(reply.tokens).toEqual({ input: 7, cacheRead: 3, cacheWrite: 0, output: 9 });
  });

  it("leaves reused tokens null when the server doesn't report them", () => {
    const reply = summarizeReply(
      200,
      path,
      chunksOf(sse([{ type: "message_start", message: { model: "m", usage: { input_tokens: 2 } } }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }])),
    );
    expect(reply.tokens.cacheRead).toBeNull();
    expect(reply.tokens.input).toBe(2);
  });

  it("counts a max_tokens stop as length", () => {
    const reply = summarizeReply(
      200,
      path,
      chunksOf(sse([{ type: "message_start", message: { usage: { input_tokens: 1 } } }, { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 5 } }])),
    );
    expect(reply.outcome).toBe("length");
  });
});

describe("summarizeReply on a path no wire reads", () => {
  it("is an error, not a guess", () => {
    const reply = summarizeReply(200, "/v1/something", chunksOf(sse([{ x: 1 }])));
    expect(reply.outcome).toBe("error");
    expect(reply.tokens).toEqual({ input: null, cacheRead: null, cacheWrite: null, output: null });
  });
});