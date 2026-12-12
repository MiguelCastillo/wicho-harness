import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODELS } from "./capabilityFixtures";
import { forgetCapabilities, streamChat } from "../api";
import type { ChatMessage, ChatReply } from "../types/index";

// What a request carried, handed back with its reply to be saved: the
// reasoning effort it sent (left out when none, as the connector says) and how
// many earlier assistant turns went with their thinking. Each wire reports
// what it built, so a saved reply says what was asked, not what settings say.

let props: object | undefined;

const sse = (events: any[]) => events.map((e) => `${e.type ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`).join("");
const COMPLETIONS = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n';
const MESSAGES = sse([
  { type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: "qwen", content: [], usage: { input_tokens: 10, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
]);

beforeEach(() => {
  forgetCapabilities();
  props = undefined;
  vi.stubGlobal("location", { origin: "http://test" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown) => {
      const u = String(url instanceof Request ? url.url : url);
      if (/\/props\?/.test(u)) return props ? Response.json(props) : Response.json({ error: { message: "no" } }, { status: 400 });
      const model = /\/v1\/models\/([^/?]+)$/.exec(u);
      if (model) return Response.json(MODELS[decodeURIComponent(model[1])] ?? {});
      if (u.endsWith("/v1/chat/completions")) return new Response(COMPLETIONS, { headers: { "content-type": "text/event-stream" } });
      if (u.endsWith("/v1/messages")) return new Response(MESSAGES, { headers: { "content-type": "text/event-stream" } });
      return Response.json({ data: [] });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

// Two earlier assistant turns in the current tool chain (after the last user
// message), each with reasoning saved. llama sends a reply's thinking back
// when the size-based cut keeps it (the old tool results' budget).
const history: ChatMessage[] = [
  { role: "user", content: "read it" },
  { role: "assistant", content: "", reasoning: "need the file", toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
  { role: "tool", toolCallId: "c1", content: "text" },
  { role: "assistant", content: "", reasoning: "all good", toolCalls: [{ id: "c2", name: "read_file", arguments: "{}" }] },
  { role: "tool", toolCallId: "c2", content: "more" },
];
// The same turns before a newer user message: a short chat, so nothing is cut.
const older: ChatMessage[] = [...history, { role: "assistant", content: "done" }, { role: "user", content: "thanks" }];
// The same turns made long (a big result, each thinking an item), before two
// newer user messages: the cut leaves out both replies' thinking, and only the
// reply after them, kept, goes with its thinking.
const think = (label: string) => `${label} ${"x".repeat(1_200)}`;
const long: ChatMessage[] = [
  { role: "user", content: "read it" },
  { role: "assistant", content: "", reasoning: think("need the file"), toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
  { role: "tool", toolCallId: "c1", content: "y".repeat(130_000) },
  { role: "assistant", content: "", reasoning: think("all good"), toolCalls: [{ id: "c2", name: "read_file", arguments: "{}" }] },
  { role: "tool", toolCallId: "c2", content: "more" },
  { role: "assistant", content: "done" },
  { role: "user", content: "next" },
  { role: "assistant", content: "ok", reasoning: think("kept") },
  { role: "user", content: "thanks" },
];

const send = (req: object): Promise<ChatReply> =>
  streamChat({ connectorId: "c1", kind: "llama", model: "q", purpose: { kind: "reply", round: 0 }, options: { think: true }, messages: history, ...req } as any, () => {}, new AbortController().signal);

const levels = (l: string[], keeps?: boolean) => ({ chat_template_caps: { reasoning_effort_levels: l, ...(keeps === undefined ? {} : { supports_preserve_reasoning: keeps }) } });

describe("the Completions wire reports what it sent", () => {
  it("the effort the llama connector sent", async () => {
    props = levels(["low", "medium", "xhigh"]);
    expect((await send({ api: "openai" })).effort).toBe("medium");
  });

  it("no effort when the model does not list the default (low, high, xhigh)", async () => {
    props = levels(["low", "high", "xhigh"]);
    const reply = await send({ api: "openai" });
    expect("effort" in reply).toBe(false);
    expect(reply.thinking).toBe(true);
  });

  it("thinkingBack counts the turns sent with reasoning when the template keeps it and the flag is on", async () => {
    props = levels([], true);
    expect((await send({ api: "openai", sendThinkingBack: true })).thinkingBack).toBe(2);
  });

  it("thinkingBack is 0 with the flag off, or when the template does not keep thinking", async () => {
    props = levels([], true);
    expect((await send({ api: "openai", sendThinkingBack: false })).thinkingBack).toBe(0);
    props = levels([], false);
    expect((await send({ api: "openai", model: "q2", sendThinkingBack: true })).thinkingBack).toBe(0);
  });

  it("thinkingBack counts turns before the last user message in a short chat, and only the kept ones in a long one", async () => {
    props = levels([], true);
    expect((await send({ api: "openai", sendThinkingBack: true, messages: older })).thinkingBack).toBe(2);
    expect((await send({ api: "openai", sendThinkingBack: true, messages: long })).thinkingBack).toBe(1);
  });
});

describe("the Messages wire reports what it sent", () => {
  it("a llama connection: the effort it sent, and thinkingBack counts turns sent with plain thinking", async () => {
    props = levels(["low", "medium"], true);
    const reply = await send({ api: "anthropic", sendThinkingBack: true });
    expect(reply.effort).toBe("medium");
    expect(reply.thinkingBack).toBe(2);
  });

  it("a llama connection with the flag off: thinkingBack 0; on, only the replies the cut keeps count", async () => {
    props = levels(["low", "medium"], true);
    expect((await send({ api: "anthropic", sendThinkingBack: false })).thinkingBack).toBe(0);
    expect((await send({ api: "anthropic", sendThinkingBack: true, messages: older })).thinkingBack).toBe(2);
    expect((await send({ api: "anthropic", sendThinkingBack: true, messages: long })).thinkingBack).toBe(1);
  });

  it("a llama connection with no effort listed: none reported", async () => {
    props = levels(["low", "high", "xhigh"]);
    expect("effort" in (await send({ api: "anthropic" }))).toBe(false);
  });

  it("Claude: the effort in output_config, and thinkingBack counts turns sent with signed thinking", async () => {
    const signed = (words: string): ChatMessage => ({
      role: "assistant",
      content: "ok",
      blocks: [{ type: "thinking", thinking: words, signature: "sig" }, { type: "text", text: "ok" }],
    });
    const chat: ChatMessage[] = [
      { role: "user", content: "a" },
      signed("one"),
      { role: "user", content: "b" },
      { role: "assistant", content: "plain" },
      { role: "user", content: "c" },
      { role: "assistant", content: "", blocks: [{ type: "redacted_thinking", data: "x" }, { type: "text", text: "two" }] },
      { role: "user", content: "d" },
    ];
    const reply = await send({ kind: "anthropic", api: "anthropic", model: "claude-sonnet-5-5", options: { effort: "high" }, messages: chat });
    expect(reply.effort).toBe("high");
    expect(reply.thinkingBack).toBe(2);
  });

  it("Claude with no effort set: none reported", async () => {
    const reply = await send({ kind: "anthropic", api: "anthropic", model: "claude-sonnet-5-5", options: {}, messages: [{ role: "user", content: "a" }] });
    expect("effort" in reply).toBe(false);
    expect(reply.thinkingBack).toBe(0);
  });
});
