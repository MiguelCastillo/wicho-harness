import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../shared/types/index";
import { benchSendsThinking, buildWireMessages, capabilitiesFromProps } from "../../scripts/benchMessages";

// The template bench must build its requests the way the app does. No model is
// called: this only checks the message builder.
const history: ChatMessage[] = [
  { role: "user", content: "hi" },
  { role: "assistant", content: "", reasoning: "need the weather", toolCalls: [{ id: "c1", name: "get_weather", arguments: "{}" }] },
  { role: "tool", content: "sunny", toolCallId: "c1" },
  { role: "assistant", content: "done", reasoning: "all good" },
];
const has = (m: unknown) => JSON.stringify(m).includes("reasoning_content");

const KEEPS = { chat_template: "x", chat_template_caps: { supports_preserve_reasoning: true } };
const DROPS = { chat_template: "x", chat_template_caps: { supports_preserve_reasoning: false } };

describe("template bench message builder", () => {
  it("adds reasoning_content when the connector says the template keeps thinking", () => {
    const send = benchSendsThinking(capabilitiesFromProps(KEEPS));
    expect(send).toBe(true);
    const wired: any[] = buildWireMessages(history, send);
    expect(wired[1].reasoning_content).toBe("need the weather");
    expect(wired[3].reasoning_content).toBe("all good");
  });

  it("does not add it when the template says it does not keep thinking", () => {
    const send = benchSendsThinking(capabilitiesFromProps(DROPS));
    expect(send).toBe(false);
    expect(has(buildWireMessages(history, send))).toBe(false);
  });

  it("does not add it when capabilities are unknown", () => {
    for (const props of [undefined, null, {}, { chat_template: "x" }]) {
      const send = benchSendsThinking(capabilitiesFromProps(props));
      expect(send).toBe(false);
      expect(has(buildWireMessages(history, send))).toBe(false);
    }
  });
});
