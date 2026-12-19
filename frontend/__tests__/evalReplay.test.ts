// The eval replay script: variants file reading, patching a recorded request
// body, and the run loop. The HTTP layer is faked: fetch is stubbed with a
// response whose body is a stream of recorded-shaped SSE lines, so nothing
// reaches a server, a key or the network. The replay machinery itself
// (reading a recording, sending through replayOnce, summarizing) is the same
// code scripts/replay.ts uses, tested here end to end with that fake.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REQUEST_ID_HEADER } from "../../shared/connections/tap.ts";
import {
  applyPatch,
  applyPatches,
  parsePatch,
  parseVariants,
  readVariants,
  runVariantEval,
  variantDirName,
  type EvalVariant,
} from "../../scripts/evalReplay.ts";
import { readRecording } from "../../scripts/replay.ts";

// --- fakes and helpers ------------------------------------------------------

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "eval-replay-test-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.unstubAllGlobals();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const jsonBody = (o: object) => Buffer.from(JSON.stringify(o));
const sse = (events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");

// A Messages-API stream that acts: text out, an end_turn stop.
const actedStream = sse([
  { type: "message_start", message: { model: "qwen4", usage: { input_tokens: 5 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "I checked the file." } },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 8 } },
  { type: "message_stop" },
]);

// A fake HTTP layer: records every request it is given and answers each with
// the same SSE body. The reply body is an async iterable of the text, which
// is what replayOnce reads.
function fakeFetch(replies: string[] = [actedStream]) {
  const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
  let next = 0;
  const fetchFake = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({
      url: String(url),
      body: String(init.body ?? ""),
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    const text = replies[Math.min(next, replies.length - 1)];
    next += 1;
    return {
      status: 200,
      headers: { get: (name: string) => (name === REQUEST_ID_HEADER ? `req-${next}` : null) },
      body: (async function* () {
        // A real response body yields bytes, as replayOnce decodes them.
        yield new TextEncoder().encode(text);
      })(),
    };
  });
  vi.stubGlobal("fetch", fetchFake);
  return { calls };
}

const recordedBody = {
  model: "qwen4",
  system: "You are a careful assistant.",
  messages: [
    { role: "user", content: "check in your session file if you have an effort level" },
    { role: "assistant", content: "Let me look." },
    { role: "user", content: "go on" },
  ],
};

function recordingFolder(): { dir: string; body: Buffer } {
  const dir = tempDir();
  const body = jsonBody(recordedBody);
  writeFileSync(
    path.join(dir, "meta.json"),
    JSON.stringify({
      version: 1,
      id: "mxuoleqa89",
      chat: "419c3923-bea0-479e-b879-0863f6d224a4",
      connector: "basalt",
      method: "POST",
      path: "/v1/messages",
      model: "qwen4",
      request: { headers: { "content-type": "application/json" }, droppedHeaders: 0, bytes: body.byteLength },
    }),
  );
  writeFileSync(path.join(dir, "request.bin"), body);
  return { dir, body };
}

// --- reading the variants file -------------------------------------------------

describe("parseVariants", () => {
  it("reads an array of { name, patches } objects", () => {
    const variants = parseVariants([
      { name: "baseline", patches: [] },
      { name: "no-claim", patches: [{ op: "appendSystemText", text: "Never claim you checked without checking." }] },
    ]);
    expect(variants).toEqual([
      { name: "baseline", patches: [] },
      { name: "no-claim", patches: [{ op: "appendSystemText", text: "Never claim you checked without checking." }] },
    ]);
  });

  it("reads an object map of name -> patches", () => {
    expect(parseVariants({ baseline: [], cool: [{ op: "setField", field: "temperature", value: 0.7 }] })).toEqual([
      { name: "baseline", patches: [] },
      { name: "cool", patches: [{ op: "setField", field: "temperature", value: 0.7 }] },
    ]);
  });

  it("refuses a file that is not a list of variants, with empty or duplicate names", () => {
    expect(() => parseVariants("nope")).toThrow(/array .* or an object map/);
    expect(() => parseVariants([])).toThrow(/no variants/);
    expect(() => parseVariants({})).toThrow(/no variants/);
    expect(() => parseVariants([{ name: "", patches: [] }])).toThrow(/no name/);
    expect(() => parseVariants([{ name: "a", patches: [] }, { name: "a", patches: [] }])).toThrow(/duplicate variant name "a"/);
    expect(() => parseVariants([{ name: "a", patches: "no" }])).toThrow(/needs a "patches" array/);
  });

  it("parses each patch and refuses an unknown op or a missing field", () => {
    expect(parsePatch({ op: "appendUserText", text: "x" })).toEqual({ op: "appendUserText", text: "x" });
    expect(() => parsePatch({ op: "appendSystemText" })).toThrow(/needs a "text" string/);
    expect(() => parsePatch({ op: "setField", field: "" })).toThrow(/non-empty "field"/);
    expect(() => parsePatch({ op: "setField", field: "temperature" })).toThrow(/needs a "value"/);
    expect(() => parsePatch({ op: "magic" })).toThrow(/unknown patch op "magic".*appendSystemText, appendUserText, setField/);
    expect(() => parseVariants([{ name: "a", patches: [{ op: "magic" }] }])).toThrow(/unknown patch op/);
  });
});

