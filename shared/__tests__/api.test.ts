import { NARRATION_SIGNATURE, THINKING_SIGNATURE } from "./realSignatures";
import { afterEach, describe, it, expect, vi } from "vitest";
import { modelAnswer } from "./capabilityFixtures";
import { MAY_HAVE_RUN_CALL } from "../harness/index";
import { forgetCapabilities, readUsage, streamChat, toMessages } from "../api";
import { connection } from "../connections/index";
import { toWire } from "../connections/wires/completions";
import { MAX_TOKENS } from "../connections/wires/messages";
import type { Effort, ChatMessage, ImageRef, StreamDelta, ToolCall } from "../types/index";

// ── helpers ──────────────────────────────────────────────────────────────────

function tc(name: string, args: object, id = "call_x"): ToolCall {
  return { name, arguments: JSON.stringify(args), id };
}

// ── toMessages: empty ────────────────────────────────────────────────────────

describe("toMessages", () => {
  it("returns empty messages and no system for an empty history", () => {
    const result = toMessages([]);
    expect(result.system).toBeUndefined();
    expect(result.messages).toEqual([]);
  });

  // ── system prompt ──────────────────────────────────────────────────────────

  it("collects system messages into a single system string", () => {
    const history: ChatMessage[] = [
      { role: "system", content: "You are helpful." },
    ];
    const result = toMessages(history);
    expect(result.system).toBe("You are helpful.");
    expect(result.messages).toEqual([]);
  });

  it("joins multiple system messages with double newlines", () => {
    const history: ChatMessage[] = [
      { role: "system", content: "Be concise." },
      { role: "system", content: "No pleasantries." },
    ];
    const result = toMessages(history);
    expect(result.system).toBe("Be concise.\n\nNo pleasantries.");
  });

  // ── user messages ──────────────────────────────────────────────────────────

  it("converts a user message to a text block", () => {
    const history: ChatMessage[] = [{ role: "user", content: "Hello" }];
    const result = toMessages(history);
    expect(result.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Hello" }] },
    ]);
  });

  it("does not send the response a user message replies to", () => {
    const plain: ChatMessage[] = [
      { role: "assistant", content: "Use a map." },
      { role: "user", content: "Why a map?" },
    ];
    const replying: ChatMessage[] = [
      plain[0],
      { role: "user", content: "Why a map?", replyTo: { text: "Use a map, not a list, for lookups." } },
    ];
    const result = toMessages(replying);
    expect(result).toEqual(toMessages(plain));
    expect(JSON.stringify(result)).not.toContain("not a list");
  });

  it("appends update and note to user text", () => {
    const history: ChatMessage[] = [
      {
        role: "user",
        content: "Fix the bug",
        update: "Chat update: tests pass",
        note: "Planning note",
      },
    ];
    const result = toMessages(history);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].type).toBe("text");
    expect(blocks[0].text).toBe("Fix the bug\n\nChat update: tests pass\n\nPlanning note");
  });

  // ── assistant messages ─────────────────────────────────────────────────────

  it("converts an assistant message with content to a text block", () => {
    const history: ChatMessage[] = [{ role: "assistant", content: "Sure thing" }];
    const result = toMessages(history);
    expect(result.messages).toEqual([
      { role: "assistant", content: [{ type: "text", text: "Sure thing" }] },
    ]);
  });

  it("sends a reply's kept blocks back as they were", () => {
    const kept = [
      { type: "thinking" as const, thinking: "Let me think...", signature: "sig1" },
      { type: "text" as const, text: "Answer" },
      { type: "thinking" as const, thinking: "And more.", signature: "sig2" },
    ];
    const history: ChatMessage[] = [{ role: "assistant", content: "Answer", reasoning: "Let me think...And more.", blocks: kept }];
    expect(toMessages(history).messages).toEqual([{ role: "assistant", content: kept }]);
  });

  // Anthropic's thinking docs: thinking and redacted_thinking blocks go back
  // complete, unmodified and in order. The shown content is not what is sent.
  it("sends thinking, redacted thinking and tool calls exactly as saved, with no text added", () => {
    const kept = [
      { type: "thinking" as const, thinking: "Plan the read.", signature: "sig1" },
      { type: "redacted_thinking" as const, data: "opaque-data" },
      { type: "thinking" as const, thinking: "Reading the file now.", signature: "sig2" },
      { type: "tool_use" as const, id: "call_x", name: "read_file", input: { path: "a.txt" } },
    ];
    const history: ChatMessage[] = [{
      role: "assistant",
      content: "Reading the file now.",
      reasoning: "Plan the read.",
      toolCalls: [tc("read_file", { path: "b.txt" })],
      blocks: kept,
    }];
    const sent = toMessages(history).messages;
    expect(sent).toEqual([{ role: "assistant", content: kept }]);
    expect((sent[0].content as any[]).map((b) => b.type)).toEqual(["thinking", "redacted_thinking", "thinking", "tool_use"]);
    expect(JSON.stringify(sent)).not.toContain("b.txt");
  });

  // A reply whose shown text came from a note: the model gets what the user
  // saw, marked as such, in front of its own blocks. The mark is Claude's
  // (connection.shownTextMark), so shared code never writes the wording.
  it("puts the shown note text in front of the blocks, marked, when the reply was a note", () => {
    const kept = [
      { type: "thinking" as const, thinking: "Plan.", signature: THINKING_SIGNATURE },
      { type: "tool_use" as const, id: "call_x", name: "read_file", input: { path: "a.txt" } },
    ];
    const history: ChatMessage[] = [{
      role: "assistant",
      content: "Reading the file now.",
      fromNote: true,
      blocks: kept,
      toolCalls: [tc("read_file", { path: "a.txt" })],
    }];
    const sent = toMessages(history, undefined, "anthropic").messages;
    const blocks = sent[0].content as any[];
    expect(blocks.map((b) => b.type)).toEqual(["text", "thinking", "tool_use"]);
    expect(blocks[0].text).toBe(`${connection("anthropic").shownTextMark}\n\nReading the file now.`);
    // The saved blocks are sent as they were, unaltered.
    expect(blocks.slice(1)).toEqual(kept);
  });

  it("leaves a reply alone when its shown text was a text block of its own", () => {
    const kept = [
      { type: "thinking" as const, thinking: "Plan.", signature: THINKING_SIGNATURE },
      { type: "text" as const, text: "Reading the file now." },
    ];
    const history: ChatMessage[] = [{ role: "assistant", content: "Reading the file now.", blocks: kept }];
    expect(toMessages(history, undefined, "anthropic").messages).toEqual([{ role: "assistant", content: kept }]);
  });

  it("adds nothing without the connection the request goes to, or for a connection with no mark", () => {
    const kept = [{ type: "thinking" as const, thinking: "Plan.", signature: THINKING_SIGNATURE }];
    const history: ChatMessage[] = [{ role: "assistant", content: "Shown.", fromNote: true, blocks: kept }];
    expect(toMessages(history).messages).toEqual([{ role: "assistant", content: kept }]);
    expect(toMessages(history, undefined, "llama").messages).toEqual([{ role: "assistant", content: kept }]);
  });

  it("does not let later changes to the message's saved blocks reach a request already built", () => {
    const kept: any[] = [
      { type: "thinking", thinking: "Plan.", signature: "sig1" },
      { type: "tool_use", id: "call_x", name: "read_file", input: { path: "a.txt" } },
    ];
    const sent = toMessages([{ role: "assistant", content: "", blocks: kept }]).messages;
    kept.push({ type: "text", text: "late" });
    expect((sent[0].content as any[]).map((b) => b.type)).toEqual(["thinking", "tool_use"]);
  });

  it("sends a reply without saved blocks as its text then its tool calls", () => {
    const history: ChatMessage[] = [
      { role: "assistant", content: "Reading it.", reasoning: "Plan.", toolCalls: [tc("read_file", { path: "a.txt" })] },
    ];
    expect(toMessages(history).messages).toEqual([{
      role: "assistant",
      content: [
        { type: "text", text: "Reading it." },
        { type: "tool_use", id: "call_x", name: "read_file", input: { path: "a.txt" } },
      ],
    }]);
  });

  it("leaves thinking out when no blocks were kept", () => {
    const history: ChatMessage[] = [
      { role: "assistant", content: "Answer", reasoning: "Let me think..." },
    ];
    const result = toMessages(history);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].type).toBe("text");
    expect(blocks[0].text).toBe("Answer");
    expect(blocks.length).toBe(1);
  });

  it("adds tool_use blocks for tool calls", () => {
    const history: ChatMessage[] = [
      {
        role: "assistant",
        content: "",
        toolCalls: [tc("read_file", { path: "a.txt" })],
      },
    ];
    const result = toMessages(history);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].type).toBe("tool_use");
    expect(blocks[0].id).toBe("call_x");
    expect(blocks[0].name).toBe("read_file");
    expect(blocks[0].input).toEqual({ path: "a.txt" });
  });

  it("handles broken JSON in tool arguments", () => {
    const history: ChatMessage[] = [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ name: "read_file", arguments: "not json", id: "call_y" }],
      },
    ];
    const result = toMessages(history);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].input).toEqual({ input: "not json" });
  });

  it("handles empty arguments as {}", () => {
    const history: ChatMessage[] = [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ name: "read_file", arguments: "", id: "call_z" }],
      },
    ];
    const result = toMessages(history);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].input).toEqual({});
  });

  it("puts the text before the tool calls", () => {
    const history: ChatMessage[] = [
      { role: "assistant", content: "Done", reasoning: "Thinking", toolCalls: [tc("read_file", { path: "a.txt" })] },
    ];
    const blocks = toMessages(history).messages[0].content as any[];
    expect(blocks.map((b) => b.type)).toEqual(["text", "tool_use"]);
  });

  // ── tool messages ──────────────────────────────────────────────────────────

  it("converts a tool result to a tool_result block", () => {
    const history: ChatMessage[] = [
      {
        role: "tool",
        content: "file contents",
        toolCallId: "call_x",
      },
    ];
    const result = toMessages(history);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].type).toBe("tool_result");
    expect(blocks[0].tool_use_id).toBe("call_x");
    expect(blocks[0].content).toBe("file contents");
  });

  // ── turn alternation ───────────────────────────────────────────────────────

  it("keeps assistant blocks in one message, tool results in the next user message", () => {
    const history: ChatMessage[] = [
      { role: "assistant", content: "Let me check", toolCalls: [tc("read_file", { path: "a.txt" })] },
      { role: "tool", content: "file contents", toolCallId: "call_x" },
    ];
    const result = toMessages(history);
    expect(result.messages.length).toBe(2);
    expect(result.messages[0].role).toBe("assistant");
    expect(result.messages[1].role).toBe("user");
  });

  it("appends to an existing assistant message when consecutive", () => {
    const history: ChatMessage[] = [
      { role: "assistant", content: "First" },
      { role: "assistant", content: "Second" },
    ];
    const result = toMessages(history);
    expect(result.messages.length).toBe(1);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].text).toBe("First");
    expect(blocks[1].text).toBe("Second");
  });

  it("appends to an existing user message when consecutive", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "First" },
      { role: "user", content: "Second" },
    ];
    const result = toMessages(history);
    expect(result.messages.length).toBe(1);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].text).toBe("First");
    expect(blocks[1].text).toBe("Second");
  });

  // ── full conversation ──────────────────────────────────────────────────────

  it("handles a complete conversation with system, user, assistant, tool", () => {
    const history: ChatMessage[] = [
      { role: "system", content: "You are a coding assistant." },
      { role: "user", content: "Read a.txt" },
      {
        role: "assistant",
        content: "",
        reasoning: "I'll read the file.",
        toolCalls: [tc("read_file", { path: "a.txt" })],
      },
      { role: "tool", content: "file contents here", toolCallId: "call_x" },
      { role: "assistant", content: "The file says hello." },
    ];
    const result = toMessages(history);
    expect(result.system).toBe("You are a coding assistant.");
    expect(result.messages.length).toBe(4);
    // 1: user
    // 2: assistant (thinking + tool_use)
    // 3: user (tool_result)
    // 4: assistant (text)
    expect(result.messages[0].role).toBe("user");
    expect(result.messages[1].role).toBe("assistant");
    expect(result.messages[2].role).toBe("user");
    expect(result.messages[3].role).toBe("assistant");
  });

  // ── edge cases ─────────────────────────────────────────────────────────────

  it("skips empty assistant content blocks", () => {
    const history: ChatMessage[] = [{ role: "assistant", content: "" }];
    const result = toMessages(history);
    expect(result.messages).toEqual([]);
  });

  it("skips empty user content blocks", () => {
    const history: ChatMessage[] = [{ role: "user", content: "" }];
    const result = toMessages(history);
    expect(result.messages).toEqual([]);
  });

  it("skips user message when content, update, and note are all empty", () => {
    const history: ChatMessage[] = [{ role: "user", content: "", update: "", note: "" }];
    const result = toMessages(history);
    expect(result.messages).toEqual([]);
  });

  it("skips an assistant message that has only reasoning and no kept blocks", () => {
    const history: ChatMessage[] = [{ role: "assistant", content: "", reasoning: "thinking" }];
    const result = toMessages(history);
    expect(result.messages).toEqual([]);
  });

  // ── tool_use with complex input ────────────────────────────────────────────

  it("parses nested JSON in tool arguments", () => {
    const history: ChatMessage[] = [
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            name: "create_plan",
            arguments: JSON.stringify({ steps: [{ text: "Do thing", status: "pending" }] }),
            id: "call_nested",
          },
        ],
      },
    ];
    const result = toMessages(history);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].input).toEqual({
      steps: [{ text: "Do thing", status: "pending" }],
    });
  });
});

