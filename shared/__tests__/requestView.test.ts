import { describe, expect, it } from "vitest";
import { completionsRequestView, messagesRequestView, requestViewForPath } from "../connections/requestView";

// The wire recordings viewer draws one shape for every request; each wire's
// reader fills it from its own body, so the page never reads a vendor field.

describe("request readers for the wire viewer", () => {
  it("reads a Messages body: model, params, system, tools and every message part in order", () => {
    const view = messagesRequestView({
      model: "claude-x",
      max_tokens: 32768,
      stream: true,
      system: [{ type: "text", text: "You are wicho.", cache_control: { type: "ephemeral" } }],
      thinking: { type: "enabled", budget_tokens: 1024 },
      tools: [{ name: "read_file", description: "Read a file", input_schema: { type: "object" } }],
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Let me look.", signature: "sig" },
            { type: "redacted_thinking", data: "xx" },
            { type: "text", text: "Looking." },
            { type: "tool_use", id: "t1", name: "read_file", input: { path: "a" } },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "body" }, { type: "image", source: { media_type: "image/png" } }] },
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } },
            { type: "mystery", x: 1 },
          ],
        },
      ],
    });
    expect(view.wire).toBe("Messages");
    expect(view.model).toBe("claude-x");
    expect(view.params).toEqual([
      { name: "max_tokens", value: "32768" },
      { name: "stream", value: "true" },
      { name: "thinking", value: '{"type":"enabled","budget_tokens":1024}' },
    ]);
    expect(view.system).toEqual([{ kind: "text", text: "You are wicho.", cached: true }]);
    expect(view.tools).toEqual([{ name: "read_file", description: "Read a file", schema: '{\n  "type": "object"\n}' }]);
    expect(view.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(view.messages[0].parts).toEqual([{ kind: "text", text: "hi" }]);
    expect(view.messages[1].parts).toEqual([
      { kind: "thinking", text: "Let me look.", signed: true },
      { kind: "redactedThinking" },
      { kind: "text", text: "Looking." },
      { kind: "toolCall", id: "t1", name: "read_file", input: '{\n  "path": "a"\n}' },
    ]);
    const [result, image, other] = view.messages[2].parts;
    expect(result).toEqual({ kind: "toolResult", id: "t1", text: "body", isError: false, images: 1 });
    expect(image).toEqual({ kind: "image", mediaType: "image/jpeg" });
    expect(other).toMatchObject({ kind: "other", type: "mystery" });
  });

  it("reads a Chat Completions body: leading system messages, reasoning_content sent back, tool calls and results", () => {
    const view = completionsRequestView({
      model: "qwen",
      stream: true,
      chat_template_kwargs: { enable_thinking: true },
      tools: [{ type: "function", function: { name: "ls", description: "List", parameters: { type: "object" } } }],
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] },
        {
          role: "assistant",
          content: "",
          reasoning_content: "I should list.",
          tool_calls: [{ id: "c1", type: "function", function: { name: "ls", arguments: '{"path":"."}' } }],
        },
        { role: "tool", tool_call_id: "c1", content: "a\nb" },
        { role: "assistant", content: "Done", tool_calls: [{ id: "c2", function: { name: "ls", arguments: "not json" } }] },
      ],
    });
    expect(view.wire).toBe("Chat Completions");
    expect(view.model).toBe("qwen");
    expect(view.params.map((p) => p.name)).toEqual(["stream", "chat_template_kwargs"]);
    expect(view.system).toEqual([{ kind: "text", text: "Be brief." }]);
    expect(view.tools).toEqual([{ name: "ls", description: "List", schema: '{\n  "type": "object"\n}' }]);
    expect(view.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(view.messages[0].parts).toEqual([
      { kind: "text", text: "look" },
      { kind: "image", mediaType: "image/png" },
    ]);
    expect(view.messages[1].parts).toEqual([
      { kind: "thinking", text: "I should list.", signed: false },
      { kind: "toolCall", id: "c1", name: "ls", input: '{\n  "path": "."\n}' },
    ]);
    expect(view.messages[2].parts).toEqual([{ kind: "toolResult", id: "c1", text: "a\nb", isError: false, images: 0 }]);
    expect(view.messages[3].parts[1]).toEqual({ kind: "toolCall", id: "c2", name: "ls", input: "not json" });
  });

  it("never throws on a body that isn't the wire's shape", () => {
    for (const body of [null, 3, "x", [], { messages: "no" }, { messages: [null, 4] }]) {
      expect(() => messagesRequestView(body)).not.toThrow();
      expect(() => completionsRequestView(body)).not.toThrow();
    }
  });

  it("picks the reader by the same paths the stream taps know", () => {
    expect(requestViewForPath("/v1/messages")).toBe(messagesRequestView);
    expect(requestViewForPath("/v1/chat/completions")).toBe(completionsRequestView);
    expect(requestViewForPath("/v1/messages/count_tokens")).toBeUndefined();
  });
});