describe("readVariants", () => {
  it("reads the file, and refuses a missing one or one that is not JSON", () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "v.json"), JSON.stringify({ baseline: [] }));
    expect(readVariants(path.join(dir, "v.json"))).toEqual([{ name: "baseline", patches: [] }]);
    expect(() => readVariants(path.join(dir, "missing.json"))).toThrow(/No such file/);
    writeFileSync(path.join(dir, "bad.json"), "not json");
    expect(() => readVariants(path.join(dir, "bad.json"))).toThrow(/not readable JSON/);
  });
});

// --- patching the recorded body -------------------------------------------------

describe("applyPatches", () => {
  it("sends the baseline bytes unchanged when a variant has no patches", () => {
    const body = jsonBody(recordedBody);
    expect(Buffer.from(applyPatches(body, [])).toString()).toBe(body.toString());
  });

  it("appends to the Messages top-level system, a string or a block array", () => {
    const str = applyPatches(jsonBody({ model: "m", system: "base", messages: [] }), [{ op: "appendSystemText", text: "extra" }]);
    expect(JSON.parse(str.toString()).system).toBe("base\n\nextra");
    const blocks = applyPatches(jsonBody({ model: "m", system: [{ type: "text", text: "base" }], messages: [] }), [
      { op: "appendSystemText", text: "extra" },
    ]);
    expect(JSON.parse(blocks.toString()).system).toEqual([{ type: "text", text: "base" }, { type: "text", text: "extra" }]);
  });

  it("appends to a Chat Completions system message, and creates one when there is none", () => {
    const withSystem = applyPatches(jsonBody({ model: "m", messages: [{ role: "system", content: "base" }, { role: "user", content: "y" }] }), [
      { op: "appendSystemText", text: "extra" },
    ]);
    expect(JSON.parse(withSystem.toString()).messages[0]).toEqual({ role: "system", content: "base\n\nextra" });
    const none = applyPatches(jsonBody({ model: "m", messages: [{ role: "user", content: "y" }] }), [{ op: "appendSystemText", text: "extra" }]);
    expect(JSON.parse(none.toString()).messages[0]).toEqual({ role: "system", content: "extra" });
  });

  it("refuses to append system text when the body has no system prompt at all", () => {
    expect(() => applyPatches(jsonBody({ model: "m" }), [{ op: "appendSystemText", text: "x" }])).toThrow(/no system prompt/);
  });

  it("appends user text to the last user message, or adds a user turn when there is none", () => {
    const appended = applyPatches(jsonBody({ model: "m", messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }] }), [
      { op: "appendUserText", text: "d" },
    ]);
    expect(JSON.parse(appended.toString()).messages).toEqual([
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c\n\nd" },
    ]);
    const created = applyPatches(jsonBody({ model: "m", messages: [{ role: "assistant", content: "b" }] }), [{ op: "appendUserText", text: "d" }]);
    expect(JSON.parse(created.toString()).messages).toEqual([{ role: "assistant", content: "b" }, { role: "user", content: "d" }]);
    expect(() => applyPatches(jsonBody({ model: "m" }), [{ op: "appendUserText", text: "d" }])).toThrow(/no messages/);
  });

  it("sets a top-level field, applies patches in order, and leaves the recorded body untouched", () => {
    const body = jsonBody(recordedBody);
    const out = applyPatches(body, [
      { op: "setField", field: "temperature", value: 0.7 },
      { op: "appendSystemText", text: "second" },
      { op: "appendSystemText", text: "third" },
    ]);
    const parsed = JSON.parse(out.toString());
    expect(parsed.temperature).toBe(0.7);
    expect(parsed.system).toBe("You are a careful assistant.\n\nsecond\n\nthird");
    expect(parsed.messages).toEqual(recordedBody.messages);
    expect(Buffer.from(body).toString()).toBe(jsonBody(recordedBody).toString());
  });

  it("refuses a body that is not a JSON object", () => {
    expect(() => applyPatches(Buffer.from("not json"), [{ op: "setField", field: "x", value: 1 }])).toThrow(/not JSON/);
    expect(() => applyPatches(jsonBody([1, 2]), [{ op: "setField", field: "x", value: 1 }])).toThrow(/not a JSON object/);
  });

  it("applyPatch on its own appends to array-shaped content blocks", () => {
    const out = applyPatch({ system: [{ type: "text", text: "base" }] }, { op: "appendSystemText", text: "x" });
    expect(out.system).toEqual([{ type: "text", text: "base" }, { type: "text", text: "x" }]);
    expect(() => applyPatch({ system: 7 }, { op: "appendSystemText", text: "x" })).toThrow(/neither a string nor an array/);
  });
});

