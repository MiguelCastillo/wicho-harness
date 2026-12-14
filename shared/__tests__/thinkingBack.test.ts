import { describe, expect, it } from "vitest";
import { anthropic } from "../connections/anthropic";
import { llama } from "../connections/llama";

// Each connection decides how earlier thinking goes back; the wires only format
// it. How much goes is the size-based cut's choice, so the answer has no count.
// There is no user preference: thinking goes back wherever the model takes it.
const caps = (template: any) => ({ adaptiveThinking: false, efforts: [], template });

describe("llama thinkingBack", () => {
  it("sends plain thinking, with no count of replies, whenever the template keeps thinking", () => {
    expect(llama.thinkingBack(caps({ keepsThinking: true }))).toEqual({ form: "plain" });
  });

  it("sends none when the template drops thinking", () => {
    expect(llama.thinkingBack(caps({ keepsThinking: false }))).toEqual({ form: "none" });
  });

  it("sends none when the template is unknown", () => {
    expect(llama.thinkingBack(undefined)).toEqual({ form: "none" });
    expect(llama.thinkingBack(caps(undefined))).toEqual({ form: "none" });
    expect(llama.thinkingBack(caps({}))).toEqual({ form: "none" });
  });

  it("offers no Settings row for sending thinking back", () => {
    expect(llama.preferenceRows!.map((r) => r.key)).not.toContain("sendThinkingBack");
  });
});

describe("anthropic thinkingBack", () => {
  it("always sends its signed blocks, never plain thinking, whatever the capabilities", () => {
    expect(anthropic.thinkingBack(undefined)).toEqual({ form: "signed" });
    expect(anthropic.thinkingBack(caps({ keepsThinking: true }))).toEqual({ form: "signed" });
    expect(anthropic.thinkingBack(caps({ keepsThinking: false }))).toEqual({ form: "signed" });
  });
});