// ── parseInput (internal helper) via toMessages ──────────────────────────────

describe("parseInput behavior via toMessages", () => {
  it("treats a JSON array as { input: <raw string> }", () => {
    const history: ChatMessage[] = [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ name: "tool", arguments: "[1, 2]", id: "c1" }],
      },
    ];
    const result = toMessages(history);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].input).toEqual({ input: "[1, 2]" });
  });

  it("treats a JSON string as { input: <raw string> }", () => {
    const history: ChatMessage[] = [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ name: "tool", arguments: '"hello"', id: "c1" }],
      },
    ];
    const result = toMessages(history);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].input).toEqual({ input: '"hello"' });
  });

  it("treats a JSON number as { input: <raw string> }", () => {
    const history: ChatMessage[] = [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ name: "tool", arguments: "42", id: "c1" }],
      },
    ];
    const result = toMessages(history);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].input).toEqual({ input: "42" });
  });

  it("treats null JSON as { input: \"null\" }", () => {
    const history: ChatMessage[] = [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ name: "tool", arguments: "null", id: "c1" }],
      },
    ];
    const result = toMessages(history);
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].input).toEqual({ input: "null" });
  });
});

// ── streamChat, against a recorded stream ───────────────────────────────────

// Serves `events` as one server-sent-events response to every fetch, and
// keeps the requests so a test can check what was sent.
function serve(events: object[], status = 200) {
  const requests: { url: string; body: any }[] = [];
  // The Anthropic SDK reads each event's name from its `event:` line.
  const sse = events.map((e: any) => `${e.type ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`).join("");
  vi.stubGlobal("location", { origin: "http://test" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const asked = modelAnswer(String(url instanceof Request ? url.url : url), init?.method);
      if (asked) return asked;
      requests.push({ url: String(url instanceof Request ? url.url : url), body: JSON.parse(String(init?.body ?? "{}")) });
      return status === 200
        ? new Response(sse, { headers: { "content-type": "text/event-stream" } })
        : new Response(JSON.stringify(events[0]), { status, headers: { "content-type": "application/json" } });
    }),
  );
  return requests;
}

