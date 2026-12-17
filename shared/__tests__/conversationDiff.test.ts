import { describe, expect, it } from "vitest";
import { completionsReplyView, messagesReplyView } from "../connections/replyView";
import { completionsRequestView, messagesRequestView } from "../connections/requestView";
import { EMPTY_REPLY_NOTE, NO_REPLY_NOTE, compareConversations } from "../lib/conversationDiff";

// Fixed examples of two turns of one chat, read through the wires' own view
// readers the way the viewer reads recordings: the previous request, the reply
// the server streamed back, and the new request. What the server had is the
// previous request plus that reply; the comparison names where the new
// request first stops repeating it.

const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
const delta = (d: unknown) => ev({ model: "qwen", choices: [{ index: 0, delta: d }] });

// A llama.cpp Chat Completions reply: thinking, then a tool call whose
// arguments arrive in two fragments.
const thinking = "The user wants notes.md. I should read the file first, then summarize it for them.";
const llamaReply = completionsReplyView([
  { t: 10, text: delta({ reasoning_content: thinking.slice(0, 30) }) },
  { t: 20, text: delta({ reasoning_content: thinking.slice(30) }) },
  { t: 30, text: delta({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"notes.md",' } }] }) },
  { t: 40, text: delta({ tool_calls: [{ index: 0, function: { arguments: '"limit":20}' } }] }) },
  { t: 50, text: ev({ model: "qwen", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }) + "data: [DONE]\n\n" },
])!;

const tools = [
  { type: "function", function: { name: "read_file", description: "Read a file.", parameters: { type: "object", properties: { path: { type: "string" } } } } },
  { type: "function", function: { name: "write_file", description: "Write a file.", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } } } } },
];
const system = { role: "system", content: "You are wicho." };
const question = { role: "user", content: "What is in notes.md?" };
const body = (messages: unknown[], over: Record<string, unknown> = {}) =>
  completionsRequestView({ model: "qwen", stream: true, temperature: 0.6, tools, messages: [system, ...messages], ...over });

// The assistant message wicho sends back for the reply above.
const sentBack = (over: { reasoning?: string; args?: string } = {}) => ({
  role: "assistant",
  content: "",
  reasoning_content: over.reasoning ?? thinking,
  tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: over.args ?? '{"path":"notes.md","limit":20}' } }],
});
const result = { role: "tool", tool_call_id: "c1", content: "# Notes\n- buy milk" };

const previous = body([question]);

