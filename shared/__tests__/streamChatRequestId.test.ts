import { afterEach, describe, expect, it, vi } from "vitest";
import { modelAnswer } from "./capabilityFixtures";
import { streamChat } from "../api";

// The proxy sends each model reply's request id in a response header (the same
// id its server log line carries). The reply reader of each wire hands it back
// with the reply, so a saved reply can be found in the log.

// Messages events name their type on an `event:` line too, which its SDK needs.
const sse = (events: any[]) => events.map((e) => `${e.type ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`).join("");

const COMPLETIONS = sse([{ choices: [{ delta: { content: "ok" } }] }, { choices: [{ delta: {}, finish_reason: "stop" }], timings: { cache_n: 0, prompt_n: 10, predicted_n: 1 } }]);
const MESSAGES = sse([
  { type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: "qwen", content: [], usage: { input_tokens: 10, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
]);

// A server whose replies carry `headers` (a model server, behind the proxy).
function serve(body: string, headers: Record<string, string>) {
  vi.stubGlobal("location", { origin: "http://test" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const asked = modelAnswer(String(url instanceof Request ? url.url : url), init?.method);
      if (asked) return asked;
      return new Response(body, { headers: { "content-type": "text/event-stream", ...headers } });
    }),
  );
}
afterEach(() => vi.unstubAllGlobals());

const base = { connectorId: "c1", model: "qwen", kind: "llama" as const, messages: [{ role: "user" as const, content: "hi" }], purpose: { kind: "reply" as const, round: 0 } };
const run = (api: "openai" | "anthropic") => streamChat({ ...base, api } as any, () => {}, new AbortController().signal);

// Why the reply ended and whether the request asked for thinking come back
// with it too, to be saved with the reply.
describe("a reply's stop reason and thinking", () => {
  const ask = (api: "openai" | "anthropic", round: number) =>
    streamChat({ ...base, api, options: { thinkingLevel: "default" }, purpose: { kind: "reply", round } } as any, () => {}, new AbortController().signal);

  it("come back with a Completions reply: the finish reason, thinking on in the first round and after it", async () => {
    serve(COMPLETIONS, {});
    expect(await ask("openai", 0)).toMatchObject({ stopReason: "stop", thinking: true });
    expect(await ask("openai", 1)).toMatchObject({ stopReason: "stop", thinking: true });
  });

  it("come back with a Messages reply: the stop reason, thinking on in the first round and after it", async () => {
    serve(MESSAGES, {});
    expect(await ask("anthropic", 0)).toMatchObject({ stopReason: "end_turn", thinking: true });
    expect(await ask("anthropic", 1)).toMatchObject({ stopReason: "end_turn", thinking: true });
  });

  it("say thinking off when the settings have thinking off", async () => {
    serve(COMPLETIONS, {});
    expect((await run("openai")).thinking).toBe(false);
  });
});

describe("a reply's request id", () => {
  it("comes back with a Completions reply, next to its usage", async () => {
    serve(COMPLETIONS, { "x-wicho-request": "mx4x6at7on" });
    const reply = await run("openai");
    expect(reply.requestId).toBe("mx4x6at7on");
    expect(reply.usage).toMatchObject({ inputTokens: 10, outputTokens: 1 });
  });

  it("comes back with a Messages reply, next to its usage", async () => {
    serve(MESSAGES, { "x-wicho-request": "mx4x6at7on" });
    const reply = await run("anthropic");
    expect(reply.requestId).toBe("mx4x6at7on");
    expect(reply.usage).toMatchObject({ inputTokens: 10, outputTokens: 1 });
  });

  it("is left out when the answer carries none", async () => {
    serve(COMPLETIONS, {});
    expect("requestId" in (await run("openai"))).toBe(false);
    serve(MESSAGES, {});
    expect("requestId" in (await run("anthropic"))).toBe(false);
  });
});
