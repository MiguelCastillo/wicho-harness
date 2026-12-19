import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QWEN_PROPS } from "./capabilityFixtures";
import { connection, readProps } from "../connections/index";
import type { Purpose } from "../types/index";
import { forgetCapabilities, streamChat } from "../api";

// The model's thinking level (thinkingLevel, saved per model): the llama
// connector turns thinking on for any level, and sends a reasoning effort only
// with thinking on and only when the model's own template lists it. Default
// asks for medium (DEFAULT_EFFORT); None (no level) is thinking off. The old
// Think switch is not read, and the connector-wide reasoningEffort preference
// is gone: no request carries it.

const llama = connection("llama");
const claude = connection("anthropic");
const withLevels = (levels: unknown) => readProps({ ...QWEN_PROPS, chat_template_caps: { ...QWEN_PROPS.chat_template_caps, reasoning_effort_levels: levels } });
const caps = withLevels(["low", "medium", "xhigh"]);
const reply: Purpose = { kind: "reply", round: 0 };
const kwargs = (options: any, purpose: Purpose, c: any) => (llama.fields(options, purpose, c) as any).chat_template_kwargs;
const level = (thinkingLevel: string) => ({ thinkingLevel });
const OFF = { enable_thinking: false };
const ON = { enable_thinking: true };

describe("the llama connector and the model's thinking level", () => {
  it("None (no level saved, or an empty one) sends thinking off and no effort", () => {
    for (const options of [undefined, {}, { thinkingLevel: "" }, { thinkingLevel: undefined }])
      for (const c of [caps, withLevels([]), undefined]) expect(kwargs(options, reply, c)).toEqual(OFF);
  });
  it("Default sends medium when the template lists it", () => {
    expect(kwargs(level("default"), reply, caps)).toEqual({ ...ON, reasoning_effort: "medium" });
  });
  it("Default sends thinking on with no effort when the template does not list medium, or lists nothing (Qwen)", () => {
    expect(kwargs(level("default"), reply, withLevels(["low", "xhigh"]))).toEqual(ON);
    expect(kwargs(level("default"), reply, withLevels([]))).toEqual(ON);
  });
  it("a level the template lists is sent as saved", () => {
    expect(kwargs(level("low"), reply, caps)).toEqual({ ...ON, reasoning_effort: "low" });
    expect(kwargs(level("medium"), reply, caps)).toEqual({ ...ON, reasoning_effort: "medium" });
    expect(kwargs(level("xhigh"), reply, caps)).toEqual({ ...ON, reasoning_effort: "xhigh" });
  });
  it("a level the template does not list sends thinking on and no effort, never swapped for medium (the server answers 500 to it)", () => {
    expect(kwargs(level("high"), reply, caps)).toEqual(ON);
    expect(kwargs(level("low"), reply, withLevels([]))).toEqual(ON);
  });
  it("with unknown capabilities (model not loaded), Default or a level turns thinking on with no effort", () => {
    for (const c of [undefined, readProps({})]) {
      expect(kwargs(level("default"), reply, c)).toEqual(ON);
      expect(kwargs(level("low"), reply, c)).toEqual(ON);
    }
  });
  it("background calls never think, whatever level is saved", () => {
    for (const options of [level("default"), level("low"), level("high"), {}])
      expect(kwargs(options, { kind: "background" }, caps)).toEqual(OFF);
  });
  it("sends the same thinking and effort on a tool round, a plan step and a step check as on the first request", () => {
    for (const options of [level("low"), level("default"), level("high"), {}])
      for (const purpose of [{ kind: "reply", round: 1 }, { kind: "planStep", round: 2 }, { kind: "stepCheck", round: 1 }] as Purpose[])
        expect(kwargs(options, purpose, caps)).toEqual(kwargs(options, reply, caps));
    expect(kwargs(level("low"), { kind: "reply", round: 1 }, caps)).toEqual({ ...ON, reasoning_effort: "low" });
  });
  it("no longer reads the old Think switch", () => {
    expect(kwargs({ think: true }, reply, caps)).toEqual(OFF);
    expect(kwargs({ think: true }, reply, undefined)).toEqual(OFF);
  });
  it("is ignored by the Anthropic connector", () => {
    const options = { think: true, effort: "high" } as any;
    const anthropicCaps = { adaptiveThinking: true, efforts: ["low", "medium", "high", "xhigh", "max"] } as any;
    const without = JSON.stringify(claude.fields(options, reply, anthropicCaps));
    const withLevel = JSON.stringify(claude.fields({ ...options, thinkingLevel: "low" }, reply, anthropicCaps));
    expect(withLevel).toBe(without);
    expect(withLevel).not.toContain("reasoning_effort");
  });
});

describe("a llama.cpp chat request and the thinking level", () => {
  let props: object;
  let bodies: any[];
  beforeEach(() => {
    forgetCapabilities();
    bodies = [];
    props = { chat_template_caps: { reasoning_effort_levels: ["low", "medium", "xhigh"] } };
    vi.stubGlobal("location", { origin: "http://test" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (/\/props\?/.test(u)) return Response.json(props);
        if (u.endsWith("/v1/chat/completions")) {
          bodies.push(JSON.parse(String(init?.body ?? "{}")));
          return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
        }
        return Response.json({ data: [] });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const send = async (model: string, options: object, extra: object = {}) => {
    await streamChat({ connectorId: "c1", kind: "llama", api: "openai", model, purpose: reply, options, messages: [{ role: "user", content: "hi" }], ...extra } as any, () => {}, new AbortController().signal);
    return bodies[bodies.length - 1].chat_template_kwargs;
  };

  it("carries medium for Default, a listed level as saved, nothing for a level not listed, and thinking off for None", async () => {
    expect(await send("m1", level("default"))).toEqual({ ...ON, reasoning_effort: "medium" });
    expect(await send("m4", level("xhigh"))).toEqual({ ...ON, reasoning_effort: "xhigh" });
    expect(await send("m2", level("medium"))).toEqual({ ...ON, reasoning_effort: "medium" });
    expect(await send("m3", level("high"))).toEqual(ON);
    expect(await send("m5", {})).toEqual(OFF);
  });
  it("ignores the old preference a request may still carry", async () => {
    expect(await send("m6", level("default"), { reasoningEffort: "xhigh" })).toEqual({ ...ON, reasoning_effort: "medium" });
    expect(await send("m7", { think: true }, { reasoningEffort: "xhigh" })).toEqual(OFF);
  });
});
