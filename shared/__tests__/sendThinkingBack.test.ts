import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../types/index";
import { sendsThinkingBack } from "../connections/llama";
import { toWire } from "../connections/wires/completions";

const history: ChatMessage[] = [
  { role: "user", content: "hi" },
  { role: "assistant", content: "", reasoning: "need the file", toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
  { role: "tool", content: "text", toolCallId: "c1" },
  { role: "assistant", content: "done", reasoning: "all good" },
  { role: "assistant", content: "no thoughts" },
];

describe("toWire sending thinking back", () => {
  it("is off by default: output is the same as before the option existed", () => {
    const plain = history.map((m) => toWire(m));
    expect(JSON.stringify(plain)).not.toContain("reasoning_content");
    expect(history.map((m) => toWire(m, undefined, false))).toEqual(plain);
    expect(plain[3]).toEqual({ role: "assistant", content: "done" });
  });

  it("adds reasoning_content only to assistant messages that have reasoning", () => {
    const wired: any[] = history.map((m) => toWire(m, undefined, true));
    expect(wired[0]).toEqual({ role: "user", content: "hi" });
    expect(wired[1].reasoning_content).toBe("need the file");
    expect(wired[1].tool_calls).toHaveLength(1);
    expect(wired[2]).toEqual({ role: "tool", tool_call_id: "c1", content: "text" });
    expect(wired[3]).toEqual({ role: "assistant", content: "done", reasoning_content: "all good" });
    expect(wired[4]).toEqual({ role: "assistant", content: "no thoughts" });
  });
});

describe("sendsThinkingBack", () => {
  const caps = (template: any) => ({ adaptiveThinking: false, efforts: [], template });
  it("is false for unknown and for a profile that says no, true only for yes", () => {
    expect(sendsThinkingBack(undefined)).toBe(false);
    expect(sendsThinkingBack(caps(undefined))).toBe(false);
    expect(sendsThinkingBack(caps({}))).toBe(false);
    expect(sendsThinkingBack(caps({ keepsThinking: false }))).toBe(false);
    expect(sendsThinkingBack(caps({ keepsThinking: true }))).toBe(true);
  });
});
