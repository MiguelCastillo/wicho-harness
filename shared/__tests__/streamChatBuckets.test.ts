import { afterEach, describe, expect, it, vi } from "vitest";
import { modelAnswer } from "./capabilityFixtures";
import { countRequest, streamChat } from "../api";
import type { ChatMessage } from "../types/index";
import { countBuckets, scaleBuckets, toolResultSizes } from "../harness/index";
import { toolResultStub } from "../harness/index";
import { connection } from "../connections";

const llama = connection("llama");
const claude = connection("anthropic");

const removedNote = toolResultStub("load_skill", 800);

// streamChat counts the request it really sends, in buckets, and returns them
// with the usage. Background callers (naming, checks, reports) simply ignore them.

function serve(promptTokens = 10) {
  const requests: any[] = [];
  vi.stubGlobal("location", { origin: "http://test" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const asked = modelAnswer(String(url instanceof Request ? url.url : url), init?.method);
      if (asked) return asked;
      requests.push(JSON.parse(String(init?.body ?? "{}")));
      const chunks = [{ choices: [{ delta: { content: "ok" } }] }, { choices: [{ delta: {} }], timings: { cache_n: 0, prompt_n: promptTokens, predicted_n: 1 } }];
      return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    }),
  );
  return requests;
}
afterEach(() => vi.unstubAllGlobals());

const tool = { type: "function", function: { name: "read_file", description: "Read a file", parameters: { type: "object" } } };
const base = { connectorId: "c1", model: "qwen", api: "openai" as const, kind: "llama" as const, purpose: { kind: "reply" as const, round: 0 } };
const run = (req: object) => streamChat({ ...base, ...req } as any, () => {}, new AbortController().signal);

const history: ChatMessage[] = [
  { role: "system", content: "S".repeat(400) },
  { role: "user", content: "hi" },
  { role: "assistant", content: "", toolCalls: [{ id: "k1", name: "load_skill", arguments: "{}" }] },
  { role: "tool", toolCallId: "k1", content: "K".repeat(800) },
  { role: "assistant", content: "done", cutOff: true },
  { role: "user", content: "go on" },
];

