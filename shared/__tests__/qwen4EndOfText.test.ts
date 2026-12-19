import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connection } from "../connections/index";
import type { Purpose } from "../types/index";
import { forgetCapabilities, streamChat } from "../api";

// The Qwen4-only hot fix (llama.ts, qwen4Fields;
// https://github.com/QwenLM/Qwen4/issues/26): every request to a Qwen4 model
// pushes <|endoftext|> (248044) far down, and no other model gets it.

const llama = connection("llama");
const claude = connection("anthropic");
const reply: Purpose = { kind: "reply", round: 0 };
const QWEN4 = "unsloth/Qwen4-35B-A3B-GGUF:Q4_K_XL";
const BIAS = [[248044, -30]];
const fieldsFor = (model: string | undefined, purpose: Purpose = reply, options: any = { thinkingLevel: "default" }) =>
  llama.fields(options, purpose, undefined, undefined, model) as any;

describe("the Qwen4 end-of-text hot fix", () => {
  it("pushes <|endoftext|> down on every request to a Qwen4 model, whatever its purpose or thinking", () => {
    for (const purpose of [reply, { kind: "reply", round: 3 }, { kind: "planStep", round: 1 }, { kind: "stepCheck", round: 0 }, { kind: "background" }] as Purpose[])
      for (const options of [{ thinkingLevel: "default" }, { thinkingLevel: "low" }, {}, undefined])
        expect(fieldsFor(QWEN4, purpose, options).logit_bias).toEqual(BIAS);
    expect(fieldsFor("qwen4-9b").logit_bias).toEqual(BIAS);
  });
  it("leaves the template's arguments as they were", () => {
    expect(fieldsFor(QWEN4).chat_template_kwargs).toEqual(fieldsFor("other").chat_template_kwargs);
  });
  it("sends nothing for any other model, or when the model is not known", () => {
    for (const model of ["unsloth/Qwen3.8-27B-GGUF:Q4_K_M", "Qwen40-7B", "llama-3-8b", "", undefined])
      expect(fieldsFor(model)).not.toHaveProperty("logit_bias");
  });
  it("is never sent by the Anthropic connector", () => {
    const anthropicCaps = { adaptiveThinking: true, efforts: ["high"] } as any;
    expect(claude.fields({ think: true } as any, reply, anthropicCaps, undefined, QWEN4)).not.toHaveProperty("logit_bias");
  });
});

describe("a llama.cpp chat request and the Qwen4 hot fix", () => {
  let bodies: any[];
  beforeEach(() => {
    forgetCapabilities();
    bodies = [];
    vi.stubGlobal("location", { origin: "http://test" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (/\/props\?/.test(u)) return Response.json({});
        if (u.endsWith("/v1/chat/completions")) {
          bodies.push(JSON.parse(String(init?.body ?? "{}")));
          return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
        }
        return Response.json({ data: [] });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const send = async (model: string) => {
    await streamChat({ connectorId: "c1", kind: "llama", api: "openai", model, purpose: reply, options: { thinkingLevel: "default" }, messages: [{ role: "user", content: "hi" }] } as any, () => {}, new AbortController().signal);
    return bodies[bodies.length - 1];
  };

  it("carries the bias to a Qwen4 model and not to another", async () => {
    expect((await send(QWEN4)).logit_bias).toEqual(BIAS);
    expect(await send("unsloth/Qwen3.8-27B-GGUF:Q4_K_M")).not.toHaveProperty("logit_bias");
  });
});
