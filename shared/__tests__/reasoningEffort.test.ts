import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QWEN_PROPS } from "./capabilityFixtures";
import { connection, readProps } from "../connections/index";
import type { Purpose } from "../types/index";
import { vendorPreferences } from "../connections/types";
import { forgetCapabilities, streamChat } from "../api";

// The reasoning effort preference: the llama connector sends it only with
// thinking on and only when the model's own template lists the level. With
// nothing saved it uses medium where the model lists it (DEFAULT_EFFORT).

const llama = connection("llama");
const claude = connection("anthropic");
const withLevels = (levels: unknown) => readProps({ ...QWEN_PROPS, chat_template_caps: { ...QWEN_PROPS.chat_template_caps, reasoning_effort_levels: levels } });
const caps = withLevels(["low", "medium", "xhigh"]);
const reply: Purpose = { kind: "reply", round: 0 };
const kwargs = (options: any, purpose: Purpose, c: any, prefs?: any) => (llama.fields(options, purpose, c, undefined, prefs) as any).chat_template_kwargs;

describe("the llama connector and the reasoning effort preference", () => {
  it("uses medium when nothing is saved and the model lists medium", () => {
    const medium = { enable_thinking: true, reasoning_effort: "medium" };
    expect(kwargs({ think: true }, reply, caps)).toEqual(medium);
    expect(kwargs({ think: true }, reply, caps, {})).toEqual(medium);
    expect(kwargs({ think: true }, reply, caps, { reasoningEffort: "" })).toEqual(medium);
  });
  it("sends nothing when nothing is saved and the model does not list medium", () => {
    expect(kwargs({ think: true }, reply, withLevels(["low", "xhigh"]))).toEqual({ enable_thinking: true });
    expect(kwargs({ think: true }, reply, withLevels([]))).toEqual({ enable_thinking: true });
  });
  it("sends nothing when nothing is saved and nothing is known about the model", () => {
    expect(kwargs({ think: true }, reply, undefined)).toEqual({ enable_thinking: true });
    expect(kwargs({ think: true }, reply, readProps({}))).toEqual({ enable_thinking: true });
  });
  it("the Settings row names the same default the request uses", () => {
    const row = llama.preferenceRows!.find((r) => r.key === "reasoningEffort")!;
    expect(row.defaultLevel).toBe("medium");
  });
  it("a saved level the template lists wins over the default", () => {
    expect(kwargs({ think: true }, reply, caps, { reasoningEffort: "low" })).toEqual({ enable_thinking: true, reasoning_effort: "low" });
    expect(kwargs({ think: true }, reply, caps, { reasoningEffort: "xhigh" })).toEqual({ enable_thinking: true, reasoning_effort: "xhigh" });
  });
  it("sends nothing for a saved level the template does not list, and does not swap in medium (the server answers 500 to it)", () => {
    expect(kwargs({ think: true }, reply, caps, { reasoningEffort: "high" })).toEqual({ enable_thinking: true });
  });
  it("sends nothing for a saved level when the model lists no levels or nothing is known about it", () => {
    expect(kwargs({ think: true }, reply, withLevels([]), { reasoningEffort: "low" })).toEqual({ enable_thinking: true });
    expect(kwargs({ think: true }, reply, undefined, { reasoningEffort: "low" })).toEqual({ enable_thinking: true });
    expect(kwargs({ think: true }, reply, readProps({}), { reasoningEffort: "low" })).toEqual({ enable_thinking: true });
  });
  it("sends nothing when thinking is off, and for background calls", () => {
    for (const p of [{ reasoningEffort: "low" }, {}]) {
    expect(kwargs({ think: false }, reply, caps, p)).toEqual({ enable_thinking: false });
    expect(kwargs({ think: false }, { kind: "reply", round: 1 }, caps, p)).toEqual({ enable_thinking: false });
    expect(kwargs({ think: true }, { kind: "background" }, caps, p)).toEqual({ enable_thinking: false });
    }
  });
  it("sends the same thinking and effort on a tool round as on the first request", () => {
    for (const p of [{ reasoningEffort: "low" }, {}, undefined])
      for (const purpose of [{ kind: "reply", round: 1 }, { kind: "planStep", round: 2 }, { kind: "stepCheck", round: 1 }] as Purpose[])
        expect(kwargs({ think: true }, purpose, caps, p)).toEqual(kwargs({ think: true }, reply, caps, p));
    expect(kwargs({ think: true }, { kind: "reply", round: 1 }, caps, { reasoningEffort: "low" })).toEqual({ enable_thinking: true, reasoning_effort: "low" });
  });
  it("is ignored by the Anthropic connector", () => {
    const options = { think: true, effort: "high" } as any;
    const anthropicCaps = { adaptiveThinking: true, efforts: ["low", "medium", "high", "xhigh", "max"] } as any;
    const without = JSON.stringify(claude.fields(options, reply, anthropicCaps, undefined, undefined));
    const withPref = JSON.stringify(claude.fields(options, reply, anthropicCaps, undefined, { reasoningEffort: "low" }));
    expect(withPref).toBe(without);
    expect(withPref).not.toContain("reasoning_effort");
  });
});

describe("the preferences a request carries", () => {
  it("are left out when nothing is set", () => {
    expect(vendorPreferences()).toBeUndefined();
    expect(vendorPreferences("")).toBeUndefined();
    expect(vendorPreferences("low")).toEqual({ reasoningEffort: "low" });
  });
});

describe("a llama.cpp chat request and the reasoning effort", () => {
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

  const send = async (model: string, extra: object) => {
    await streamChat({ connectorId: "c1", kind: "llama", api: "openai", model, purpose: reply, options: { think: true }, messages: [{ role: "user", content: "hi" }], ...extra } as any, () => {}, new AbortController().signal);
    return bodies[bodies.length - 1].chat_template_kwargs;
  };

  it("carries medium when unset, a saved listed level as saved, and nothing for a saved level not listed", async () => {
    expect(await send("m1", {})).toEqual({ enable_thinking: true, reasoning_effort: "medium" });
    expect(await send("m4", { reasoningEffort: "xhigh" })).toEqual({ enable_thinking: true, reasoning_effort: "xhigh" });
    expect(await send("m2", { reasoningEffort: "medium" })).toEqual({ enable_thinking: true, reasoning_effort: "medium" });
    expect(await send("m3", { reasoningEffort: "high" })).toEqual({ enable_thinking: true });
  });
});