describe("streamChat counts what it sends", () => {
  it("counts the list after cut-off replies were dropped, not the one it was handed", async () => {
    serve();
    const reply = await run({ messages: history, tools: [tool] });
    const sent = history.filter((m) => !m.cutOff);
    // The reply reports a prompt of 10 tokens; the estimates are scaled to it.
    expect(reply.usage!.buckets).toEqual(scaleBuckets(countRequest(sent, [tool], undefined, llama), 10, false).buckets);
    expect(reply.usage!.buckets).not.toEqual(scaleBuckets(countRequest(history, [tool], undefined, llama), 10, false).buckets);
    expect(reply.usage!.buckets!.skills).toBeGreaterThan(0);
    expect(reply.usage!.buckets!.system).toBeGreaterThan(0);
  });

  it("counts a skill the app replaced by the removed note as the note's size", () => {
    const replaced: ChatMessage[] = history.map((m) => (m.role === "tool" ? { ...m, content: removedNote } : m));
    const b = countRequest(replaced, undefined, undefined, llama);
    expect(b.skills).toBe(countBuckets("", undefined, [{ role: "assistant", content: "", toolCalls: [{ id: "k1", name: "load_skill" }] }, { role: "tool", toolCallId: "k1", content: removedNote }]).skills);
  });

  it("keeps the earlier tools figure when the request carries no tool definitions", async () => {
    serve();
    const first = await run({ messages: history.slice(0, 2), tools: [tool] });
    const tools = first.usage!.buckets!.tools;
    expect(tools).toBeGreaterThan(0);
    const last = await run({ messages: history.slice(0, 2), toolsTokens: tools });
    expect(last.usage!.buckets!.tools).toBe(tools);
    const none = await run({ messages: history.slice(0, 2) });
    expect(none.usage!.buckets!.tools).toBe(0);
  });

  it("scaled rows add up to contextTokens minus outputTokens", async () => {
    serve(300);
    const u = (await run({ messages: history, tools: [tool] })).usage!;
    const b = u.buckets!;
    expect(b.system + b.tools + b.skills + b.conversation).toBe(u.contextTokens - u.outputTokens!);
    expect(u.scale).toBeGreaterThan(0);
    expect(u.toolsInRequest).toBe(true);
  });

  it("a request without tool definitions keeps the earlier tools figure and does not rescale it", async () => {
    serve(100);
    const u = (await run({ messages: history.slice(0, 2), toolsTokens: 777 })).usage!;
    const b = u.buckets!;
    expect(b.tools).toBe(777);
    expect(u.toolsInRequest).toBe(false);
    expect(b.system + b.skills + b.conversation).toBe(u.contextTokens - u.outputTokens!);
  });

  it("a reply without contextTokens stays unscaled with no factor", async () => {
    vi.stubGlobal("location", { origin: "http://test" });
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const asked = modelAnswer(String(url instanceof Request ? url.url : url), init?.method);
      if (asked) return asked;
      const chunks = [{ choices: [{ delta: { content: "ok" } }] }, { choices: [{ delta: {} }], usage: {} }];
      return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    }));
    const u = (await run({ messages: history.slice(0, 2), tools: [tool] })).usage;
    if (u) {
      expect(u).not.toHaveProperty("scale");
      expect(u.buckets).toEqual(countRequest(history.slice(0, 2), [tool], undefined, llama));
    }
  });

  it("takes Claude's clearing off before scaling, so the rows still add up to the real prompt", async () => {
    vi.stubGlobal("location", { origin: "http://test" });
    const events = [
      { type: "message_start", message: { id: "m", type: "message", role: "assistant", content: [], model: "claude-sonnet-5-5", stop_reason: null, stop_sequence: null, usage: { input_tokens: 400, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 }, context_management: { applied_edits: [{ type: "clear_tool_uses_20250919", cleared_tool_uses: 1, cleared_input_tokens: 190 }] } },
      { type: "message_stop" },
    ];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const asked = modelAnswer(String(url instanceof Request ? url.url : url), init?.method);
      if (asked) return asked;
      return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    }));
    const msgs = history.filter((m) => !m.cutOff);
    const u = (await streamChat({ ...base, kind: "anthropic", api: "anthropic", model: "claude-sonnet-5-5", messages: msgs, tools: [tool] } as any, () => {}, new AbortController().signal)).usage!;
    const counted = countRequest(msgs, [tool], undefined, claude);
    const results = toolResultSizes(msgs.filter((m) => m.role !== "system").map((m) => ({ ...m, sentChars: claude.sentChars(m) })));
    const cleared = claude.accountClearing(counted, results, 1);
    expect(cleared.skills).toBeLessThan(counted.skills);
    expect(u.buckets).toEqual(scaleBuckets(cleared, u.contextTokens - u.outputTokens!, false).buckets);
    expect(u.buckets).not.toEqual(scaleBuckets(counted, u.contextTokens - u.outputTokens!, false).buckets);
    const b = u.buckets!;
    expect(b.system + b.tools + b.skills + b.conversation).toBe(u.contextTokens - u.outputTokens!);
  });

  it("counts a user message with its update and note", () => {
    const b = countRequest([{ role: "user", content: "a", update: "b".repeat(40), note: "c".repeat(40) }], undefined, undefined, llama);
    expect(b.conversation).toBe(countBuckets("", undefined, [{ role: "user", content: "a\n\n" + "b".repeat(40) + "\n\n" + "c".repeat(40) }]).conversation);
  });

  it("leaves callers that never read buckets unaffected: the reply is the same besides the buckets", async () => {
    serve();
    const reply = await run({ purpose: { kind: "background" }, messages: [{ role: "user", content: "name it" }] });
    const { buckets, scale, ...rest } = reply.usage!;
    expect(buckets).toBeDefined();
    expect(scale).toBeDefined();
    expect(rest).toMatchObject({ contextTokens: 11, promptTokens: 10, inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, toolsInRequest: false });
    expect(reply.toolCalls).toEqual([]);
  });
});

describe("a reply that kept its Claude blocks is counted as they are sent", () => {
  const blocks: any[] = [
    { type: "thinking", thinking: "T".repeat(4000), signature: "sig" },
    { type: "text", text: "hello" },
    { type: "tool_use", id: "k1", name: "read_file", input: { path: "a" } },
  ];
  const withBlocks: ChatMessage = { role: "assistant", content: "hello", blocks, toolCalls: [{ id: "k1", name: "read_file", arguments: '{"path":"a"}' }] };
  const { blocks: _b, ...plain } = withBlocks;

  it("Claude counts the saved blocks, thinking included, and not the text plus calls", () => {
    const b = countRequest([withBlocks], undefined, undefined, claude);
    const flat = countRequest([plain], undefined, undefined, claude);
    expect(b.conversation).toBeGreaterThanOrEqual(1000);
    expect(flat.conversation).toBeLessThan(20);
  });

  it("Claude counts a reply without blocks as text plus calls", () => {
    expect(countRequest([plain], undefined, undefined, claude)).toEqual(countRequest([plain], undefined, undefined, llama));
  });

  it("llama.cpp never counts blocks", () => {
    expect(countRequest([withBlocks], undefined, undefined, llama)).toEqual(countRequest([plain], undefined, undefined, llama));
  });
});