const tool = { type: "function", function: { name: "read_file", description: "Read a file", parameters: { type: "object" } } };
const request = { connectorId: "c1", model: "qwen", purpose: { kind: "reply" as const, round: 0 }, tools: [tool], messages: [{ role: "user" as const, content: "Read README.md" }] };

// `think` on gives a llama model the Default thinking level (llama reads only
// thinkingLevel); Claude ignores both.
async function collect(api: "anthropic" | "openai", kind: "llama" | "anthropic" = "llama", think = true, effort?: Effort, model = "claude-sonnet-5-5") {
  const deltas: StreamDelta[] = [];
  const options = { think, effort, ...(kind === "llama" && think ? { thinkingLevel: "default" } : {}) };
  const reply = await streamChat({ ...request, api, kind, model: kind === "anthropic" ? model : request.model, options }, (d) => deltas.push(d), new AbortController().signal);
  return { reply, text: deltas.map((d) => d.content ?? "").join(""), reasoning: deltas.map((d) => d.reasoning ?? "").join("") };
}

afterEach(() => vi.unstubAllGlobals());

// A history cut off while a tool call waited: the call has no result.
const orphanHistory: ChatMessage[] = [
  { role: "user", content: "Read README.md" },
  { role: "assistant", content: "Reading it.", toolCalls: [{ id: "t1", name: "read_file", arguments: '{"path":"README.md"}' }] },
  { role: "user", content: "Are you there?" },
];
const cutOff = MAY_HAVE_RUN_CALL;

describe("streamChat with a tool call that never got a result", () => {
  const send = (api: "anthropic" | "openai") =>
    streamChat({ ...request, api, kind: "llama", messages: orphanHistory }, () => {}, new AbortController().signal);

  it("sends a tool_result for it with the Messages API", async () => {
    const requests = serve([
      { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [], model: "qwen", stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ]);
    await send("anthropic");
    const sent = requests[0].body.messages;
    expect(sent[1].content.some((b: any) => b.type === "tool_use" && b.id === "t1")).toBe(true);
    // The result comes first in the next user message, ahead of the user's own text.
    expect(sent[2].role).toBe("user");
    expect(sent[2].content[0]).toEqual({ type: "tool_result", tool_use_id: "t1", content: cutOff });
  });

  it("sends a tool message for it with the Chat Completions API", async () => {
    const requests = serve([{ choices: [{ delta: {} }] }]);
    await send("openai");
    const sent = requests[0].body.messages;
    const i = sent.findIndex((m: any) => m.role === "assistant" && m.tool_calls);
    expect(sent[i + 1]).toEqual({ role: "tool", tool_call_id: "t1", content: cutOff });
  });

  it("leaves the caller's history untouched", async () => {
    serve([{ choices: [{ delta: {} }] }]);
    await send("openai");
    expect(orphanHistory).toHaveLength(3);
  });
});

describe("streamChat with a reply that was cut off when the app stopped", () => {
  const history: ChatMessage[] = [
    { role: "user", content: "Go" },
    { role: "assistant", content: "HALF-REPLY-TEXT", cutOff: true },
    { role: "user", content: "Continue" },
  ];

  it("leaves it out of the request, in both APIs, and keeps the caller's chat as it was", async () => {
    const requests = serve([{ choices: [{ delta: {} }] }]);
    await streamChat({ ...request, api: "openai", kind: "llama", messages: history }, () => {}, new AbortController().signal);
    expect(JSON.stringify(requests[0].body.messages)).not.toContain("HALF-REPLY-TEXT");
    expect(history).toHaveLength(3);
    expect(history[1].cutOff).toBe(true);

    const anth = serve([
      { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [], model: "qwen", stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ]);
    await streamChat({ ...request, api: "anthropic", kind: "llama", messages: history }, () => {}, new AbortController().signal);
    expect(JSON.stringify(anth[0].body.messages)).not.toContain("HALF-REPLY-TEXT");
  });
});

describe("streamChat with a round that ended on its reasoning alone", () => {
  it("leaves it out of the request and keeps the caller's chat as it was", async () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Go" },
      { role: "assistant", content: "", reasoning: "ENDED-REASONING", endedEmpty: true },
      { role: "user", content: "Continue" },
    ];
    const requests = serve([{ choices: [{ delta: {} }] }]);
    await streamChat({ ...request, api: "openai", kind: "llama", messages: history }, () => {}, new AbortController().signal);
    expect(JSON.stringify(requests[0].body.messages)).not.toContain("ENDED-REASONING");
    expect(requests[0].body.messages.filter((m: any) => m.role === "assistant")).toHaveLength(0);
    expect(history[1].endedEmpty).toBe(true);
  });
});

