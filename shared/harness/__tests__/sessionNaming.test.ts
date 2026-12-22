import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import { namingPrompt, parseNamingAnswer, askForSessionName } from "../sessionNaming";
import type { ChatMessage } from "../../types/index";

// vi.hoisted runs in the hoisted scope (same scope as vi.mock), so the
// variable is available when the mock factory is evaluated.
const { mockStreamChat } = vi.hoisted(() => ({
  mockStreamChat: vi.fn(),
}));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStreamChat };
});


// ── namingPrompt ────────────────────────────────────────────────────────────

describe("namingPrompt", () => {
  it("includes the last 10 messages", () => {
    const messages: ChatMessage[] = Array.from({ length: 15 }, (_, i) => ({
      role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `Message ${i}`,
    }));
    const prompt = namingPrompt(messages);
    // Should include messages 5-14 (last 10)
    expect(prompt).toContain("Message 5");
    expect(prompt).toContain("Message 14");
    // Should not include messages before 5
    expect(prompt).not.toContain("Message 0");
  });

  it("handles fewer than 10 messages", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi there" },
    ];
    const prompt = namingPrompt(messages);
    expect(prompt).toContain("Hello");
    expect(prompt).toContain("Hi there");
  });
});

// ── parseNamingAnswer ───────────────────────────────────────────────────────

describe("parseNamingAnswer", () => {
  it("reads the name from a JSON object", () => {
    expect(parseNamingAnswer('{"name": "Llama chat about code"}')).toBe("Llama chat about code");
  });

  it("takes the first object when the model adds prose around it", () => {
    const answer = `Sure, here is a name:
{"name": "Llama chat about code"}
Hope that helps!`;
    expect(parseNamingAnswer(answer)).toBe("Llama chat about code");
  });

  it("handles a fenced JSON block", () => {
    const answer = '```json\n{"name": "Llama chat about code"}\n```';
    expect(parseNamingAnswer(answer)).toBe("Llama chat about code");
  });

  it("handles JSON spread over lines", () => {
    const answer = `{
  "name": "Llama chat about code"
}`;
    expect(parseNamingAnswer(answer)).toBe("Llama chat about code");
  });

  it("returns null when there is no JSON object", () => {
    expect(parseNamingAnswer("Llama chat about code")).toBeNull();
    expect(parseNamingAnswer("Hi there")).toBeNull();
  });

  it("returns null when the JSON has no usable name", () => {
    expect(parseNamingAnswer('{"title": "Llama chat about code"}')).toBeNull();
    expect(parseNamingAnswer('{"name": 42}')).toBeNull();
    expect(parseNamingAnswer('{"name": "   "}')).toBeNull();
  });

  it("returns null for broken JSON", () => {
    expect(parseNamingAnswer('{"name": "broken"')).toBeNull();
    expect(parseNamingAnswer("{not json}")).toBeNull();
  });

  it("returns null when the model echoes the prompt as prose, with no JSON", () => {
    const messages: ChatMessage[] = [{ role: "user" as const, content: "Help me name things" }];
    const prompt = namingPrompt(messages);
    // The instruction echoed back, minus its example object: prose only.
    const echo = prompt.replace(/\{[^}]*\}/g, "");
    expect(echo).not.toContain("{");
    expect(parseNamingAnswer(echo)).toBeNull();
    expect(parseNamingAnswer(echo, prompt)).toBeNull();
  });

  it("returns null for blank answer", () => {
    expect(parseNamingAnswer("")).toBeNull();
    expect(parseNamingAnswer("\n\n")).toBeNull();
  });

  it("rejects a name that appears in the prompt text", () => {
    const messages: ChatMessage[] = [
      { role: "user" as const, content: "Help me name things" },
      { role: "assistant" as const, content: "Sure, ask away" },
    ];
    const prompt = namingPrompt(messages);
    // The model echoed the prompt: the first {...} is the example from the
    // instruction, whose name is part of the prompt itself.
    expect(parseNamingAnswer(prompt, prompt)).toBeNull();
    // A name lifted from the prompt's fixed wording is rejected too.
    expect(parseNamingAnswer('{"name": "Conversation so far"}', prompt)).toBeNull();
    expect(parseNamingAnswer('{"name": "Conversation so far"}')).toBe("Conversation so far");
  });

  it("accepts a fresh name when the prompt is given", () => {
    const messages: ChatMessage[] = [
      { role: "user" as const, content: "Tell me about the weather" },
      { role: "assistant" as const, content: "Sunny today" },
    ];
    const prompt = namingPrompt(messages);
    expect(parseNamingAnswer('{"name": "Sunny weather chat"}', prompt)).toBe("Sunny weather chat");
  });
});