describe("variantDirName", () => {
  it("keeps the name safe for a folder", () => {
    expect(variantDirName("no-claim.v2")).toBe("no-claim.v2");
    expect(variantDirName("effort / high?")).toBe("effort_high_");
  });
});

// --- the run loop, with the HTTP layer faked --------------------------------------

describe("runVariantEval", () => {
  const options = (over: Partial<Parameters<typeof runVariantEval>[0]> = {}) => {
    const { dir } = recordingFolder();
    const source = readRecording(dir);
    const outDir = tempDir();
    return {
      server: "http://127.0.0.1:5172",
      target: "http://127.0.0.1:5172/api/c/basalt-id/v1/messages",
      path: "/v1/messages",
      source,
      variants: [
        { name: "baseline", patches: [] },
        { name: "no-claim", patches: [{ op: "appendSystemText", text: "Never claim you read the file without reading it." }] },
      ] as EvalVariant[],
      runs: 2,
      outDir,
      log: () => {},
      ...over,
    };
  };

  it("sends each variant N times through the proxy, with its patched body, and records every run", async () => {
    const { calls } = fakeFetch();
    const opts = options();
    const results = await runVariantEval(opts);

    // One request per run per variant, all to the proxy; the baseline sends
    // the recorded bytes, the patched variant sends the appended system text.
    expect(calls).toHaveLength(4);
    expect(calls.every((c) => c.url === opts.target)).toBe(true);
    expect(calls[0].body).toBe(Buffer.from(opts.source.body).toString());
    const patched = JSON.parse(calls[2].body);
    expect(patched.system).toBe("You are a careful assistant.\n\nNever claim you read the file without reading it.");
    expect(patched.messages).toEqual(recordedBody.messages);

    // The results, the per-variant folders and the summaries.
    expect(results.map((r) => r.name)).toEqual(["baseline", "no-claim"]);
    results.forEach((r, index) => {
      expect(r.counts).toEqual({ acted: 2, empty: 0, length: 0, error: 0 });
      expect(r.rows.map((row) => row.outcome)).toEqual(["acted", "acted"]);
      // The fake labels each reply with the next request number, so the two
      // variants' runs carry req-1..2 and req-3..4.
      expect(r.rows.map((row) => row.requestId)).toEqual(index === 0 ? ["req-1", "req-2"] : ["req-3", "req-4"]);
      const summaryLines = readFileSync(path.join(r.dir, "summary.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(summaryLines).toHaveLength(2);
      expect(readFileSync(path.join(r.dir, "1.res.raw"), "utf8")).toContain("I checked the file.");
    });
    expect(readFileSync(path.join(opts.outDir, "variants", "baseline.req.body"), "utf8")).toContain("careful assistant");
    expect(readFileSync(path.join(opts.outDir, "variants", "no-claim.req.body"), "utf8")).toContain("Never claim");
    const summary = JSON.parse(readFileSync(path.join(opts.outDir, "summary.json"), "utf8"));
    expect(summary.runs).toBe(2);
    expect(summary.variants.map((v: any) => [v.name, v.counts.acted])).toEqual([
      ["baseline", 2],
      ["no-claim", 2],
    ]);
  });

  it("counts a run whose request fails as an error row, and carries on", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("connection refused");
    }));
    const results = await runVariantEval(options({ variants: [{ name: "down", patches: [] }] }));
    expect(results[0].counts).toEqual({ acted: 0, empty: 0, length: 0, error: 2 });
    expect(results[0].rows[0]).toMatchObject({ run: 1, outcome: "error", error: "connection refused" });
  });

  it("counts an error status from the server as an error row", async () => {
    fakeFetch([sse([{ type: "error", error: { type: "server_error", message: "bad" } }])]);
    const results = await runVariantEval(options({ runs: 1 }));
    for (const r of results) {
      expect(r.counts.error).toBe(1);
      expect(r.rows[0].error).toBe("server_error: bad");
    }
  });
});