// A reply that ended with an action item and an idea, then the user's "go ahead".
// The boxes under the reply are kept on it for display; the model must only see
// the calls it made and their "Shown to the user." answers.
const noteCalls: ToolCall[] = [
  { id: "n1", name: "add_action_item", arguments: '{"text":"Restart the server","can_do":true}' },
  { id: "n2", name: "add_idea", arguments: '{"text":"Cache the lookup"}' },
];
const noteHistory: ChatMessage[] = [
  { role: "user", content: "Why is it slow?" },
  {
    role: "assistant",
    content: "The lookup runs twice.",
    toolCalls: noteCalls,
    notes: [
      { kind: "action", text: "Restart the server", canDo: true, done: true },
      { kind: "idea", text: "Cache the lookup" },
    ],
  },
  { role: "tool", content: "Shown to the user.", toolCallId: "n1" },
  { role: "tool", content: "Shown to the user.", toolCallId: "n2" },
  { role: "user", content: "yes, go ahead" },
];
const noteFields = ['"notes"', '"canDo"', '"done"', '"kind"'];

describe("streamChat after a reply that made a note call", () => {
  const send = (api: "anthropic" | "openai") =>
    streamChat({ ...request, api, kind: "llama", messages: noteHistory }, () => {}, new AbortController().signal);

  it("sends the reply's text, its calls and their answers with the Messages API, and no note fields", async () => {
    const requests = serve([
      { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [], model: "qwen", stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ]);
    await send("anthropic");
    const sent = requests[0].body.messages;
    expect(sent[1].role).toBe("assistant");
    expect(sent[1].content).toEqual([
      { type: "text", text: "The lookup runs twice." },
      { type: "tool_use", id: "n1", name: "add_action_item", input: { text: "Restart the server", can_do: true } },
      { type: "tool_use", id: "n2", name: "add_idea", input: { text: "Cache the lookup" } },
    ]);
    // Both answers come back together in the next user turn, ahead of anything else.
    expect(sent[2].role).toBe("user");
    expect(sent[2].content.slice(0, 2)).toEqual([
      { type: "tool_result", tool_use_id: "n1", content: "Shown to the user." },
      { type: "tool_result", tool_use_id: "n2", content: "Shown to the user." },
    ]);
    expect(sent[sent.length - 1].content.at(-1)).toEqual({ type: "text", text: "yes, go ahead" });
    const text = JSON.stringify(sent);
    for (const field of noteFields) expect(text).not.toContain(field);
  });

  it("sends the same with the Chat Completions API, and no note fields", async () => {
    const requests = serve([{ choices: [{ delta: {} }] }]);
    await send("openai");
    const sent = requests[0].body.messages;
    expect(sent[1]).toEqual({
      role: "assistant",
      content: "The lookup runs twice.",
      tool_calls: [
        { id: "n1", type: "function", function: { name: "add_action_item", arguments: '{"text":"Restart the server","can_do":true}' } },
        { id: "n2", type: "function", function: { name: "add_idea", arguments: '{"text":"Cache the lookup"}' } },
      ],
    });
    expect(sent[2]).toEqual({ role: "tool", tool_call_id: "n1", content: "Shown to the user." });
    expect(sent[3]).toEqual({ role: "tool", tool_call_id: "n2", content: "Shown to the user." });
    expect(sent[sent.length - 1]).toEqual({ role: "user", content: "yes, go ahead" });
    const text = JSON.stringify(sent);
    for (const field of noteFields) expect(text).not.toContain(field);
  });
});

// A reply that thinks, says something and calls a tool. llama.cpp's
// signature is empty; Claude's isn't.
const reply = (signature: string, stop = "tool_use") => [
  { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [], model: "qwen", stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 0 } } },
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Need the file." } },
  { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Reading it." } },
  { type: "content_block_stop", index: 1 },
  { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "t1", name: "read_file", input: {} } },
  { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"path":' } },
  { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"README.md"}' } },
  { type: "content_block_stop", index: 2 },
  { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null, ...(stop === "refusal" && { stop_details: { type: "refusal", category: "cyber" } }) }, usage: { output_tokens: 5 } },
  { type: "message_stop" },
];

