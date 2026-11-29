import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetCapabilities, streamChat } from "../api";
import type { ChatMessage } from "../types/index";
import { connection } from "../connections";

// A model whose template says it can't take tools is sent none. Only a plain
// false does it; unknown and true send them as always. No real model that
// says false has been seen (the test server's two both say true), so these
// are checked with made-up /props answers only.

let props: object | undefined;
let bodies: any[] = [];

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
      if (u.endsWith("/v1/chat/completions")) {
        bodies.push(JSON.parse(String(init?.body ?? "{}")));
        const chunks = [{ choices: [{ delta: { content: "ok" } }] }, { choices: [{ delta: {} }], timings: { cache_n: 0, prompt_n: 100, predicted_n: 1 } }];
        return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({ data: [] });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const tool = { type: "function", function: { name: "read_file", description: "Read a file", parameters: { type: "object" } } };
const messages: ChatMessage[] = [{ role: "system", content: "S".repeat(400) }, { role: "user", content: "hi" }];

async function send(model: string, extra: object = {}) {
  const reply = await streamChat({ connectorId: "c1", kind: "llama", api: "openai", model, purpose: { kind: "reply", round: 0 }, messages, tools: [tool], ...extra } as any, () => {}, new AbortController().signal);
  return { body: bodies[bodies.length - 1], reply };
}

describe("withholdsTools", () => {
  it("is true only for a plain false", () => {
    const llama = connection("llama");
    expect(llama.withholdsTools({ adaptiveThinking: false, efforts: [], template: { takesTools: false } })).toBe(true);
    expect(llama.withholdsTools({ adaptiveThinking: false, efforts: [], template: { takesTools: true } })).toBe(false);
    expect(llama.withholdsTools({ adaptiveThinking: false, efforts: [], template: {} })).toBe(false);
    expect(llama.withholdsTools({ adaptiveThinking: false, efforts: [] })).toBe(false);
    expect(llama.withholdsTools(undefined)).toBe(false);
  });
  it("is false for Claude, whatever the template field says", () => {
    expect(connection("anthropic").withholdsTools({ adaptiveThinking: false, efforts: [], template: { takesTools: false } })).toBe(false);
  });
});

describe("a llama.cpp request and the tool list", () => {
  it("sends no tools when the template says it can't take them", async () => {
    props = { chat_template_caps: { supports_tools: false } };
    const { body } = await send("no-tools");
    expect(body).not.toHaveProperty("tools");
  });
  it("sends the tools when the template says it takes them", async () => {
    props = { chat_template_caps: { supports_tools: true } };
    expect((await send("tools")).body.tools).toEqual([tool]);
  });
  it("sends the tools when nothing is known (no answer, or no field)", async () => {
    expect((await send("unknown")).body.tools).toEqual([tool]);
    props = { chat_template_caps: { supports_preserve_reasoning: false } };
    expect((await send("no-field")).body.tools).toEqual([tool]);
  });
  it("counts no tools when they were withheld, not the figure from the round before", async () => {
    props = { chat_template_caps: { supports_tools: false } };
    const { body, reply } = await send("no-tools", { tools: undefined, toolsTokens: 500 });
    expect(body).not.toHaveProperty("tools");
    expect(reply.usage!.buckets!.tools).toBe(0);
    expect(reply.usage!.toolsInRequest).toBe(false);
  });
  it("counts the tools when they were sent", async () => {
    props = { chat_template_caps: { supports_tools: true } };
    const { reply } = await send("tools");
    expect(reply.usage!.buckets!.tools).toBeGreaterThan(0);
    expect(reply.usage!.toolsInRequest).toBe(true);
  });
});
