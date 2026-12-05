import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countRequest, forgetCapabilities, streamChat } from "../api";
import { connection } from "../connections";
import { withoutMarkers } from "../connections/llama";
import { toWire } from "../connections/wires/completions";
import { scaleBuckets } from "../harness/index";
import type { ChatMessage, Kind } from "../types/index";

// llama.cpp reserves one image marker per server run (its /props answer calls
// it media_marker). If that exact text is in a request and no image goes with
// it, the server refuses the whole request (HTTP 400 "Failed to tokenize
// prompt"), so a fetched page or pasted text that holds it would break every
// later request of the chat. A llama connection sends the marker as plain
// text instead; the saved chat is never changed, and other vendors and
// requests without the marker go out exactly as before. Checked on the
// request bodies the SDKs send, through the real streamChat.

const MARKER = "<__media_s33ywpNVqzmjtwxOpHLE5hFCgPhsAiss__>";
const PLAIN = "[media marker removed]";

let props: object | undefined;
let bodies: { url: string; body: any }[] = [];

const sse = (events: object[]) => events.map((e: any) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const messagesReply = sse([
  { type: "message_start", message: { id: "m", type: "message", role: "assistant", content: [], model: "m", stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
]);

beforeEach(() => {
  forgetCapabilities();
  bodies = [];
  props = { media_marker: MARKER };
  vi.stubGlobal("location", { origin: "http://test" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (/\/props\?/.test(u)) return Response.json(props);
      if (u.endsWith("/v1/chat/completions")) {
        bodies.push({ url: u, body: JSON.parse(String(init?.body ?? "{}")) });
        return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: {"choices":[{"delta":{}}],"timings":{"cache_n":0,"prompt_n":10,"predicted_n":1}}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
      }
      if (u.endsWith("/v1/messages")) {
        bodies.push({ url: u, body: JSON.parse(String(init?.body ?? "{}")) });
        return new Response(messagesReply, { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({ data: [] });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

// Every kind of text a request carries holds the marker: the user's message,
// the assistant's text, a tool call's result, and the user's next message.
const withMarker = (): ChatMessage[] => [
  { role: "user", content: `please fetch /props ${MARKER} thanks` },
  { role: "assistant", content: `I will fetch it ${MARKER}`, toolCalls: [{ id: "c1", name: "fetch_url", arguments: "{}" }] },
  { role: "tool", toolCallId: "c1", content: `{"media_marker":"${MARKER}","other":1}` },
  { role: "assistant", content: `the marker is ${MARKER}` },
  { role: "user", content: `what did you see? ${MARKER}` },
];
const withoutMarker = (): ChatMessage[] => [
  { role: "user", content: "please fetch /props thanks" },
  { role: "assistant", content: "I will fetch it", toolCalls: [{ id: "c1", name: "fetch_url", arguments: "{}" }] },
  { role: "tool", toolCallId: "c1", content: '{"other":1}' },
  { role: "assistant", content: "nothing special" },
  { role: "user", content: "what did you see?" },
];

async function send(kind: Kind, api: "openai" | "anthropic", model: string, messages: ChatMessage[]) {
  await streamChat({ connectorId: "c1", kind, api, model, purpose: { kind: "reply", round: 0 }, messages } as any, () => {}, new AbortController().signal);
  return bodies[bodies.length - 1].body;
}

describe("llama.cpp's image marker in a request", () => {
  it("is sent as plain text in a tool result, user text and assistant text (Completions wire)", async () => {
    const sent = await send("llama", "openai", "m1", withMarker());
    const text = JSON.stringify(sent.messages);
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain("<__media_");
    const m = sent.messages as any[];
    expect(m[0].content).toBe(`please fetch /props ${PLAIN} thanks`);
    expect(m[1].content).toBe(`I will fetch it ${PLAIN}`);
    expect(m[2].content).toBe(`{"media_marker":"${PLAIN}","other":1}`);
    expect(m[3].content).toBe(`the marker is ${PLAIN}`);
    expect(m[4].content).toBe(`what did you see? ${PLAIN}`);
  });

  it("is sent as plain text on the Messages wire too, which llama.cpp also serves", async () => {
    const sent = await send("llama", "anthropic", "m2", withMarker());
    const text = JSON.stringify(sent.messages);
    expect(text).not.toContain(MARKER);
    expect(text).toContain(PLAIN);
  });

  it("leaves the messages it was given untouched", async () => {
    const saved = withMarker();
    const before = JSON.stringify(saved);
    await send("llama", "openai", "m3", saved);
    expect(JSON.stringify(saved)).toBe(before);
    expect(JSON.stringify(saved)).toContain(MARKER);
  });

  it("is sent unchanged to Anthropic", async () => {
    const sent = await send("anthropic", "anthropic", "claude-sonnet-5-5", withMarker());
    const text = JSON.stringify(sent.messages);
    expect(text).toContain(MARKER);
    expect(text).not.toContain(PLAIN);
  });

  it("is counted in the buckets as the plain text that is sent, not the marker", async () => {
    // A long marker, so a count of the saved text would differ from the sent one.
    const long = `<__media_${"x".repeat(200)}__>`;
    const saved: ChatMessage[] = [
      { role: "system", content: `rules ${long}` },
      { role: "user", content: `see ${long}` },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "fetch_url", arguments: "{}" }] },
      { role: "tool", toolCallId: "c1", content: `{"m":"${long}"}` },
      { role: "user", content: "and now?" },
    ];
    const replaced = saved.map((m) => ({ ...m, content: m.content.split(long).join(PLAIN) }));
    const conn = connection("llama");
    const reply = await streamChat({ connectorId: "c1", kind: "llama", api: "openai", model: "m5", purpose: { kind: "reply", round: 0 }, messages: saved } as any, () => {}, new AbortController().signal);
    const expected = scaleBuckets(countRequest(replaced, undefined, undefined, conn), 10, false).buckets;
    const ofSaved = scaleBuckets(countRequest(saved, undefined, undefined, conn), 10, false).buckets;
    expect(reply.usage!.buckets).toEqual(expected);
    expect(expected).not.toEqual(ofSaved);
    // The conversation size the counts use is the sent text's.
    expect(withoutMarkers(saved, undefined).map((m) => conn.sentChars(m))).toEqual(replaced.map((m) => conn.sentChars(m)));
    expect(conn.sentChars(withoutMarkers(saved, undefined)[1])).toBeLessThan(conn.sentChars(saved[1]));
  });

  it("changes nothing in a request that has no marker", async () => {
    const sent = await send("llama", "openai", "m4", withoutMarker());
    expect(sent.messages).toEqual(withoutMarker().map((m) => toWire(m)));
    expect(JSON.stringify(sent.messages)).not.toContain(PLAIN);
  });
});
