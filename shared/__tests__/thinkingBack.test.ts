import { describe, expect, it } from "vitest";
import { anthropic } from "../connections/anthropic";
import { llama } from "../connections/llama";

// Each connection decides how earlier thinking goes back; the wires only format
// it. How much goes is the size-based cut's choice, so the answer has no count.
const caps = (template: any) => ({ adaptiveThinking: false, efforts: [], template });

describe("llama thinkingBack", () => {
  it("sends plain thinking, with no count of replies, only with the preference on and a template that keeps thinking", () => {
    expect(llama.thinkingBack(caps({ keepsThinking: true }), true)).toEqual({ form: "plain" });
  });

  it("sends none with the preference off or left out", () => {
    expect(llama.thinkingBack(caps({ keepsThinking: true }), false)).toEqual({ form: "none" });
    expect(llama.thinkingBack(caps({ keepsThinking: true }))).toEqual({ form: "none" });
  });

  it("sends none when the template says no or is unknown, preference on", () => {
    expect(llama.thinkingBack(undefined, true)).toEqual({ form: "none" });
    expect(llama.thinkingBack(caps(undefined), true)).toEqual({ form: "none" });
    expect(llama.thinkingBack(caps({}), true)).toEqual({ form: "none" });
    expect(llama.thinkingBack(caps({ keepsThinking: false }), true)).toEqual({ form: "none" });
  });
});

describe("anthropic thinkingBack", () => {
  it("always sends its signed blocks, never plain thinking, whatever the preference or capabilities", () => {
    for (const pref of [undefined, false, true]) {
      expect(anthropic.thinkingBack(undefined, pref)).toEqual({ form: "signed" });
      expect(anthropic.thinkingBack(caps({ keepsThinking: true }), pref)).toEqual({ form: "signed" });
    }
  });
});