describe("streamChat with the Messages API", () => {
  it("returns the text, thinking, tool call and usage it streamed", async () => {
    serve(reply(""));
    const { reply: r, text, reasoning } = await collect("anthropic");
    expect(text).toBe("Reading it.");
    expect(reasoning).toBe("Need the file.");
    expect(r.toolCalls).toEqual([{ id: "t1", name: "read_file", arguments: '{"path":"README.md"}' }]);
    expect(r.usage?.buckets).toBeDefined();
    expect({ ...r.usage, buckets: undefined, scale: undefined }).toEqual({
      buckets: undefined,
      scale: undefined,
      toolsInRequest: true,
      keptResultTokens: 0,
      // The reply made calls, so read-backs of dropped thinking are recorded, 0 included.
      thinkingReads: 0,
      contextTokens: 105,
      promptTokens: 10,
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 90,
      cacheWriteTokens: 0,
    });
  });

  // The live Reasoning row needs llama.cpp's thinking as it arrives; Claude's
  // block is held until it closes, since only then is it known to be a note.
  const twoPieces = () => {
    const events: any[] = reply("");
    events.splice(3, 0, { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: " Then edit." } });
    return events;
  };
  const reasoningPieces = async (kind: "llama" | "anthropic") => {
    const pieces: string[] = [];
    await streamChat({ ...request, api: "anthropic", kind, model: kind === "anthropic" ? "claude-sonnet-5-5" : request.model, options: { think: true } }, (d) => d.reasoning && pieces.push(d.reasoning), new AbortController().signal);
    return pieces;
  };

  it("hands llama.cpp's thinking over piece by piece as it streams", async () => {
    serve(twoPieces());
    expect(await reasoningPieces("llama")).toEqual(["Need the file.", " Then edit."]);
  });

  it("holds a Claude thinking block until it closes", async () => {
    serve(twoPieces());
    expect(await reasoningPieces("anthropic")).toEqual(["Need the file. Then edit."]);
  });

  it("keeps no blocks for a llama.cpp reply, whose thinking is unsigned", async () => {
    serve(reply(""));
    expect((await collect("anthropic")).reply.blocks).toBeUndefined();
  });

  // Claude's own labelled signatures, saved from a real chat.
  const noteEvents = (signature: string) => {
    const events = reply(signature).filter((e: any) => !(e.index === 1));
    events[2] = { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Let me read it." } };
    return events;
  };

  it("shows a Claude thinking block labelled narration as the round's text, with its tool call", async () => {
    serve(noteEvents(NARRATION_SIGNATURE));
    const { reply: r, text, reasoning } = await collect("anthropic", "anthropic");
    expect(text).toBe("Let me read it.");
    expect(reasoning).toBe("");
    expect(r.toolCalls).toHaveLength(1);
  });

  it("keeps a Claude thinking block labelled thinking as reasoning, not text", async () => {
    serve(noteEvents(THINKING_SIGNATURE));
    const { text, reasoning } = await collect("anthropic", "anthropic");
    expect(text).toBe("");
    expect(reasoning).toBe("Let me read it.");
  });

  it("keeps a block it can't tell as reasoning", async () => {
    serve(noteEvents("not a real signature"));
    const { text, reasoning } = await collect("anthropic", "anthropic");
    expect(text).toBe("");
    expect(reasoning).toBe("Let me read it.");
  });

  it("keeps the narration block unchanged in the saved blocks", async () => {
    serve(noteEvents(NARRATION_SIGNATURE));
    const { reply: r } = await collect("anthropic", "anthropic");
    expect(r.blocks?.[0]).toEqual({ type: "thinking", thinking: "Let me read it.", signature: NARRATION_SIGNATURE });
  });

  // What the user saw has to be known from saved data, so the reply says so
  // when the stream is read. Nothing later reads the text to work it out.
  it("saves that the shown text was a note, and not on a reply with a text block", async () => {
    serve(noteEvents(NARRATION_SIGNATURE));
    expect((await collect("anthropic", "anthropic")).reply.fromNote).toBe(true);
    serve(reply("sig"));
    expect((await collect("anthropic", "anthropic")).reply.fromNote).toBeUndefined();
    serve(noteEvents(THINKING_SIGNATURE));
    expect((await collect("anthropic", "anthropic")).reply.fromNote).toBeUndefined();
  });

  it("leaves a llama.cpp thinking block as reasoning, whatever it carries", async () => {
    serve(noteEvents(NARRATION_SIGNATURE));
    const { text, reasoning } = await collect("anthropic", "llama");
    expect(text).toBe("");
    expect(reasoning).toBe("Let me read it.");
  });

  it("keeps a signed reply's blocks as the API returned them", async () => {
    serve(reply("sig"));
    expect((await collect("anthropic", "anthropic")).reply.blocks).toEqual([
      { type: "thinking", thinking: "Need the file.", signature: "sig" },
      { type: "text", text: "Reading it." },
      { type: "tool_use", id: "t1", name: "read_file", input: { path: "README.md" } },
    ]);
  });

  // Anthropic's thinking docs: newer models reject non-default temperature,
  // top_p, top_k and a forced tool_choice with a 400, so a Claude request
  // never carries them whatever the options say.
  it("posts a Claude request with no temperature, top_p, top_k or tool_choice, whatever the options", async () => {
    const requests = serve(reply("sig", "end_turn"));
    await collect("anthropic", "anthropic", true, "high", "claude-opus-5-5");
    expect(requests[0].body).not.toHaveProperty("temperature");
    expect(requests[0].body).not.toHaveProperty("top_p");
    expect(requests[0].body).not.toHaveProperty("top_k");
    expect(requests[0].body).not.toHaveProperty("tool_choice");
    // With effort set (the strictest case) the rest of the body is still Claude's.
    expect(requests[0].body.output_config).toEqual({ effort: "high" });
  });

  it("posts a llama server's request with the tools converted and chat_template_kwargs", async () => {
    const requests = serve(reply(""));
    await collect("anthropic");
    expect(requests[0].url).toBe("http://test/api/c/c1/v1/messages");
    expect(requests[0].body.tools).toEqual([{ name: "read_file", description: "Read a file", input_schema: { type: "object" } }]);
    expect(requests[0].body.chat_template_kwargs).toEqual({ enable_thinking: true });
    expect(requests[0].body.max_tokens).toBeGreaterThan(0);
    expect(requests[0].body.thinking).toBeUndefined();
    expect(requests[0].body.cache_control).toBeUndefined();
  });

  it("sends a llama server no effort, even when one is given", async () => {
    const requests = serve(reply(""));
    await collect("anthropic", "llama", false, "high");
    expect(requests[0].body.output_config).toBeUndefined();
    expect(requests[0].body.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  it("posts Anthropic's request with adaptive thinking and caching, not chat_template_kwargs", async () => {
    const requests = serve(reply("sig"));
    await collect("anthropic", "anthropic");
    expect(requests[0].body.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(requests[0].body.cache_control).toEqual({ type: "ephemeral" });
    expect(requests[0].body.chat_template_kwargs).toBeUndefined();
  });

  it("asks Claude to think with Think off too: Claude has no off switch", async () => {
    const requests = serve(reply("sig", "end_turn"));
    await collect("anthropic", "anthropic", false);
    expect(requests[0].body.thinking).toEqual({ type: "adaptive", display: "summarized" });
  });

  it("sends a Claude model that can't think adaptively, or take effort, neither (Haiku 4.5)", async () => {
    const requests = serve(reply("", "end_turn"));
    await collect("anthropic", "anthropic", true, "high", "claude-haiku-4-5-20251001");
    expect(requests[0].body.thinking).toBeUndefined();
    expect(requests[0].body.output_config).toBeUndefined();
    expect(requests[0].body.cache_control).toEqual({ type: "ephemeral" });
  });

  it("sends Claude the effort when one is set, and none when it's the default", async () => {
    const withEffort = serve(reply("sig", "end_turn"));
    await collect("anthropic", "anthropic", true, "xhigh");
    expect(withEffort[0].body.output_config).toEqual({ effort: "xhigh" });
    const without = serve(reply("sig", "end_turn"));
    await collect("anthropic", "anthropic");
    expect(without[0].body.output_config).toBeUndefined();
  });

  it("says so when the model declines", async () => {
    serve(reply("sig", "refusal"));
    await expect(collect("anthropic", "anthropic")).rejects.toThrow("The model declined to answer (cyber).");
  });

  it("reports llama.cpp's error message with the status", async () => {
    serve([{ error: { code: 400, message: "model 'qwen' not found", type: "invalid_request_error" } }], 400);
    await expect(collect("anthropic")).rejects.toThrow("POST /v1/messages: 400 model 'qwen' not found");
  });

  it("reports an error event inside a stream that started fine", async () => {
    serve([
      reply("sig")[0],
      { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
    ]);
    await expect(collect("anthropic", "anthropic")).rejects.toThrow("Stream error (overloaded_error): Overloaded");
  });

  it("fails an empty reply, with the stop reason", async () => {
    serve([
      reply("")[0],
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 0 } },
      { type: "message_stop" },
    ]);
    await expect(collect("anthropic")).rejects.toThrow("The model sent nothing (stop reason: end_turn).");
  });

  it("reports Anthropic's error message with the status", async () => {
    serve([{ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }], 401);
    await expect(collect("anthropic", "anthropic")).rejects.toThrow("POST /v1/messages: 401 invalid x-api-key");
  });
});

// Anthropic's thinking docs: under display "updates" the reasoning blocks come
// back empty and any thinking text is a note; a redacted_thinking block is
// kept whole; every signed block is saved as the API returned it.
describe("streamChat reading thinking blocks", () => {
  // A reply of thinking blocks (empty or with text) then a tool call. Built
  // from scratch, because the base reply's first block is a thinking block.
  const thinkingReply = (blocks: { text?: string; signature: string }[], stop = "tool_use") => {
    const thinking = blocks.map((b, i) => [
      { type: "content_block_start", index: i, content_block: { type: "thinking", thinking: "", signature: "" } },
      ...(b.text ? [{ type: "content_block_delta", index: i, delta: { type: "thinking_delta", thinking: b.text } }] : []),
      { type: "content_block_delta", index: i, delta: { type: "signature_delta", signature: b.signature } },
      { type: "content_block_stop", index: i },
    ]).flat();
    const call = [
      { type: "content_block_start", index: blocks.length, content_block: { type: "tool_use", id: "t1", name: "read_file", input: {} } },
      { type: "content_block_delta", index: blocks.length, delta: { type: "input_json_delta", partial_json: '{"path":"README.md"}' } },
      { type: "content_block_stop", index: blocks.length },
    ];
    return [
      { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [], model: "qwen", stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } },
      ...thinking,
      ...call,
      { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ];
  };

  // One Claude request over the served events, returning what streamed out.
  const send = async (events: object[], options: { think: boolean; progressNotes?: boolean }) => {
    serve(events);
    const deltas: StreamDelta[] = [];
    const r = await streamChat(
      { ...request, api: "anthropic", kind: "anthropic", model: "claude-opus-5-5", options, messages: request.messages },
      (d) => deltas.push(d),
      new AbortController().signal,
    );
    return {
      reply: r,
      text: deltas.map((d) => d.content ?? "").join(""),
      reasoning: deltas.map((d) => d.reasoning ?? "").join(""),
    };
  };
  const ON = { think: true, progressNotes: true };
  const OFF = { think: true };

  it("under 'updates' an empty thinking block is reasoning: no content, no text", async () => {
    const { text, reasoning } = await send(thinkingReply([{ signature: THINKING_SIGNATURE }]), ON);
    expect(text).toBe("");
    expect(reasoning).toBe("");
  });

  it("under 'updates' a thinking block with text is the round's content", async () => {
    const { text, reasoning } = await send(thinkingReply([{ text: "Reading the file.", signature: THINKING_SIGNATURE }]), ON);
    expect(text).toBe("Reading the file.");
    expect(reasoning).toBe("");
  });

  it("under a display that isn't 'updates' an empty thinking block stays reasoning", async () => {
    const { text, reasoning } = await send(thinkingReply([{ signature: NARRATION_SIGNATURE }]), OFF);
    expect(text).toBe("");
    expect(reasoning).toBe("");
  });

  it("keeps a redacted_thinking block in the saved blocks, unaltered", async () => {
    // A reply of a redacted block, some text and a tool call, built from
    // scratch: the base reply's first block is a thinking block.
    const events = [
      { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [], model: "qwen", stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", data: "opaque-data" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Reading it." } },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "t1", name: "read_file", input: {} } },
      { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"path":"README.md"}' } },
      { type: "content_block_stop", index: 2 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ];
    const { reply: r } = await send(events, OFF);
    expect(r.blocks).toEqual([
      { type: "redacted_thinking", data: "opaque-data" },
      { type: "text", text: "Reading it." },
      { type: "tool_use", id: "t1", name: "read_file", input: { path: "README.md" } },
    ]);
  });

  it("saves every signed block as the API returned it, in order", async () => {
    const { reply: r } = await send(
      thinkingReply([
        { text: "Let me read it.", signature: NARRATION_SIGNATURE },
        { signature: THINKING_SIGNATURE },
      ]),
      OFF,
    );
    expect(r.blocks).toEqual([
      { type: "thinking", thinking: "Let me read it.", signature: NARRATION_SIGNATURE },
      { type: "thinking", thinking: "", signature: THINKING_SIGNATURE },
      { type: "tool_use", id: "t1", name: "read_file", input: { path: "README.md" } },
    ]);
  });
});

describe("streamChat with the Chat Completions API", () => {
  const chunks = [
    { choices: [{ delta: { reasoning_content: "Need the file." } }] },
    { choices: [{ delta: { content: "Reading it." } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "t1", function: { name: "read_file", arguments: '{"path":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"README.md"}' } }] } }] },
    { choices: [{ delta: {} }], timings: { cache_n: 90, prompt_n: 10, predicted_n: 5, predicted_per_second: 42 } },
  ];

  it("returns the text, thinking, tool call and llama.cpp's timings it streamed", async () => {
    serve(chunks);
    const { reply, text, reasoning } = await collect("openai");
    expect(text).toBe("Reading it.");
    expect(reasoning).toBe("Need the file.");
    expect(reply.blocks).toBeUndefined();
    expect(reply.toolCalls).toEqual([{ id: "t1", name: "read_file", arguments: '{"path":"README.md"}' }]);
    const { buckets, scale, ...usage } = reply.usage!;
    expect(buckets).toBeDefined();
    expect(scale).toBeGreaterThan(0);
    expect(usage).toEqual({
      toolsInRequest: true,
      keptResultTokens: 0,
      // The reply made calls, so read-backs of dropped thinking are recorded, 0 included.
      thinkingReads: 0,
      contextTokens: 105,
      tokensPerSecond: 42,
      promptTokens: 10,
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 90,
    });
  });

  it("reads OpenAI-style usage, taking cache hits out of the input", () => {
    expect(readUsage({ usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 60 } } })).toEqual({
      contextTokens: 107,
      inputTokens: 40,
      outputTokens: 7,
      cacheReadTokens: 60,
    });
  });

  it("reads OpenAI-style usage without cache details, and nothing from a chunk without counts", () => {
    expect(readUsage({ usage: { prompt_tokens: 12, completion_tokens: 3 } })).toEqual({
      contextTokens: 15,
      inputTokens: 12,
      outputTokens: 3,
    });
    expect(readUsage({ choices: [] })).toBeUndefined();
  });

  it("posts to the connector's /v1/chat/completions with the tools as they are", async () => {
    const requests = serve(chunks);
    await collect("openai");
    expect(requests[0].url).toBe("http://test/api/c/c1/v1/chat/completions");
    expect(requests[0].body.tools).toEqual([tool]);
    expect(requests[0].body.chat_template_kwargs).toEqual({ enable_thinking: true });
  });

  it("reports llama.cpp's error message with the status", async () => {
    serve([{ error: { code: 400, message: "model 'qwen' not found", type: "invalid_request_error" } }], 400);
    await expect(collect("openai")).rejects.toThrow("POST /v1/chat/completions: 400 model 'qwen' not found");
  });
});

