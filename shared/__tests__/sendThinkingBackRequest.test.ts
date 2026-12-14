import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetCapabilities, streamChat } from "../api";
import type { ChatMessage, Purpose } from "../types/index";

// The request a llama.cpp chat sends: earlier assistant turns carry their
// reasoning (reasoning_content on the OpenAI style, thinking blocks on the
// Anthropic style) only when the model's /props says its template keeps
// thinking, and only for the replies whose thinking the size-based cut keeps
// (the same budget as old tool results). No profile, or false, sends what was
// always sent.

let props: object | undefined;
// Each request's body with the endpoint it went to, so two requests started at
// once (one per API style) never read each other's body.
let bodies: Array<{ path: string; body: any }> = [];
const bodyOf = (path: string) => [...bodies].reverse().find((b) => b.path.endsWith(path))?.body;

// One short Messages reply ("ok"), as server-sent events.
const MESSAGES_STREAM = [
  { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [], model: "m", stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");

beforeEach(() => {
  forgetCapabilities();
  bodies = [];
  props = undefined;
  vi.stubGlobal("location", { origin: "http://test" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (/\/props\?/.test(u)) return props ? Response.json(props) : Response.json({ error: { message: "no" } }, { status: 400 });
      if (u.endsWith("/v1/messages")) {
        bodies.push({ path: "/v1/messages", body: JSON.parse(String(init?.body ?? "{}")) });
        return new Response(MESSAGES_STREAM, { headers: { "content-type": "text/event-stream" } });
      }
      if (u.endsWith("/v1/chat/completions")) {
        bodies.push({ path: "/v1/chat/completions", body: JSON.parse(String(init?.body ?? "{}")) });
        return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({ data: [] });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const history: ChatMessage[] = [
  { role: "user", content: "read it" },
  { role: "assistant", content: "", reasoning: "need the file", toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
  { role: "tool", toolCallId: "c1", content: "text" },
  { role: "assistant", content: "done", reasoning: "all good" },
  { role: "user", content: "thanks" },
];

// A chat reply unless a test says otherwise: thinking goes back only in the
// requests that carry the conversation on, never in a check or background one.
const REPLY: Purpose = { kind: "reply", round: 0 };

async function send(model: string, messages: ChatMessage[], purpose: Purpose = REPLY) {
  await streamChat({ connectorId: "c1", kind: "llama", api: "openai", model, purpose, messages } as any, () => {}, new AbortController().signal);
  return bodyOf("/v1/chat/completions").messages as any[];
}

// The same request on the Anthropic style, so both paths can be checked with
// the same expectations.
async function sendMessages(kind: "llama" | "anthropic", model: string, messages: ChatMessage[], purpose: Purpose = REPLY) {
  await streamChat({ connectorId: "c1", kind, api: "anthropic", model, purpose, messages } as any, () => {}, new AbortController().signal);
  return bodyOf("/v1/messages").messages as any[];
}

// Each path's earlier thinking in sent order: the OpenAI style's
// reasoning_content fields, the Anthropic style's thinking blocks.
function thinkingIn(messages: any[]): string[] {
  return messages.flatMap((m) => {
    if (typeof m.reasoning_content === "string") return [m.reasoning_content];
    return Array.isArray(m.content) ? m.content.filter((b: any) => b.type === "thinking" || b.type === "redacted_thinking").map((b: any) => b.thinking) : [];
  });
}

const withTemplate = (caps: object) => ({ chat_template_caps: caps });

// Both styles, one after the other, so the shared capabilities cache and the
// captured bodies can't be read mid-flight by the other style.
async function bothPromises(model: string, messages: ChatMessage[], purpose: Purpose = REPLY) {
  const openai = await send(model, messages, purpose);
  const anthropic = await sendMessages("llama", model, messages, purpose);
  return { openai, anthropic } as const;
}

describe("a llama.cpp request on both API styles and earlier thinking", () => {
  // The connection decides and each wire only formats it, so the same
  // expectations hold on either style.

  it("sends no reasoning_content when the model has no profile", async () => {
    const sent = await send("none", history);
    expect(JSON.stringify(sent)).not.toContain("reasoning_content");
  });

  it("sends exactly the same when keepsThinking is false as when nothing is known", async () => {
    const unknown = await send("none", history);
    props = withTemplate({ supports_preserve_reasoning: false, supports_tools: true });
    const off = await send("off", history);
    expect(off).toEqual(unknown);
  });

  it("sends no thinking in a check or background request, or when the template does not keep it", async () => {
    props = withTemplate({ supports_preserve_reasoning: true });
    for (const purpose of [{ kind: "background" }, { kind: "stepCheck", round: 0 }, { kind: "verification", round: 0 }] as Purpose[]) {
      for (const [style, sent] of Object.entries(await bothPromises("keeps", history, purpose))) {
        expect(thinkingIn(sent), `${purpose.kind} ${style}`).toEqual([]);
      }
    }
    props = withTemplate({ supports_preserve_reasoning: false });
    for (const [style, sent] of Object.entries(await bothPromises("off", history))) {
      expect(thinkingIn(sent), style).toEqual([]);
    }
  });

  it("sends each reply's reasoning back on both styles when keepsThinking is true, in a reply, a plan step and a side question", async () => {
    props = withTemplate({ supports_preserve_reasoning: true });
    // A short chat: nothing is cut, so replies before the last user message
    // carry their thinking too.
    for (const purpose of [REPLY, { kind: "planStep", round: 0 }, { kind: "aside", round: 0 }] as Purpose[]) {
      for (const [style, sent] of Object.entries(await bothPromises("keeps", history, purpose))) {
        expect(thinkingIn(sent), `${purpose.kind} ${style}`).toEqual(["need the file", "all good"]);
      }
    }
    for (const [style, sent] of Object.entries(await bothPromises("keeps", history.slice(0, 4)))) {
      expect(thinkingIn(sent), style).toEqual(["need the file", "all good"]);
    }
  });

  it("sends each reply's reasoning in the wire's own shape", async () => {
    props = withTemplate({ supports_preserve_reasoning: true });
    const { openai, anthropic } = await bothPromises("keeps", history.slice(0, 4));
    // OpenAI style: reasoning_content on the assistant turns, none elsewhere.
    expect(openai[1].reasoning_content).toBe("need the file");
    expect(openai[3].reasoning_content).toBe("all good");
    expect(openai[0]).not.toHaveProperty("reasoning_content");
    expect(openai[2]).not.toHaveProperty("reasoning_content");
    // Anthropic style: a thinking block in front of the turn's text and calls.
    expect(anthropic[1].content[0]).toEqual({ type: "thinking", thinking: "need the file", signature: "" });
    expect(anthropic[1].content.map((b: any) => b.type)).toEqual(["thinking", "tool_use"]);
    expect(anthropic[3].content.map((b: any) => b.type)).toEqual(["thinking", "text"]);
  });

  // A tool chain since the last user message: four replies, each with its reasoning.
  const chain: ChatMessage[] = [
    { role: "user", content: "first" },
    { role: "assistant", content: "earlier answer", reasoning: "before the user spoke" },
    { role: "user", content: "fix it" },
    ...[1, 2, 3, 4].flatMap((n): ChatMessage[] => [
      { role: "assistant", content: "", reasoning: `thought ${n}`, toolCalls: [{ id: `c${n}`, name: "read_file", arguments: "{}" }] },
      { role: "tool", toolCallId: `c${n}`, content: "text" },
    ]),
  ];

  it("sends thinking on every reply of a short chat, before the last user message too, on both styles", async () => {
    props = withTemplate({ supports_preserve_reasoning: true });
    for (const [style, sent] of Object.entries(await bothPromises("keeps", chain))) {
      expect(thinkingIn(sent), style).toEqual(["before the user spoke", "thought 1", "thought 2", "thought 3", "thought 4"]);
      expect(JSON.stringify(sent), style).toContain("earlier answer");
    }
  });

  // A long chat (one big result, past the 30k start): the cut leaves out the
  // items before the second-to-last user message. Reply A's thinking is one of
  // them and goes; reply B's is under 1,000 characters, so it is not an item and
  // stays; the newer replies' thinking is kept.
  const pad = (label: string) => `${label} ${"x".repeat(1_200)}`;
  const long: ChatMessage[] = [
    { role: "user", content: "first" },
    { role: "assistant", content: "", reasoning: pad("thought A"), toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
    { role: "tool", toolCallId: "c1", content: "y".repeat(130_000) },
    { role: "assistant", content: "earlier answer", reasoning: "thought B" },
    { role: "user", content: "fix it" },
    { role: "assistant", content: "", reasoning: pad("thought C"), toolCalls: [{ id: "c2", name: "read_file", arguments: "{}" }] },
    { role: "tool", toolCallId: "c2", content: "text" },
    { role: "assistant", content: "done", reasoning: pad("thought D") },
    { role: "user", content: "thanks" },
  ];

  it("sends a reply's thinking only when the size-based cut keeps it, on both styles", async () => {
    props = withTemplate({ supports_preserve_reasoning: true });
    for (const [style, sent] of Object.entries(await bothPromises("keeps", long))) {
      expect(thinkingIn(sent).map((t) => t.slice(0, 9)), style).toEqual(["thought B", "thought C", "thought D"]);
      // The reply that lost its thinking still goes with its text and call.
      const text = JSON.stringify(sent);
      expect(text, style).toContain("earlier answer");
      expect(text, style).toContain("c1");
      expect(text, style).not.toContain("thought A");
    }
  });
});

describe("a Claude request and earlier thinking", () => {
  it("never sends an unsigned thinking block; its signed blocks always go back in a reply, and none in a background request", async () => {
    const signed = [
      { type: "thinking" as const, thinking: "Plan.", signature: "sig" },
      { type: "text" as const, text: "done" },
    ];
    const claude: ChatMessage[] = [
      { role: "user", content: "go" },
      { role: "assistant", content: "", reasoning: "unsigned words", toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
      { role: "tool", toolCallId: "c1", content: "text" },
      { role: "assistant", content: "done", reasoning: "Plan.", blocks: signed },
    ];
    const blocks = (sent: any[]) => sent.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b: any) => b.type === "thinking" || b.type === "redacted_thinking");
    const sent = await sendMessages("anthropic", "claude-sonnet-5-5", claude);
    expect(blocks(sent)).toEqual([signed[0]]);
    expect(JSON.stringify(sent)).not.toContain("unsigned words");
    const background = await sendMessages("anthropic", "claude-sonnet-5-5", claude, { kind: "background" });
    expect(blocks(background)).toEqual([]);
    expect(JSON.stringify(background)).not.toContain("unsigned words");
  });
});

describe("a llama.cpp reply and keeping thinking on", () => {
  async function twoRounds(thinkAllSteps?: boolean) {
    bodies = [];
    for (const round of [0, 1]) {
      await streamChat({ connectorId: "c1", kind: "llama", api: "openai", model: "m", options: { think: true }, purpose: { kind: "reply", round }, messages: history, ...(thinkAllSteps === undefined ? {} : { thinkAllSteps }) } as any, () => {}, new AbortController().signal);
    }
    return bodies.map((b) => b.body.chat_template_kwargs.enable_thinking);
  }
  it("thinks on the first request and not after a tool result by default", async () => {
    expect(await twoRounds()).toEqual([true, false]);
    expect(await twoRounds(false)).toEqual([true, false]);
  });
  it("thinks on both requests with the flag on", async () => {
    expect(await twoRounds(true)).toEqual([true, true]);
  });
});
