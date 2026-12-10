import { afterEach, describe, expect, it, vi } from "vitest";
import { MODELS, modelAnswer } from "./capabilityFixtures";
import { streamChat } from "../api";
import type { ChatMessage } from "../types/index";
import { toolResultStub } from "../harness/index";

// How heavy one reply's tool results may get before the oldest are left out
// follows the model's context size on every connection (the request's
// contextSize), capped at 80,000 / 40,000 tokens, and stays 30,000 / 10,000
// without a size. On Claude the app still decides the count, and Anthropic is
// told to keep that many.

afterEach(() => vi.unstubAllGlobals());

// One reply that read seven 20k-character files: about 5k tokens each, 35k in all.
const history: ChatMessage[] = [{ role: "system", content: "S" }, { role: "user", content: "read them" }];
for (let i = 0; i < 7; i++) {
  history.push({ role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "read_file", arguments: `{"path":"f${i}"}` }] });
  history.push({ role: "tool", toolCallId: `c${i}`, content: `${i}:`.padEnd(20_000, "x") });
}

const base = { connectorId: "c1", messages: history, clearCount: 0, purpose: { kind: "reply" as const, round: 7 } };

// The same reply, each result with an outline the tool supplied (or, for a chat
// saved before outlines existed, none).
const withOutlines = (outline: boolean): ChatMessage[] => history.map((m) => (m.role === "tool" && outline ? { ...m, outline: `outline of ${m.toolCallId}` } : m));

// The request bodies of the last call.
let sentBodies: any[] = [];
// The usage of the last llama.cpp reply.
let lastUsage: any;

async function llamaSent(extra: object) {
  const requests: any[] = (sentBodies = []);
  vi.stubGlobal("location", { origin: "http://test" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const asked = modelAnswer(String(url instanceof Request ? url.url : url), init?.method);
      if (asked) return asked;
      requests.push(JSON.parse(String(init?.body ?? "{}")));
      const chunks = [{ choices: [{ delta: { content: "ok" } }] }, { choices: [{ delta: {} }], timings: { cache_n: 0, prompt_n: 10, predicted_n: 1 } }];
      return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    }),
  );
  const reply = await streamChat({ ...base, model: "qwen", api: "openai", kind: "llama", ...extra } as any, () => {}, new AbortController().signal);
  lastUsage = reply.usage;
  // How many of the seven results went out whole.
  return requests[0].messages.filter((m: any) => m.role === "tool" && m.content.length === 20_000).length;
}

async function claudeKeep(extra: object) {
  const requests: any[] = (sentBodies = []);
  vi.stubGlobal("location", { origin: "http://test" });
  const events = [
    { type: "message_start", message: { id: "m", type: "message", role: "assistant", content: [], model: "claude-sonnet-5-5", stop_reason: null, stop_sequence: null, usage: { input_tokens: 40, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ];
  const sonnet: any = MODELS["claude-sonnet-5-5"];
  const withClearing = { ...sonnet, capabilities: { ...sonnet.capabilities, context_management: { supported: true, clear_tool_uses_20250919: { supported: true } } } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url instanceof Request ? url.url : url);
      if (/\/v1\/models\/claude-sonnet-5-5$/.test(u) && (init?.method ?? "GET") === "GET") return new Response(JSON.stringify(withClearing));
      const asked = modelAnswer(u, init?.method);
      if (asked) return asked;
      requests.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    }),
  );
  await streamChat({ ...base, model: "claude-sonnet-5-5", api: "anthropic", kind: "anthropic", ...extra } as any, () => {}, new AbortController().signal);
  return requests[0].context_management?.edits?.[0]?.keep?.value as number | undefined;
}

describe("the window of one reply in a request", () => {
  it("llama.cpp with a big context size keeps all seven results whole: 35k is under 40% of 196,608", async () => {
    expect(await llamaSent({ contextSize: 196_608 })).toBe(7);
  });

  it("llama.cpp with no size known leaves out the oldest five, as the fixed 30,000 / 10,000 always did", async () => {
    expect(await llamaSent({})).toBe(2);
  });

  it("llama.cpp with a small context size cuts sooner", async () => {
    // 40% of 40,000 is 16,000 and 20% is 8,000: the cut moves twice, and only the newest result is whole.
    expect(await llamaSent({ contextSize: 40_000 })).toBe(1);
  });

  it("Claude follows the model's context size too: the same count to keep as llama.cpp leaves whole", async () => {
    // Big size: nothing is cut, so no keep count is sent.
    expect(await claudeKeep({ contextSize: 196_608 })).toBeUndefined();
    expect(await claudeKeep({ contextSize: 1_000_000 })).toBeUndefined();
    // 40,000: the cut moves twice and only the newest result stays, as on llama.cpp.
    expect(await claudeKeep({ contextSize: 40_000 })).toBe(1);
  });

  it("Claude with no size known keeps the fixed 30,000 / 10,000: the newest two", async () => {
    expect(await claudeKeep({})).toBe(2);
    expect(await claudeKeep({ contextSize: 0 })).toBe(2);
  });
});

describe("marks worked out from a real count (resultsWindow)", () => {
  // Marks of 12,000 / 6,000 estimated tokens: the cut moves three times over
  // seven results of about 5,000, and only the newest stays whole.
  const marks = { high: 12_000, low: 6_000 };

  it("llama.cpp uses them in place of the share of the context size", async () => {
    expect(await llamaSent({ contextSize: 196_608, resultsWindow: marks })).toBe(1);
  });

  it("Claude is told to keep the same count llama.cpp leaves whole", async () => {
    expect(await claudeKeep({ contextSize: 196_608, resultsWindow: marks })).toBe(1);
  });

  it("reports the estimated tokens of the results it sent whole, for the next round", async () => {
    await llamaSent({ contextSize: 196_608, resultsWindow: marks });
    expect(lastUsage.keptResultTokens).toBe(5_000);
    await llamaSent({ contextSize: 196_608 });
    expect(lastUsage.keptResultTokens).toBe(35_000);
  });
});

describe("the outline of a result left out", () => {
  const notes = () => sentBodies[0].messages.filter((m: any) => m.role === "tool" && m.content.startsWith("[Removed to save space")).map((m: any) => m.content as string);

  it("llama.cpp puts the outline the tool supplied into the note that replaces the result", async () => {
    expect(await llamaSent({ messages: withOutlines(true) })).toBe(2);
    const out = notes();
    expect(out).toHaveLength(5);
    expect(out[0]).toContain("the result of read_file (20000 characters)");
    expect(out[0]).toContain("What it held, in outline: outline of c0");
    expect(out[4]).toContain("outline of c4");
  });

  it("a chat saved before outlines existed gets the plain note, as before", async () => {
    await llamaSent({ messages: withOutlines(false) });
    const out = notes();
    expect(out).toHaveLength(5);
    expect(out.every((n: string) => !n.includes("What it held"))).toBe(true);
    expect(out[0]).toBe(toolResultStub("read_file", 20_000));
  });

  it("results kept whole carry no outline", async () => {
    await llamaSent({ messages: withOutlines(true) });
    const whole = sentBodies[0].messages.filter((m: any) => m.role === "tool" && m.content.length === 20_000);
    expect(whole).toHaveLength(2);
    expect(JSON.stringify(whole)).not.toContain("outline");
  });

  it("Claude's request has no outline: the keep count is the same and the body never mentions it", async () => {
    const without = await claudeKeep({});
    expect(await claudeKeep({ messages: withOutlines(true) })).toBe(without);
    expect(JSON.stringify(sentBodies[0])).not.toContain("outline of");
  });
});