// ── askForSessionName ───────────────────────────────────────────────────────

describe("askForSessionName", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the parsed name when streamChat succeeds", async () => {
    mockStreamChat.mockImplementation(async (_params: any, callback: (d: { content?: string }) => void) => {
      callback({ content: '{"name": "Llama chat about code"}' });
    });

    const messages: ChatMessage[] = [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi there" },
    ];
    const name = await askForSessionName(testHost, messages, "test-connector", "test-model", new AbortController().signal, "llama");
    expect(name).toBe("Llama chat about code");
    expect(mockStreamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        connectorId: "test-connector",
        model: "test-model",
        purpose: { kind: "background" },
        tools: [],
      }),
      expect.any(Function),
      expect.any(AbortSignal),
    );
  });

  it("returns null when streamChat throws", async () => {
    mockStreamChat.mockRejectedValue(new Error("Network error"));

    const messages: ChatMessage[] = [{ role: "user", content: "Hello" }];
    const name = await askForSessionName(testHost, messages, "test-connector", "test-model", new AbortController().signal, "llama");
    expect(name).toBeNull();
  });

  it("returns null when the parsed answer is not useful", async () => {
    mockStreamChat.mockImplementation(async (_params: any, callback: (d: { content?: string }) => void) => {
      callback({ content: "OK" });
    });

    const messages: ChatMessage[] = [{ role: "user", content: "Hello" }];
    const name = await askForSessionName(testHost, messages, "test-connector", "test-model", new AbortController().signal, "llama");
    expect(name).toBeNull();
  });

  it("collects multiple streamed pieces", async () => {
    mockStreamChat.mockImplementation(async (_params: any, callback: (d: { content?: string }) => void) => {
      callback({ content: '{"name": "Llama' });
      callback({ content: ' chat' });
      callback({ content: ' about' });
      callback({ content: ' code"}' });
    });

    const messages: ChatMessage[] = [{ role: "user", content: "Hello" }];
    const name = await askForSessionName(testHost, messages, "test-connector", "test-model", new AbortController().signal, "llama");
    expect(name).toBe("Llama chat about code");
  });

  // A bail must be findable afterwards: the silent catch is what hid the
  // earlier "New session" mystery. The trace carries plain facts only — never
  // the prompt or the answer's text.
  describe("tracing a bail", () => {
    it("traces the error when the call fails", async () => {
      mockStreamChat.mockRejectedValue(new Error("Network error"));
      const trace = vi.fn();

      const messages: ChatMessage[] = [{ role: "user", content: "Hello" }];
      const name = await askForSessionName(testHost, messages, "test-connector", "test-model", new AbortController().signal, "llama", undefined, trace);

      expect(name).toBeNull();
      expect(trace).toHaveBeenCalledTimes(1);
      expect(trace).toHaveBeenCalledWith({ result: "error", error: "Network error" });
    });

    it("traces the reason when the answer does not parse", async () => {
      mockStreamChat.mockImplementation(async (_params: any, callback: (d: { content?: string }) => void) => {
        callback({ content: "Sure! Llama chat about code" });
      });
      const trace = vi.fn();

      const messages: ChatMessage[] = [{ role: "user", content: "Hello" }];
      const name = await askForSessionName(testHost, messages, "test-connector", "test-model", new AbortController().signal, "llama", undefined, trace);

      expect(name).toBeNull();
      expect(trace).toHaveBeenCalledTimes(1);
      const fields = trace.mock.calls[0][0];
      expect(fields.result).toBe("unparsed");
      expect(fields.reason).toBe("no-json");
      expect(fields.answerChars).toBe("Sure! Llama chat about code".length);
      // No answer text in the trace, only its length.
      expect(JSON.stringify(fields)).not.toContain("Llama");
    });

    it("traces nothing when a name parses", async () => {
      mockStreamChat.mockImplementation(async (_params: any, callback: (d: { content?: string }) => void) => {
        callback({ content: '{"name": "Llama chat about code"}' });
      });
      const trace = vi.fn();

      const messages: ChatMessage[] = [{ role: "user", content: "Hello" }];
      const name = await askForSessionName(testHost, messages, "test-connector", "test-model", new AbortController().signal, "llama", undefined, trace);

      expect(name).toBe("Llama chat about code");
      expect(trace).not.toHaveBeenCalled();
    });

    it("stays silent without a trace, as before", async () => {
      mockStreamChat.mockRejectedValue(new Error("Network error"));
      const messages: ChatMessage[] = [{ role: "user", content: "Hello" }];
      const name = await askForSessionName(testHost, messages, "test-connector", "test-model", new AbortController().signal, "llama");
      expect(name).toBeNull();
    });
  });
});
