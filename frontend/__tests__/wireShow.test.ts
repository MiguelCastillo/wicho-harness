import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { anthropicTimeline, chunkClock, historyShape, openaiTimeline, parseSse, showCapture } from "../../scripts/wireShow.ts";

const sse = (events: [string | null, unknown][], eol = "\n") =>
  events.map(([event, data]) => `${event ? `event: ${event}${eol}` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}${eol}${eol}`).join("");

const anthropicStream = sse([
  ["message_start", { type: "message_start", message: { model: "qwen", usage: { input_tokens: 12 } } }],
  ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Let me " } }],
  ["ping", { type: "ping" }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "look." } }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } }],
  ["content_block_stop", { type: "content_block_stop", index: 0 }],
  ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }],
  ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Reading it." } }],
  ["content_block_stop", { type: "content_block_stop", index: 1 }],
  ["content_block_start", { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "t1", name: "read_file", input: {} } }],
  ["content_block_delta", { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"path":' } }],
  ["content_block_delta", { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"a.md"}' } }],
  ["content_block_stop", { type: "content_block_stop", index: 2 }],
  ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 30 } }],
  ["message_stop", { type: "message_stop" }],
]);

const chunk = (delta: object, finish: string | null = null) => ({ choices: [{ index: 0, delta, finish_reason: finish }] });
const openaiStream = sse([
  [null, chunk({ role: "assistant", content: null })],
  [null, chunk({ reasoning_content: "Need " })],
  [null, chunk({ reasoning_content: "a file." })],
  [null, chunk({ content: "Looking." })],
  [null, chunk({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "read_file", arguments: "" } }] })],
  [null, chunk({ tool_calls: [{ index: 0, function: { arguments: '{"path":"a.md"}' } }] })],
  [null, chunk({ tool_calls: [{ index: 1, id: "c2", type: "function", function: { name: "grep", arguments: "{}" } }] })],
  [null, chunk({}, "tool_calls")],
  [null, "[DONE]"],
]);

describe("wire:show SSE reading", () => {
  it("splits events on blank lines, with \\n or \\r\\n", () => {
    for (const eol of ["\n", "\r\n"]) {
      const events = parseSse(Buffer.from(sse([["a", { x: 1 }], [null, "[DONE]"]], eol)));
      expect(events.map((e) => [e.event, e.data])).toEqual([["a", '{"x":1}'], [undefined, "[DONE]"]]);
    }
  });

  it("times each event by the chunk its last byte arrived in", () => {
    const raw = Buffer.from(sse([["a", 1], ["b", 2]]));
    const events = parseSse(raw);
    const clock = chunkClock([{ ms: 5, bytes: events[0].endByte - 1 }, { ms: 9, bytes: 1 }, { ms: 20, bytes: raw.length - events[0].endByte }]);
    expect(events.map((e) => clock(e.endByte))).toEqual([9, 20]);
  });
});

describe("wire:show Anthropic timeline", () => {
  it("lists blocks in order with their delta kinds and character counts", () => {
    const lines = anthropicTimeline(parseSse(Buffer.from(anthropicStream)));
    const blocks = lines.filter((l) => /#\d /.test(l));
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toContain("#0 thinking: thinking_delta×2 12 chars, signature_delta×1 3 chars");
    expect(blocks[0]).toContain('"Let me look."');
    expect(blocks[1]).toContain("#1 text: text_delta×1 11 chars");
    expect(blocks[2]).toContain("#2 tool_use read_file: input_json_delta×2 15 chars");
    expect(lines[0]).toContain("message_start model=qwen input_tokens=12");
    expect(lines.some((l) => l.includes("stop_reason=tool_use output_tokens=30"))).toBe(true);
    expect(lines.at(-1)).toBe("(1 ping)");
  });

  it("still shows a block the stream never closed", () => {
    const cut = anthropicStream.slice(0, anthropicStream.indexOf("event: content_block_stop"));
    const lines = anthropicTimeline(parseSse(Buffer.from(cut)));
    expect(lines.some((l) => l.includes("#0 thinking") && l.includes("(no stop)"))).toBe(true);
  });
});

describe("wire:show OpenAI timeline", () => {
  it("groups consecutive deltas of one kind into runs, in arrival order", () => {
    const lines = openaiTimeline(parseSse(Buffer.from(openaiStream)));
    // Without a clock the times print as "?"; keep what follows them.
    const kinds = lines.map((l) => l.slice(l.search(/[a-z]{3,}/i)));
    expect(kinds[0]).toMatch(/^reasoning_content: 2 chunks, 12 chars/);
    expect(kinds[1]).toMatch(/^content: 1 chunk, 8 chars/);
    expect(kinds[2]).toMatch(/^tool_calls\[0\] read_file: 2 chunks, 15 chars/);
    expect(kinds[3]).toMatch(/^tool_calls\[1\] grep: 1 chunk, 2 chars/);
    expect(lines.some((l) => l.includes("finish_reason=tool_calls"))).toBe(true);
    expect(lines.at(-1)).toContain("[DONE]");
  });
});

describe("wire:show request", () => {
  it("shows each message's blocks and flags thinking sent back", () => {
    const anthropic = historyShape({
      system: "be brief",
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "x" }, { type: "tool_use", name: "grep" }] },
        { role: "user", content: [{ type: "tool_result" }, { type: "tool_result" }] },
      ],
    });
    expect(anthropic).toEqual([
      "system: text(8)",
      "#0 user: text(2)",
      "#1 assistant: THINKING(3), text, tool_use grep",
      "#2 user: tool_result×2",
      "thinking sent back: yes, in message #1",
    ]);
    const openai = historyShape({
      messages: [
        { role: "assistant", content: "", tool_calls: [{ function: { name: "grep" } }] },
        { role: "tool", tool_call_id: "c1", content: "found" },
      ],
    });
    expect(openai).toEqual(["#0 assistant: tool_call grep", "#1 tool: for c1, text(5)", "thinking sent back: no"]);
  });

  it("prints a saved exchange from its files, with the thinking fields sent", () => {
    const folder = mkdtempSync(join(tmpdir(), "wire-show-"));
    const body = JSON.stringify({ model: "qwen", stream: true, thinking: { type: "enabled" }, chat_template_kwargs: { enable_thinking: true }, tools: [{}], messages: [{ role: "user", content: "hi" }] });
    writeFileSync(join(folder, "001.req.json"), JSON.stringify({ time: "t", method: "POST", path: "/v1/messages", headers: {}, body, bodyEncoding: "utf8" }));
    writeFileSync(join(folder, "001.req.body"), body);
    writeFileSync(join(folder, "001.res.meta.json"), JSON.stringify({ status: 200, headers: { "content-type": "text/event-stream" } }));
    writeFileSync(join(folder, "001.res.raw"), anthropicStream);
    writeFileSync(join(folder, "001.res.chunks.jsonl"), `${JSON.stringify({ ms: 40, bytes: Buffer.byteLength(anthropicStream) })}\n`);
    const text = showCapture(folder, "1");
    expect(text).toContain("POST /v1/messages  → 200");
    expect(text).toContain("model: qwen  stream: true");
    expect(text).toContain('thinking fields: {"thinking":{"type":"enabled"},"chat_template_kwargs":{"enable_thinking":true}}');
    expect(text).toContain("response (Anthropic stream):");
    expect(text).toMatch(/40ms–40ms\s+#0 thinking/);
    expect(showCapture(folder, "2")).toContain("No exchange 2");
  });
});