// A compaction request carries an output limit (ChatRequest.maxOutput); each
// wire sends it in its own field and says, from its own stop word, when the
// reply stopped at it (cutAtLimit).
describe("an output limit on the request", () => {
  const limited = (api: "anthropic" | "openai", maxOutput?: number) =>
    streamChat({ ...request, api, kind: "llama", options: { thinkingLevel: "default" }, ...(maxOutput ? { maxOutput } : {}) }, () => {}, new AbortController().signal);
  const textChunks = (finish: string) => [
    { choices: [{ delta: { content: "Half a summ" } }] },
    { choices: [{ delta: {}, finish_reason: finish }], timings: { cache_n: 0, prompt_n: 10, predicted_n: 5 } },
  ];

  it("Completions: sends max_tokens only when the request has a limit", async () => {
    const requests = serve(textChunks("stop"));
    await limited("openai", 14_704);
    await limited("openai");
    expect(requests[0].body.max_tokens).toBe(14_704);
    expect(requests[1].body).not.toHaveProperty("max_tokens");
  });

  it("Completions: a reply that ended on length is cut at the limit; one that stopped is not", async () => {
    serve(textChunks("length"));
    expect((await limited("openai", 100)).cutAtLimit).toBe(true);
    serve(textChunks("stop"));
    expect((await limited("openai", 100)).cutAtLimit).toBeUndefined();
  });

  it("Messages: the limit lowers max_tokens, never raises it", async () => {
    const requests = serve(reply("", "end_turn"));
    await limited("anthropic", 14_704);
    await limited("anthropic", 10_000_000);
    await limited("anthropic");
    expect(requests.map((r) => r.body.max_tokens)).toEqual([14_704, MAX_TOKENS, MAX_TOKENS]);
  });

  it("Messages: a reply that stopped on max_tokens is cut at the limit; one that ended is not", async () => {
    serve(reply("", "max_tokens"));
    expect((await limited("anthropic", 100)).cutAtLimit).toBe(true);
    serve(reply("", "end_turn"));
    expect((await limited("anthropic", 100)).cutAtLimit).toBeUndefined();
  });
});

