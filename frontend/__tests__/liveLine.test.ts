import { describe, expect, it } from "vitest";
import type { ChatMessage, ToolCall } from "../../shared/types/index";
import { liveLine } from "../state/liveLine";

const call = (id: string, name = "read_file", args = "{}"): ToolCall => ({ id, name, arguments: args });
const assistant = (extra: Partial<ChatMessage> = {}): ChatMessage => ({ role: "assistant", content: "", ...extra });
const done = (...ids: string[]) => (id: string) => ids.includes(id);

describe("liveLine", () => {
  it("names the running call when Show steps is on", () => {
    const parts = [assistant({ content: "Looking", toolCalls: [call("1", "read_file", '{"path":"src/a.ts"}')] })];
    expect(liveLine(parts, { showCalls: true, hasResult: done() })).toEqual({
      text: "Running read_file src/a.ts",
      writingAnswer: false,
    });
  });

  it("says Working… instead of naming the call when Show steps is off", () => {
    const parts = [assistant({ toolCalls: [call("1", "run_command", '{"command":"ls"}')] })];
    expect(liveLine(parts, { showCalls: false, hasResult: done() }).text).toBe("Working…");
  });

  it("names the first call that has no result yet", () => {
    const parts = [assistant({ toolCalls: [call("1", "read_file", '{"path":"a"}'), call("2", "read_file", '{"path":"b"}')] })];
    expect(liveLine(parts, { showCalls: true, hasResult: done("1") }).text).toBe("Running read_file b");
  });

  it("says Thinking… between rounds, when every call has its result and the newest round is empty", () => {
    const parts = [assistant({ toolCalls: [call("1")] }), assistant()];
    expect(liveLine(parts, { showCalls: true, hasResult: done("1") }).text).toBe("Thinking…");
  });

  it("says Thinking… before the newest round has any thinking text", () => {
    expect(liveLine([assistant({ reasoning: " \n\n" })]).text).toBe("Thinking…");
  });

  it("says Model is replying… while the newest round has text and no calls yet, and flags it", () => {
    const parts = [assistant({ toolCalls: [call("1")] }), assistant({ content: "Here is what I found" })];
    expect(liveLine(parts, { hasResult: done("1") })).toEqual({ text: "Model is replying…", writingAnswer: true });
  });

  it("says Verifying response… while the server puts the verifying mark on the newest round, and hides the speed", () => {
    const parts = [assistant({ content: "The answer is 4", answerChecking: true })];
    expect(liveLine(parts)).toEqual({ text: "Verifying response…", writingAnswer: false });
  });

  it("goes back to Model is replying… once the verifying mark is gone", () => {
    const parts = [assistant({ content: "The answer is 4" })];
    expect(liveLine(parts)).toEqual({ text: "Model is replying…", writingAnswer: true });
  });

  it("only looks at the newest round for the verifying mark", () => {
    const parts = [assistant({ content: "First", answerChecking: true }), assistant({ content: "Second try" })];
    expect(liveLine(parts).text).toBe("Model is replying…");
  });

  it("does not repeat text already in the chat", () => {
    const parts = [assistant({ content: "Looking at the config", toolCalls: [call("1")] }), assistant()];
    expect(liveLine(parts, { hasResult: done("1") }).text).toBe("Thinking…");
  });

  it("does not count a whitespace-only round as writing", () => {
    expect(liveLine([assistant({ content: " \n" })])).toEqual({ text: "Thinking…", writingAnswer: false });
  });

  it("handles an empty reply", () => {
    expect(liveLine([])).toEqual({ text: "Thinking…", writingAnswer: false });
  });

  it("shows the last line of a thinking summary (Claude style)", () => {
    const parts = [assistant({ reasoning: "**Plan**\nCheck the config first.\n" })];
    expect(liveLine(parts)).toEqual({ text: "Check the config first.", writingAnswer: false });
  });

  it("shows the latest paragraph of raw thinking the same way (llama style)", () => {
    const reasoning = "The user wants the port list.\n\nLet me check the config file first, then the README.\n\n";
    expect(liveLine([assistant({ reasoning })])).toEqual({
      text: "Let me check the config file first, then the README.",
      writingAnswer: false,
    });
  });

  it("follows the newest round's thinking, not an earlier round's", () => {
    const parts = [assistant({ reasoning: "Old thought", toolCalls: [call("1")] }), assistant({ reasoning: "New thought" })];
    expect(liveLine(parts, { hasResult: done("1") }).text).toBe("New thought");
  });
});
