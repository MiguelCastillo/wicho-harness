import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetCapabilities, streamChat } from "../api";
import type { ChatMessage } from "../types/index";

// The request a llama.cpp chat sends: earlier assistant turns carry their
// reasoning (reasoning_content) only when the model's /props says its
// template keeps thinking. No profile, or false, sends what was always sent.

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

async function send(model: string, sendThinkingBack?: boolean) {
  await streamChat({ connectorId: "c1", kind: "llama", api: "openai", model, purpose: { kind: "reply", round: 0 }, messages: history, ...(sendThinkingBack === undefined ? {} : { sendThinkingBack }) } as any, () => {}, new AbortController().signal);
  return bodies[bodies.length - 1].messages as any[];
}

const withTemplate = (caps: object) => ({ chat_template_caps: caps });

describe("a llama.cpp request and the thinking of earlier turns", () => {
  it("sends no reasoning_content when the model has no profile, flag on", async () => {
    const sent = await send("none", true);
    expect(JSON.stringify(sent)).not.toContain("reasoning_content");
  });

  it("sends exactly the same when keepsThinking is false as when nothing is known, flag on", async () => {
    const unknown = await send("none", true);
    props = withTemplate({ supports_preserve_reasoning: false, supports_tools: true });
    const off = await send("off", true);
    expect(off).toEqual(unknown);
  });

  it("sends no reasoning_content with the flag off or left out, even when keepsThinking is true", async () => {
    props = withTemplate({ supports_preserve_reasoning: true });
    expect(JSON.stringify(await send("keeps", false))).not.toContain("reasoning_content");
    expect(JSON.stringify(await send("keeps"))).not.toContain("reasoning_content");
  });

  it("puts reasoning_content on earlier assistant turns when the flag is on and keepsThinking is true", async () => {
    props = withTemplate({ supports_preserve_reasoning: true });
    const sent = await send("keeps", true);
    expect(sent[1].reasoning_content).toBe("need the file");
    expect(sent[3].reasoning_content).toBe("all good");
    expect(sent[0]).not.toHaveProperty("reasoning_content");
    expect(sent[2]).not.toHaveProperty("reasoning_content");
  });
});

describe("a llama.cpp reply and keeping thinking on", () => {
  async function twoRounds(thinkAllSteps?: boolean) {
    bodies = [];
    for (const round of [0, 1]) {
      await streamChat({ connectorId: "c1", kind: "llama", api: "openai", model: "m", options: { think: true }, purpose: { kind: "reply", round }, messages: history, ...(thinkAllSteps === undefined ? {} : { thinkAllSteps }) } as any, () => {}, new AbortController().signal);
    }
    return bodies.map((b) => b.chat_template_kwargs.enable_thinking);
  }
  it("thinks on the first request and not after a tool result by default", async () => {
    expect(await twoRounds()).toEqual([true, false]);
    expect(await twoRounds(false)).toEqual([true, false]);
  });
  it("thinks on both requests with the flag on", async () => {
    expect(await twoRounds(true)).toEqual([true, true]);
  });
});