// ── toWire (OpenAI/llama.cpp) with images ───────────────────────────────────

describe("toWire with images via streamChat (openai)", () => {
  const chunks = [
    { choices: [{ delta: { reasoning_content: "Need the file." } }] },
    { choices: [{ delta: { content: "Reading it." } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "t1", function: { name: "read_file", arguments: '{"path":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"README.md"}' } }] } }] },
    { choices: [{ delta: {} }], timings: { cache_n: 90, prompt_n: 10, predicted_n: 5, predicted_per_second: 42 } },
  ];

  it("posts image_url data URLs for images with base64 data", async () => {
    const requests = serve(chunks);
    const imageHistory: ChatMessage[] = [
      {
        role: "user",
        content: "What is this?",
        images: [{ id: "img-1", mediaType: "image/png" }, { id: "img-2", mediaType: "image/jpeg" }],
      },
    ];
    await streamChat(
      { ...request, api: "openai", kind: "llama", messages: imageHistory, images: { "img-1": "iVBORw0KGgo=", "img-2": "/9j/4AAQSkZJRg==" } },
      () => {},
      new AbortController().signal,
    );
    const sent = requests[0].body.messages;
    const userMsg = sent[0];
    expect(userMsg.role).toBe("user");
    expect(userMsg.content).toEqual([
      { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/4AAQSkZJRg==" } },
      { type: "text", text: "What is this?" },
    ]);
  });

  it("posts a text note for an image whose base64 data is missing", async () => {
    const requests = serve(chunks);
    const imageHistory: ChatMessage[] = [
      {
        role: "user",
        content: "What is this?",
        images: [{ id: "img-1", mediaType: "image/png" }],
      },
    ];
    await streamChat(
      { ...request, api: "openai", kind: "llama", messages: imageHistory, images: {} },
      () => {},
      new AbortController().signal,
    );
    const sent = requests[0].body.messages;
    const userMsg = sent[0];
    expect(userMsg.content).toEqual([
      { type: "text", text: '[Image "img-1" missing — the file was deleted or not uploaded]' },
      { type: "text", text: "What is this?" },
    ]);
  });

  it("posts only a text part when there are no images", async () => {
    const requests = serve(chunks);
    const history: ChatMessage[] = [{ role: "user", content: "Hello" }];
    await streamChat(
      { ...request, api: "openai", kind: "llama", messages: history },
      () => {},
      new AbortController().signal,
    );
    const sent = requests[0].body.messages;
    expect(sent[0]).toEqual({ role: "user", content: "Hello" });
  });

  it("posts image_url plus text when content is empty but images exist", async () => {
    const requests = serve(chunks);
    const imageHistory: ChatMessage[] = [
      {
        role: "user",
        content: "",
        images: [{ id: "img-1", mediaType: "image/png" }],
      },
    ];
    await streamChat(
      { ...request, api: "openai", kind: "llama", messages: imageHistory, images: { "img-1": "iVBORw0KGgo=" } },
      () => {},
      new AbortController().signal,
    );
    const sent = requests[0].body.messages;
    const userMsg = sent[0];
    expect(userMsg.role).toBe("user");
    expect(userMsg.content).toEqual([
      { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
    ]);
  });
});

// ── Tool messages with images (completions wire) ─────────────────────────────

