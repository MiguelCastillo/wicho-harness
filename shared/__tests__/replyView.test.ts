import { describe, expect, it } from "vitest";
import { completionsReplyView, messagesReplyView, replyChunks, replyViewForPath } from "../connections/replyView";

// The wire recordings viewer draws one shape for every reply; each wire's
// reader fills it from its own stream, so the page never reads a vendor field.
// These build the streams the way the servers send them: "data:" lines, split
// across chunks at awkward places, each chunk with the ms it arrived at.

const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
const chunk = (t: number | null, text: string) => ({ t, text });

describe("reply readers for the wire viewer", () => {
  it("reads a Messages stream: thinking, text and a tool call in arrival order, with times", () => {
    // One event split across two chunks, to prove the line buffering works.
    const chunks = [
      chunk(10, ev({ type: "message_start", message: { model: "claude-x", usage: { input_tokens: 5 } } })),
      chunk(20, ev({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } })),
      chunk(30, ev({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Ponder" } })),
      chunk(40, ev({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-" } })),
      chunk(50, ev({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "more" } }) + ev({ type: "content_block_stop", index: 0 })),
      chunk(60, ev({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } })),
      chunk(70, 'data: {"type":"content_block_delta","index":1,"del'),
      chunk(80, 'ta":{"type":"text_delta","text":"Looking."}}\n\n'),
      chunk(90, ev({ type: "content_block_stop", index: 1 })),
      chunk(100, ev({ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "t1", name: "read_file", input: {} } })),
      chunk(110, ev({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"pa' } })),
      chunk(120, ev({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: 'th":"a"}' } })),
      chunk(130, ev({ type: "content_block_stop", index: 2 })),
      chunk(140, ev({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 9 } })),
      chunk(150, "data: [DONE]\n\n"),
    ];
    const view = messagesReplyView(chunks)!;
    expect(view.wire).toBe("Messages");
    expect(view.streamed).toBe(true);
    expect(view.model).toBe("claude-x");
    expect(view.stopReason).toBe("tool_use");
    expect(view.parts.map((p) => p.kind)).toEqual(["thinking", "text", "toolCall"]);
    const [thinking, text, call] = view.parts;
    expect(thinking.text).toBe("Ponder");
    expect(thinking.signed).toBe(true);
    expect(thinking.firstAtMs).toBe(20);
    expect(thinking.lastAtMs).toBe(30);
    expect(thinking.deltas).toBe(1);
    expect(text.text).toBe("Looking.");
    expect(text.firstAtMs).toBe(60);
    expect(text.lastAtMs).toBe(80);
    expect(call.name).toBe("read_file");
    expect(call.id).toBe("t1");
    expect(call.text).toBe('{\n  "path": "a"\n}');
    expect(call.deltas).toBe(2);
    expect(view.firstByteMs).toBe(10);
    expect(view.firstTokenMs).toBe(30);
    expect(view.lastEventMs).toBe(140);
    expect(view.unparsedLines).toBe(0);
    expect(view.streamError).toBeNull();
  });

  it("counts a line that didn't parse and keeps an error event inside the stream", () => {
    const view = messagesReplyView([
      chunk(10, "data: {oops\n\n"),
      chunk(20, ev({ type: "error", error: { type: "overloaded_error", message: " overloaded" } })),
    ])!;
    expect(view.unparsedLines).toBe(1);
    expect(view.streamError).toEqual({ type: "overloaded_error", message: " overloaded" });
    expect(view.parts).toEqual([]);
  });

  it("reads a Chat Completions stream: reasoning, text and tool calls in order, with llama.cpp timings", () => {
    const view = completionsReplyView([
      chunk(5, ev({ model: "qwen", choices: [{ delta: { reasoning_content: "Hmm", }, finish_reason: null }] })),
      chunk(15, ev({ choices: [{ delta: { reasoning_content: "…more" } }] })),
      chunk(25, ev({ choices: [{ delta: { content: "Hello" } }] })),
      chunk(35, ev({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "re", arguments: '{"q"' } }] } }] })),
      chunk(45, ev({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "ad_file", arguments: ':"a"}' } }] } }] })),
      chunk(55, ev({ choices: [{ delta: {}, finish_reason: "tool_calls" }], timings: { prompt_n: 12, predicted_n: 7, cache_n: 3, predicted_per_second: 9.5 } })),
      chunk(65, "data: [DONE]\n\n"),
    ])!;
    expect(view.wire).toBe("Chat Completions");
    expect(view.model).toBe("qwen");
    expect(view.stopReason).toBe("tool_calls");
    expect(view.parts.map((p) => p.kind)).toEqual(["thinking", "text", "toolCall"]);
    const [reasoning, text, call] = view.parts;
    expect(reasoning.text).toBe("Hmm…more");
    expect(reasoning.deltas).toBe(2);
    expect(reasoning.firstAtMs).toBe(5);
    expect(reasoning.lastAtMs).toBe(15);
    expect(text.text).toBe("Hello");
    expect(call.id).toBe("c1");
    expect(call.name).toBe("read_file");
    expect(call.text).toBe('{\n  "q": "a"\n}');
    expect(view.timings).toEqual({ prompt_n: 12, predicted_n: 7, cache_n: 3, predicted_per_second: 9.5 });
    expect(view.firstTokenMs).toBe(5);
    expect(view.unparsedLines).toBe(0);
  });

  it("reads a body that wasn't streamed: a Messages reply, an error object, or nothing a wire knows", () => {
    const reply = messagesReplyView([chunk(null, JSON.stringify({ model: "claude-x", stop_reason: "end_turn", content: [{ type: "thinking", thinking: "T", signature: "s" }, { type: "text", text: "Hi" }, { type: "tool_use", id: "t", name: "n", input: { a: 1 } }] }))])!;
    expect(reply.streamed).toBe(false);
    expect(reply.stopReason).toBe("end_turn");
    expect(reply.parts.map((p) => [p.kind, p.text])).toEqual([
      ["thinking", "T"],
      ["text", "Hi"],
      ["toolCall", '{\n  "a": 1\n}'],
    ]);
    expect(reply.parts[0].signed).toBe(true);
    expect(reply.parts[0].firstAtMs).toBeNull();

    const err = completionsReplyView([chunk(null, JSON.stringify({ error: { message: "bad key", type: "authentication_error" } }))])!;
    expect(err.streamError).toEqual({ type: "authentication_error", message: "bad key" });
    expect(err.parts).toEqual([]);

    expect(messagesReplyView([chunk(null, "not json at all")])).toBeNull();
  });

  it("picks a reader by path, and nothing for a path no wire reads", () => {
    expect(replyViewForPath("/v1/messages")).toBe(messagesReplyView);
    expect(replyViewForPath("/v1/chat/completions")).toBe(completionsReplyView);
    expect(replyViewForPath("/v1/other")).toBeUndefined();
  });

  it("splits recorded bytes into chunks with their times, keeping a split character whole", () => {
    // "…" is three bytes; send it split across two chunks.
    const text = 'data: {"a":"…"}\n\n';
    const bytes = Buffer.from(text, "utf8");
    const base64 = bytes.toString("base64");
    const chunks = replyChunks(base64, [
      { t: 1, offset: 0, bytes: 12 },
      { t: 2, offset: 12, bytes: bytes.length - 12 },
    ]);
    expect(chunks.map((c) => c.t)).toEqual([1, 2]);
    expect(chunks.map((c) => c.text).join("")).toBe(text);
    // Bytes past the recorded chunks arrive with no time.
    const rest = replyChunks(base64, [{ t: 1, offset: 0, bytes: 5 }]);
    expect(rest.map((c) => c.t)).toEqual([1, null]);
    expect(rest.map((c) => c.text).join("")).toBe(text);
  });
});