describe("comparing a new request with what the server had", () => {
  it("a clean continuation: all matched, the new turn starts after the reply", () => {
    const current = body([question, sentBack(), result]);
    const c = compareConversations(previous, llamaReply, current);
    expect(c.difference).toBeNull();
    // Message 1 is the question, message 2 the reply the server wrote.
    expect(c.serverMessages).toBe(2);
    expect(c.newTurnAt).toBe(3);
    expect(c.summary).toBe("all matched; the new turn starts at message 3");
    expect(c.params).toEqual([]);
    expect(c.notes).toEqual([]);
  });

  it("thinking cut mid-way: names the sent-back thinking and where it was cut", () => {
    const cut = thinking.slice(0, 40);
    const c = compareConversations(previous, llamaReply, body([question, sentBack({ reasoning: cut }), result]));
    expect(c.difference?.section).toBe("messages");
    expect(c.difference?.message).toBe(2);
    expect(c.summary).toBe(`message 2 (assistant) · sent-back thinking · cut after character 40 of ${thinking.length}`);
    expect(c.difference?.previousAfter.startsWith(thinking.slice(40, 50))).toBe(true);
    expect(c.difference?.currentAfter).toBe("");
    expect(c.newTurnAt).toBeNull();
  });

  it("thinking changed mid-way: the first differing character, with text on each side", () => {
    const changed = thinking.replace("read the file first", "read the file quickly");
    const at = thinking.indexOf("first");
    const c = compareConversations(previous, llamaReply, body([question, sentBack({ reasoning: changed }), result]));
    expect(c.summary).toBe(`message 2 (assistant) · sent-back thinking · character ${at + 1} of ${thinking.length}`);
    expect(c.difference?.character).toBe(at + 1);
    expect(c.difference?.previousLength).toBe(thinking.length);
    expect(c.difference?.currentLength).toBe(changed.length);
    expect(c.difference?.previousBefore.endsWith("read the file ")).toBe(true);
    expect(c.difference?.previousAfter.startsWith("first")).toBe(true);
    expect(c.difference?.currentAfter.startsWith("quickly")).toBe(true);
  });

  it("tool call arguments reformatted (keys reordered): names the call's arguments", () => {
    const c = compareConversations(previous, llamaReply, body([question, sentBack({ args: '{"limit":20,"path":"notes.md"}' }), result]));
    expect(c.difference?.message).toBe(2);
    expect(c.summary).toMatch(/^message 2 \(assistant\) · tool call read_file arguments · character \d+ of \d+$/);
    // Both sides share the key's opening quote; they diverge on its name.
    expect(c.difference?.previousBefore.endsWith('{\n  "')).toBe(true);
    expect(c.difference?.previousAfter.startsWith('path"')).toBe(true);
    expect(c.difference?.currentAfter.startsWith('limit"')).toBe(true);
  });

  it("tool call arguments differing only in JSON spacing match: the views pretty-print both", () => {
    const c = compareConversations(previous, llamaReply, body([question, sentBack({ args: '{ "path": "notes.md", "limit": 20 }' }), result]));
    expect(c.difference).toBeNull();
  });

  it("system prompt changed: the difference is in the system prompt, before any message", () => {
    const current = body([question, sentBack(), result]);
    current.system = [{ kind: "text", text: "You are a pirate." }];
    const c = compareConversations(previous, llamaReply, current);
    expect(c.difference?.section).toBe("system");
    expect(c.summary).toBe("system prompt · character 9 of 14");
    expect(c.difference?.previousAfter.startsWith("wicho.")).toBe(true);
    expect(c.difference?.currentAfter.startsWith("a pirate.")).toBe(true);
  });

  it("system prompt changed on the Messages wire too", () => {
    const req = (text: string, messages: unknown[]) => messagesRequestView({ model: "claude-x", system: [{ type: "text", text }], messages });
    const reply = messagesReplyView([
      { t: 1, text: ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) },
      { t: 2, text: ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello." } }) },
    ]);
    const before = req("You are wicho.", [{ role: "user", content: "hi" }]);
    const clean = compareConversations(before, reply, req("You are wicho.", [{ role: "user", content: "hi" }, { role: "assistant", content: "Hello." }, { role: "user", content: "bye" }]));
    expect(clean.summary).toBe("all matched; the new turn starts at message 3");
    const changed = compareConversations(before, reply, req("You are wicho!", [{ role: "user", content: "hi" }, { role: "assistant", content: "Hello." }]));
    expect(changed.summary).toBe("system prompt · character 14 of 14");
  });

  it("a tool removed: names the tools and which one went", () => {
    const current = body([question, sentBack(), result], { tools: [tools[0]] });
    const c = compareConversations(previous, llamaReply, current);
    expect(c.difference?.section).toBe("tools");
    expect(c.summary).toBe("tools · 2 before, 1 now (removed: write_file)");
    expect(c.difference?.previousAfter).toBe("write_file");
  });

  it("a tool's schema changed: names the tool and its schema", () => {
    const changedTools = [tools[0], { type: "function", function: { ...tools[1].function, parameters: { type: "object" } } }];
    const c = compareConversations(previous, llamaReply, body([question, sentBack(), result], { tools: changedTools }));
    expect(c.summary).toMatch(/^tools · write_file schema · /);
  });

  it("no reply recorded: compares with the previous request alone and says so", () => {
    const c = compareConversations(previous, null, body([question, sentBack(), result]));
    expect(c.difference).toBeNull();
    expect(c.serverMessages).toBe(1);
    expect(c.summary).toBe("all matched; the new turn starts at message 2");
    expect(c.notes).toEqual([NO_REPLY_NOTE]);
  });

  it("a reply with no parts adds no message and says so", () => {
    const c = compareConversations(previous, { ...llamaReply, parts: [] }, body([question]));
    expect(c.notes).toEqual([EMPTY_REPLY_NOTE]);
    expect(c.summary).toBe("all matched; the new request adds nothing after message 1");
  });

  it("the new request drops the reply: the reply's message is missing", () => {
    const c = compareConversations(previous, llamaReply, body([question]));
    expect(c.summary).toBe("message 2 (assistant) · missing from the new request");
    expect(c.difference?.previousAfter.startsWith("sent-back thinking: The user wants")).toBe(true);
  });

  it("the reply's part missing from what was sent back", () => {
    const noThinking = { role: "assistant", content: "", tool_calls: sentBack().tool_calls };
    const c = compareConversations(previous, llamaReply, body([question, noThinking, result]));
    expect(c.summary).toBe("message 2 (assistant) · part 1: sent-back thinking before, tool call read_file now");
  });

  it("parameters that differ are listed apart and are not the first difference", () => {
    const current = body([question, sentBack(), result], { temperature: 0.7, max_tokens: 100 });
    const c = compareConversations(previous, llamaReply, current);
    expect(c.difference).toBeNull();
    expect(c.params).toEqual([
      { name: "temperature", previous: "0.6", current: "0.7" },
      { name: "max_tokens", previous: null, current: "100" },
    ]);
  });
});