describe("toWire with images on a tool message (completions wire)", () => {
  it("builds a content array with image_url parts for a tool result that has images", () => {
    const msg: ChatMessage = {
      role: "tool",
      toolCallId: "call1",
      content: "Screenshot saved to session image abc-123 (image/png).",
      images: [{ id: "abc-123", mediaType: "image/png" }],
    };
    const result = toWire(msg, { "abc-123": "iVBORw0KGgo=" }) as any;
    expect(result.role).toBe("tool");
    expect(result.tool_call_id).toBe("call1");
    expect(Array.isArray(result.content)).toBe(true);
    expect(result.content).toEqual([
      { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
      { type: "text", text: "Screenshot saved to session image abc-123 (image/png)." },
    ]);
  });

  it("posts a text note for a tool-message image whose data is missing", () => {
    const msg: ChatMessage = {
      role: "tool",
      toolCallId: "call2",
      content: "Screenshot saved.",
      images: [{ id: "gone-1", mediaType: "image/jpeg" }],
    };
    const result = toWire(msg, {}) as any;
    expect(result.content).toEqual([
      { type: "text", text: '[Image "gone-1" missing — the file was deleted or not read]' },
      { type: "text", text: "Screenshot saved." },
    ]);
  });

  it("sends a plain string tool content when there are no images", () => {
    const msg: ChatMessage = { role: "tool", toolCallId: "call3", content: "Done." };
    const result = toWire(msg, { "abc": "data" }) as any;
    expect(result).toEqual({ role: "tool", tool_call_id: "call3", content: "Done." });
  });
});

describe("completions wire strips images for a model that cannot see them", () => {
  const chunks = [{ choices: [{ delta: { content: "ok" } }] }];

  it("sends text-only tool result when the llama.cpp model has images capability false", async () => {
    forgetCapabilities();
    // Stub /props to say this model cannot see images.
    vi.stubGlobal("location", { origin: "http://test" });
    const requests: { url: string; body: any }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (/\/props\?/.test(u)) {
          return new Response(JSON.stringify({ modalities: { vision: false }, chat_template: "{{ messages }}", chat_template_caps: { reasoning_effort_levels: [] } }));
        }
        const asked = modelAnswer(u, init?.method);
        if (asked) return asked;
        requests.push({ url: u, body: JSON.parse(String(init?.body ?? "{}")) });
        const sse = chunks.map((e: any) => `data: ${JSON.stringify(e)}\n\n`).join("");
        return new Response(sse, { headers: { "content-type": "text/event-stream" } });
      }),
    );

    const history: ChatMessage[] = [
      { role: "user", content: "look at the page" },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "inspect_page", arguments: "{}" }] },
      {
        role: "tool",
        toolCallId: "c1",
        content: "Screenshot saved to session image img-1 (image/png).",
        images: [{ id: "img-1", mediaType: "image/png" }],
      },
    ];

    await streamChat(
      { connectorId: "c1", model: "qwen", api: "openai", kind: "llama", messages: history, purpose: { kind: "reply" as const, round: 0 }, images: { "img-1": "iVBORw0KGgo=" } },
      () => {},
      new AbortController().signal,
    );

    const sent = requests[0].body.messages;
    const toolMsg = sent.find((m: any) => m.role === "tool");
    // The image is stripped; a text note replaces it.
    expect(toolMsg.content).not.toHaveLength(expect.any(Array));
    expect(typeof toolMsg.content).toBe("string");
    expect(toolMsg.content).toContain("An image was attached here but not sent");
    expect(toolMsg.content).not.toContain("image_url");
  });
});

// ── ImageRef and toMessages with images ──────────────────────────────────────

describe("ImageRef type", () => {
  it("is a plain object with id and mediaType", () => {
    const ref: ImageRef = { id: "abc-123", mediaType: "image/png" };
    expect(ref.id).toBe("abc-123");
    expect(ref.mediaType).toBe("image/png");
  });
});

describe("toMessages with images", () => {
  it("keeps images on the user message but does not emit image blocks (base64 is read per request)", () => {
    const images: ImageRef[] = [{ id: "img-1", mediaType: "image/png" }];
    const history: ChatMessage[] = [{ role: "user", content: "What is this?", images }];
    const result = toMessages(history);
    // toMessages converts text/update/note into a text block; images are
    // read per request and passed separately (never saved into the session).
    const blocks = result.messages[0].content as any[];
    expect(blocks[0].type).toBe("text");
    expect(blocks[0].text).toBe("What is this?");
  });

  it("leaves images on the message when content is empty", () => {
    const images: ImageRef[] = [{ id: "img-1", mediaType: "image/jpeg" }];
    const history: ChatMessage[] = [{ role: "user", content: "", images }];
    const result = toMessages(history);
    // No text/update/note → no blocks → the message is skipped.
    // Images stay on the message; the wire step reads them per request.
    expect(result.messages).toEqual([]);
  });

  it("emits image blocks before the text block when images data is provided", () => {
    const images: ImageRef[] = [
      { id: "img-1", mediaType: "image/png" },
      { id: "img-2", mediaType: "image/jpeg" },
    ];
    const history: ChatMessage[] = [{ role: "user", content: "What is this?", images }];
    const base64Images: Record<string, string> = {
      "img-1": "iVBORw0KGgo=",
      "img-2": "/9j/4AAQSkZJRg==",
    };
    const result = toMessages(history, base64Images);
    const blocks = result.messages[0].content as any[];
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
    });
    expect(blocks[1]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: "/9j/4AAQSkZJRg==" },
    });
    expect(blocks[2]).toEqual({ type: "text", text: "What is this?" });
  });

  it("emits a text note for an image whose base64 data is missing", () => {
    const images: ImageRef[] = [{ id: "img-1", mediaType: "image/png" }];
    const history: ChatMessage[] = [{ role: "user", content: "What is this?", images }];
    // No data for "img-1"
    const base64Images: Record<string, string> = {};
    const result = toMessages(history, base64Images);
    const blocks = result.messages[0].content as any[];
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({
      type: "text",
      text: '[Image "img-1" missing — the file was deleted or not uploaded]',
    });
    expect(blocks[1]).toEqual({ type: "text", text: "What is this?" });
  });

  it("skips images whose data is missing but keeps the ones that are present", () => {
    const images: ImageRef[] = [
      { id: "img-1", mediaType: "image/png" },
      { id: "img-2", mediaType: "image/jpeg" },
    ];
    const history: ChatMessage[] = [{ role: "user", content: "What is this?", images }];
    // Only img-2 has data
    const base64Images: Record<string, string> = { "img-2": "/9j/4AAQSkZJRg==" };
    const result = toMessages(history, base64Images);
    const blocks = result.messages[0].content as any[];
    expect(blocks).toHaveLength(3);
    // Missing image becomes a text note
    expect(blocks[0]).toEqual({
      type: "text",
      text: '[Image "img-1" missing — the file was deleted or not uploaded]',
    });
    // Present image becomes an image block
    expect(blocks[1]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: "/9j/4AAQSkZJRg==" },
    });
    expect(blocks[2]).toEqual({ type: "text", text: "What is this?" });
  });

  it("puts image blocks before text/update/note combined text", () => {
    const images: ImageRef[] = [{ id: "img-1", mediaType: "image/png" }];
    const history: ChatMessage[] = [
      { role: "user", content: "Fix this", update: "Chat update: new error", note: "Planning note", images },
    ];
    const base64Images: Record<string, string> = { "img-1": "iVBORw0KGgo=" };
    const result = toMessages(history, base64Images);
    const blocks = result.messages[0].content as any[];
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
    });
    expect(blocks[1].type).toBe("text");
    expect(blocks[1].text).toBe("Fix this\n\nChat update: new error\n\nPlanning note");
  });

  it("emits only image blocks when content, update, and note are all empty", () => {
    const images: ImageRef[] = [{ id: "img-1", mediaType: "image/png" }];
    const history: ChatMessage[] = [{ role: "user", content: "", update: "", note: "", images }];
    const base64Images: Record<string, string> = { "img-1": "iVBORw0KGgo=" };
    const result = toMessages(history, base64Images);
    expect(result.messages).toHaveLength(1);
    const blocks = result.messages[0].content as any[];
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
    });
  });

  it("does not emit image blocks when images data map is undefined", () => {
    const images: ImageRef[] = [{ id: "img-1", mediaType: "image/png" }];
    const history: ChatMessage[] = [{ role: "user", content: "What is this?", images }];
    const result = toMessages(history, undefined);
    const blocks = result.messages[0].content as any[];
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({ type: "text", text: "What is this?" });
  });
});

