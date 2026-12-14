import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODELS } from "./capabilityFixtures";
import { forgetCapabilities, streamChat } from "../api";
import { STEP_CONTINUE_NOTE, stepHistory, thinkingId } from "../harness/index";
import type { ChatMessage, ChatReply } from "../types/index";

// A request counts thinking in the tool results' budget only when the
// connection says it goes back as plain text (thinkingBack's form "plain"):
// llama.cpp with the setting on and a template that keeps it. Off, or a
// template that doesn't, or Claude's signed thinking: results alone, as before.
// What the request reports as kept (keptResultTokens) follows the same items.

let props: object | undefined;
let bodies: any[] = [];
// What the completions endpoint streams back; a test can set it to build the
// reply from the request it just got (e.g. an id the request's notes name).
let responseFor: ((body: any) => string) | undefined;

const sse = (events: any[]) => events.map((e) => `${e.type ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`).join("");
const COMPLETIONS = [{ choices: [{ delta: { content: "ok" } }] }, { choices: [{ delta: {} }], timings: { cache_n: 0, prompt_n: 10, predicted_n: 1 } }]
  .map((c) => `data: ${JSON.stringify(c)}\n\n`)
  .join("");

// A reply that calls the given tools, with usage like the fixed one above.
const toolCalls = (calls: { name: string; arguments: string }[]) => {
  const chunks: any[] = calls.map((c, i) => ({ choices: [{ delta: { tool_calls: [{ index: i, id: `call_${i}`, function: { name: c.name, arguments: c.arguments } }] } }] }));
  chunks.push({ choices: [{ delta: {}, finish_reason: "tool_calls" }], timings: { cache_n: 0, prompt_n: 10, predicted_n: 1 } });
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("");
};
const MESSAGES = sse([
  { type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: "m", content: [], usage: { input_tokens: 10, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
]);

beforeEach(() => {
  forgetCapabilities();
  props = undefined;
  bodies = [];
  responseFor = undefined;
  vi.stubGlobal("location", { origin: "http://test" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url instanceof Request ? url.url : url);
      if (/\/props\?/.test(u)) return props ? Response.json(props) : Response.json({ error: { message: "no" } }, { status: 400 });
      const model = /\/v1\/models\/([^/?]+)$/.exec(u);
      if (model) return Response.json(MODELS[decodeURIComponent(model[1])] ?? {});
      if (u.endsWith("/v1/chat/completions")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        bodies.push(body);
        return new Response(responseFor ? responseFor(body) : COMPLETIONS, { headers: { "content-type": "text/event-stream" } });
      }
      if (u.endsWith("/v1/messages")) {
        bodies.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(MESSAGES, { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({ data: [] });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

// One reply of seven rounds, each thinking 20,000 characters and reading a
// 20,000-character file: 5k estimated tokens each, 35k of results and 35k of
// thinking.
const history: ChatMessage[] = [{ role: "user", content: "read them" }];
for (let i = 0; i < 7; i++) {
  history.push({ role: "assistant", content: "", reasoning: `${i}:`.padEnd(20_000, "t"), toolCalls: [{ id: `c${i}`, name: "read_file", arguments: "{}" }] });
  history.push({ role: "tool", toolCallId: `c${i}`, content: `${i}:`.padEnd(20_000, "x") });
}

const keeps = { chat_template_caps: { supports_preserve_reasoning: true } };

const llama = (req: object): Promise<ChatReply> =>
  streamChat({ connectorId: "c1", kind: "llama", api: "openai", model: "q", purpose: { kind: "reply", round: 7 }, messages: history, clearCount: 0, ...req } as any, () => {}, new AbortController().signal);

// How many of the seven results went out whole.
const wholeResults = () => bodies[0].messages.filter((m: any) => m.role === "tool" && m.content.length === 20_000).length;

describe("thinking in the cut of one request", () => {
  it("plain (llama.cpp, template keeps it): kept thinking counts as kept, not as fixed", async () => {
    props = keeps;
    const reply = await llama({ contextSize: 196_608 });
    // 70k of items is under the start line of 196,608: nothing is cut, and all of it is reported kept.
    expect(wholeResults()).toBe(7);
    expect(reply.usage!.keptResultTokens).toBe(70_000);
  });

  it("plain: the thinking's weight moves the cut where results alone would not", async () => {
    props = keeps;
    // The start line of 80,000 is 64,000: 35k of results stays under it, 70k of items does not.
    await llama({ contextSize: 80_000 });
    expect(wholeResults()).toBeLessThan(7);
    bodies = [];
    props = { chat_template_caps: { supports_preserve_reasoning: false } };
    forgetCapabilities();
    await llama({ model: "q2", contextSize: 80_000 });
    expect(wholeResults()).toBe(7);
  });

  it("none (a template that doesn't keep thinking): results alone, as before", async () => {
    props = { chat_template_caps: { supports_preserve_reasoning: false } };
    expect((await llama({ model: "q2", contextSize: 196_608 })).usage!.keptResultTokens).toBe(35_000);
  });

  it("plain: an old thinking with no spot for its note is sent and counted as kept, not as fixed", async () => {
    props = keeps;
    // The reply's only result is a skill's: the note has nowhere to go, so the
    // reasoning stays even though the cut's one oldest item is it.
    const messages: ChatMessage[] = [
      { role: "user", content: "go" },
      { role: "assistant", content: "", reasoning: "n".padEnd(20_000, "t"), toolCalls: [{ id: "k", name: "load_skill", arguments: "{}" }] },
      { role: "tool", toolCallId: "k", content: "s".padEnd(4_000, "x") },
    ];
    const reply = await llama({ contextSize: 196_608, messages, clearCount: 1 });
    expect(JSON.stringify(bodies[0].messages)).toContain("n".padEnd(20_000, "t"));
    expect(reply.usage!.keptResultTokens).toBe(5_000 + 1_000);
  });

  it("signed (Claude): unchanged, results alone", async () => {
    const reply = await streamChat(
      { connectorId: "c1", kind: "anthropic", api: "anthropic", model: "claude-sonnet-5-5", purpose: { kind: "reply", round: 7 }, messages: history, clearCount: 0, contextSize: 196_608 } as any,
      () => {},
      new AbortController().signal,
    );
    expect(reply.usage!.keptResultTokens).toBe(35_000);
  });
});

describe("read-backs of dropped thinking are counted on the reply", () => {
  // The ids the request's own notes name, in order: whatever the cut dropped.
  const noteIds = (body: any) => [...JSON.stringify(body.messages).matchAll(/id (th-[0-9a-f]{16})\)/g)].map((m) => m[1]);

  it("a read_thinking call for a dropped id counts, on the reply and in its usage", async () => {
    props = keeps;
    responseFor = (body) => {
      const ids = noteIds(body);
      expect(ids.length).toBeGreaterThan(0);
      return toolCalls([{ name: "read_thinking", arguments: JSON.stringify({ id: ids[0] }) }]);
    };
    const reply = await llama({ contextSize: 80_000 });
    expect(reply.thinkingReads).toBe(1);
    expect(reply.usage!.thinkingReads).toBe(1);
  });

  it("0 when the call names an id the request didn't drop, or another tool is called", async () => {
    props = keeps;
    responseFor = () => toolCalls([{ name: "read_thinking", arguments: JSON.stringify({ id: "th-0000000000000000" }) }]);
    expect((await llama({ contextSize: 80_000 })).thinkingReads).toBe(0);
    responseFor = () => toolCalls([{ name: "read_file", arguments: JSON.stringify({ path: "f" }) }]);
    expect((await llama({ contextSize: 80_000 })).thinkingReads).toBe(0);
  });

  it("not recorded on a reply that makes no calls", async () => {
    props = keeps;
    const reply = await llama({ contextSize: 80_000 });
    expect("thinkingReads" in reply).toBe(false);
  });
});

// A plan step has no turn's count: after a retry note its first reply's items
// are cut across the whole history (wholeCount in toolResults.ts). The cut
// first-reply result gets its note and the cut thinking its id note, the same
// way a chat's cut does, and a read_thinking of that id is a read-back.
describe("a retried plan step: the first reply's cut items get their notes", () => {
  const step: ChatMessage[] = [
    { role: "user", content: "Do step 3" },
    ...history.slice(1),
    { role: "user", content: "The check said the step isn't done; finish it." },
    { role: "assistant", content: "", toolCalls: [{ id: "light", name: "read_file", arguments: "{}" }] },
    { role: "tool", toolCallId: "light", content: "l".padEnd(6_000, "x") },
  ];
  const noteIds = (body: any) => [...JSON.stringify(body.messages).matchAll(/id (th-[0-9a-f]{16})\)/g)].map((m) => m[1]);

  it("no turn's count: the first result is a note, the first thinking an id note, the newest stay whole", async () => {
    props = keeps;
    responseFor = (body) => toolCalls([{ name: "read_thinking", arguments: JSON.stringify({ id: noteIds(body)[0] }) }]);
    const reply = await llama({ contextSize: 80_000, messages: step, clearCount: undefined });
    const sent = bodies[0].messages;
    const first = sent.find((m: any) => m.role === "tool" && m.tool_call_id === "c0");
    expect(first.content).toContain("[Removed to save space: the result of read_file");
    expect(JSON.stringify(sent)).not.toContain("0:".padEnd(20_000, "t"));
    expect(noteIds(bodies[0]).length).toBeGreaterThan(0);
    expect(reply.thinkingReads).toBe(1);
    // The newest items are kept: the light reply's result and the last read.
    expect(sent.find((m: any) => m.tool_call_id === "light").content).toBe("l".padEnd(6_000, "x"));
    expect(sent.find((m: any) => m.tool_call_id === "c6").content).toBe("6:".padEnd(20_000, "x"));
  });

  // A step whose stepContext is "compact" compacts instead (shared/harness/compact.ts):
  // its requests carry keepAll and cut nothing, the same history included.
  it("keepAll: nothing is cut, every result and thinking goes whole", async () => {
    props = keeps;
    const reply = await llama({ contextSize: 80_000, messages: step, clearCount: undefined, keepAll: true });
    const sent = JSON.stringify(bodies[0].messages);
    expect(sent).not.toContain("[Removed to save space");
    expect(noteIds(bodies[0])).toEqual([]);
    for (let i = 0; i < 7; i++) {
      expect(sent).toContain(`${i}:`.padEnd(20_000, "x"));
      expect(sent).toContain(`${i}:`.padEnd(20_000, "t"));
    }
    expect(reply.usage!.clearedResults ?? 0).toBe(0);
  });
});

// After a step's own compaction it is sent from its summary on (stepHistory in
// shared/harness/compact.ts). When such a request is cut (the compaction after
// it failed, so that one request is cut as in trim mode), the items after the
// summary get their notes and ids as any others, and a read-back still counts.
describe("a step sent from its summary: the cut items after it get their notes", () => {
  const rounds = (tag: string): ChatMessage[] =>
    Array.from({ length: 7 }, (_, i) => [
      { role: "assistant", content: "", reasoning: `${tag}${i}:`.padEnd(20_000, "t"), toolCalls: [{ id: `${tag}${i}`, name: "read_file", arguments: "{}" }], planStep: "s1" },
      { role: "tool", toolCallId: `${tag}${i}`, content: `${tag}${i}:`.padEnd(20_000, "x"), planStep: "s1" },
    ] as ChatMessage[]).flat();
  const saved: ChatMessage[] = [
    { role: "user", content: "Do step 3", planStep: "s1" },
    ...rounds("old"),
    { role: "user", content: "Summarize.", compaction: true, planStep: "s1" },
    { role: "assistant", content: "The summary.", compaction: true, planStep: "s1" },
    ...rounds("new"),
  ];
  const noteIds = (body: any) => [...JSON.stringify(body.messages).matchAll(/id (th-[0-9a-f]{16})\)/g)].map((m) => m[1]);

  it("nothing before the summary is sent; the oldest after it are notes with ids of their thinking", async () => {
    props = keeps;
    responseFor = (body) => toolCalls([{ name: "read_thinking", arguments: JSON.stringify({ id: noteIds(body)[0] }) }]);
    const reply = await llama({ contextSize: 80_000, messages: stepHistory(saved, "s1"), clearCount: undefined });
    const sent = bodies[0].messages;
    const text = JSON.stringify(sent);
    expect(text).not.toContain("old0:");
    expect(text).toContain("The summary.");
    expect(text).toContain(STEP_CONTINUE_NOTE);
    expect(sent.find((m: any) => m.tool_call_id === "new0").content).toContain("[Removed to save space: the result of read_file");
    const ids = noteIds(bodies[0]);
    expect(ids.length).toBeGreaterThan(0);
    const after = new Set(saved.slice(-14).flatMap((m) => (m.reasoning ? [thinkingId(m.reasoning)] : [])));
    expect(ids.every((id) => after.has(id))).toBe(true);
    expect(reply.thinkingReads).toBe(1);
    expect(sent.find((m: any) => m.tool_call_id === "new6").content).toBe("new6:".padEnd(20_000, "x"));
  });
});
