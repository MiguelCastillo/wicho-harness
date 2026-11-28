import { describe, expect, it } from "vitest";
import { readProps } from "../connections/index";
import { readTemplate } from "../connections/llama";

// The template profile read from llama.cpp's /props. The caps and modalities
// are the loaded Qwen model's real answer; its chat_template is trimmed to the
// parts the reader looks at.
const QWEN_REAL = {
  chat_template:
    "{%- if enable_thinking is defined %}{%- endif %}{%- if message.reasoning_content %}{{ message.reasoning_content }}{%- endif %}" +
    "{%- if add_vision_id %}Picture {{ n }}: {%- endif %}",
  chat_template_caps: {
    supports_tools: true,
    supports_tool_calls: true,
    supports_parallel_tool_calls: true,
    supports_system_role: true,
    supports_preserve_reasoning: true,
    supports_reasoning_effort: true,
    reasoning_effort_levels: ["low", "medium", "xhigh"],
    supports_typed_content: true,
    supports_string_content: true,
  },
  modalities: { vision: true, video: true, audio: false },
};

describe("the template profile from /props", () => {
  it("reads the real Qwen answer", () => {
    expect(readProps(QWEN_REAL).template).toEqual({
      keepsThinking: true,
      effortLevels: ["low", "medium", "xhigh"],
      takesTools: true,
      parallelToolCalls: true,
      systemRole: true,
      video: true,
      numberedImages: true,
    });
  });
  it("keeps the existing capability fields", () => {
    expect(readProps(QWEN_REAL)).toMatchObject({ images: true, thinking: true, reasoningEffortLevels: ["low", "medium", "xhigh"] });
  });
  it("lists caps keys it does not know, and ignores them otherwise", () => {
    const p = readProps({ chat_template_caps: { supports_tools: true, supports_new_thing: true } }).template;
    expect(p).toEqual({ takesTools: true, raw: ["supports_new_thing"] });
  });
  it("leaves everything unknown without a caps block", () => {
    expect(readProps({ chat_template: "plain {{ x }}" }).template).toEqual({ numberedImages: false });
    expect(readProps({ modalities: { vision: true } }).template).toBeUndefined();
  });
  it("has no profile for an empty or missing answer", () => {
    expect(readProps({}).template).toBeUndefined();
    expect(readProps(undefined).template).toBeUndefined();
    expect(readProps(null).template).toBeUndefined();
    expect(readProps({ chat_template_caps: [] }).template).toBeUndefined();
    expect(readTemplate("nonsense")).toBeUndefined();
  });
  it("sets only what the server said: a template without reasoning_content says nothing about keeping thinking", () => {
    const p = readProps({ chat_template: "{{ message.content }}", chat_template_caps: { supports_tools: true } }).template;
    expect(p).toEqual({ takesTools: true, numberedImages: false });
    expect(p?.keepsThinking).toBeUndefined();
    const no = readProps({ chat_template_caps: { supports_preserve_reasoning: false } }).template;
    expect(no?.keepsThinking).toBe(false);
  });
});
