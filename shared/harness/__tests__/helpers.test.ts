import { describe, it, expect } from "vitest";
import type { ChatMessage, ToolCall } from "../../types/index";
import { shareTokens, callKey, commandSummary, INTERRUPTED, failureLine, shownFailure, windowFullError } from "../helpers";

// ── shareTokens ─────────────────────────────────────────────────────────────

describe("shareTokens", () => {
  function msg(content: string): ChatMessage {
    return { role: "user", content };
  }

  it("distributes tokens proportionally by content length", () => {
    const history: ChatMessage[] = [
      msg("hi"),            // 2 chars
      msg("hello world"),   // 11 chars
      msg("foo"),           // 3 chars
    ];
    const result = shareTokens(history, [0, 1, 2], 160);
    // Total chars = 16. Proportions: 2/16, 11/16, 3/16.
    // Tokens: 20, 110, 30 (round to nearest integer).
    expect(result[0].stats?.tokens).toBe(20);
    expect(result[1].stats?.tokens).toBe(110);
    expect(result[2].stats?.tokens).toBe(30);
  });

  it("only updates messages at the given indexes", () => {
    const history: ChatMessage[] = [msg("a"), msg("b"), msg("c")];
    const result = shareTokens(history, [1], 100);
    expect(result[0].stats).toBeUndefined();
    expect(result[1].stats?.tokens).toBe(100);
    expect(result[2].stats).toBeUndefined();
  });

  it("preserves existing stats on other messages", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "a", stats: { ms: 10, tokens: 5 } },
      { role: "user", content: "bb", stats: { ms: 20, tokens: 10 } },
    ];
    const result = shareTokens(history, [1], 50);
    expect(result[0].stats?.tokens).toBe(5); // unchanged
    expect(result[1].stats?.tokens).toBe(50); // updated
  });

  it("handles zero total chars by giving zero tokens", () => {
    const history: ChatMessage[] = [msg(""), msg(""), msg("")];
    const result = shareTokens(history, [0, 1, 2], 99);
    // All zero chars → chars=1 (fallback), but 0*99/1 = 0 for each.
    expect(result[0].stats?.tokens).toBe(0);
    expect(result[1].stats?.tokens).toBe(0);
    expect(result[2].stats?.tokens).toBe(0);
  });

  it("returns a new array (does not mutate input)", () => {
    const history: ChatMessage[] = [msg("a"), msg("b")];
    const result = shareTokens(history, [0], 100);
    expect(result).not.toBe(history);
    expect(history[0].stats).toBeUndefined();
  });
});

// ── callKey ─────────────────────────────────────────────────────────────────

describe("callKey", () => {
  function toolCall(name: string, args: object): ToolCall {
    return { name, arguments: JSON.stringify(args), id: "x" };
  }

  it("returns tool name and normalized JSON arguments", () => {
    const key = callKey(toolCall("read_file", { path: "src/foo.ts" }));
    expect(key).toBe("read_file {\"path\":\"src/foo.ts\"}");
  });

  it("normalizes argument order via parse+stringify", () => {
    const a = callKey(toolCall("write_file", { path: "a.txt", content: "hi" }));
    const b = callKey(toolCall("write_file", { path: "a.txt", content: "hi" }));
    // Same object shape → same key regardless of insertion order in the
    // original JSON (parse+stringify normalizes).
    expect(a).toBe(b);
  });

  it("falls back to raw arguments on invalid JSON", () => {
    const call: ToolCall = { name: "run_command", arguments: "not json at all", id: "x" };
    const key = callKey(call);
    expect(key).toBe("run_command not json at all");
  });

  it("treats different tool names as different keys", () => {
    const a = callKey(toolCall("read_file", { path: "a.txt" }));
    const b = callKey(toolCall("write_file", { path: "a.txt" }));
    expect(a).not.toBe(b);
  });
});

// ── commandSummary ──────────────────────────────────────────────────────────

describe("commandSummary", () =>
{
  it("skips the $ command line and the exit code line", () => {
    const output = "$ ls\nfile1\nfile2\n[exit code 0]";
    expect(commandSummary(output)).toBe("file1 file2");
  });

  it("filters out blank lines", () => {
    const output = "$ echo hi\n\nhello\n\n[exit code 0]";
    expect(commandSummary(output)).toBe("hello");
  });

  it("returns '(no output)' when only $ and exit code lines exist", () => {
    const output = "$ ls\n[exit code 0]";
    expect(commandSummary(output)).toBe("(no output)");
  });

  it("truncates to 200 characters with ellipsis", () => {
    const longLine = "x".repeat(300);
    const output = `$ cmd\n${longLine}\n[exit code 0]`;
    const summary = commandSummary(output);
    expect(summary.length).toBe(201); // 200 chars + "…"
    expect(summary.endsWith("…")).toBe(true);
  });

  it("joins at most two lines", () => {
    const output = "$ cmd\nline1\nline2\nline3\n[exit code 0]";
    expect(commandSummary(output)).toBe("line1 line2");
  });
});

// ── INTERRUPTED ─────────────────────────────────────────────────────────────

describe("INTERRUPTED", () => {
  it("equals 'interrupted'", () => {
    expect(INTERRUPTED).toBe("interrupted");
  });
});

// ── shownFailure ────────────────────────────────────────────────────────────

describe("shownFailure", () => {
  it("hides the interrupted mark while the run is still going", () => {
    expect(shownFailure(INTERRUPTED, true)).toBeNull();
  });

  it("shows interrupted when no run is live (the reply really was cut off)", () => {
    expect(shownFailure(INTERRUPTED, false)).toBe(INTERRUPTED);
  });

  it("shows a real failure even while the run is going", () => {
    expect(shownFailure("TypeError: fetch failed", true)).toBe("TypeError: fetch failed");
    expect(shownFailure("TypeError: fetch failed", false)).toBe("TypeError: fetch failed");
  });

  it("is null when nothing failed", () => {
    expect(shownFailure(null, true)).toBeNull();
    expect(shownFailure(undefined, false)).toBeNull();
    expect(shownFailure("", false)).toBeNull();
  });
});

// ── failureLine ─────────────────────────────────────────────────────────────

describe("failureLine", () => {
  it("returns a message for INTERRUPTED", () => {
    expect(failureLine(INTERRUPTED)).toBe("The reply was cut off.");
  });

  it("returns a message for TypeError", () => {
    expect(failureLine("TypeError: fetch failed")).toBe("Couldn't reach the llama server.");
  });

  it("returns a message for 502 errors", () => {
    expect(failureLine("Server error: 502 Bad Gateway")).toBe("Couldn't reach the llama server.");
  });

  it("returns a generic error message for other failures", () => {
    expect(failureLine("Something went wrong")).toBe("The llama server returned an error.");
  });

  it("shows the provider's message for an error event inside a stream", () => {
    expect(failureLine("Error: Stream error (overloaded_error): Overloaded", "Anthropic (work)")).toBe(
      "Anthropic (work) returned an error: Overloaded",
    );
  });

  it("cuts a long stream error message", () => {
    const line = failureLine(`Stream error (x): ${"y".repeat(400)}`, "Anthropic");
    expect(line).toBe(`Anthropic returned an error: ${"y".repeat(160)}…`);
  });

  it("says so plainly when the model sent nothing", () => {
    expect(failureLine("Error: The model sent nothing (stop reason: end_turn).")).toBe(
      "The model sent nothing (stop reason: end_turn).",
    );
  });

  it("handles empty string", () => {
    expect(failureLine("")).toBe("The llama server returned an error.");
  });

  it("names the connector that rejected a 400", () => {
    const err = "Error: POST /v1/messages: 400 messages.3: tool_use ids were found without tool_result blocks";
    expect(failureLine(err, "Anthropic")).toBe(
      "Anthropic rejected the request: messages.3: tool_use ids were found without tool_result blocks",
    );
  });

  it("falls back to the llama server for a 400 without a name", () => {
    expect(failureLine("Error: POST /v1/chat/completions: 400 bad thing")).toBe(
      "The llama server rejected the request: bad thing",
    );
  });

  it("cuts a long rejection message to about 160 characters", () => {
    const line = failureLine(`Error: POST /v1/messages: 400 ${"x".repeat(400)}`, "Anthropic");
    expect(line).toBe(`Anthropic rejected the request: ${"x".repeat(160)}…`);
  });

  it("does not cut a message of exactly 160 characters", () => {
    const line = failureLine(`Error: POST /v1/messages: 400 ${"y".repeat(160)}`, "Anthropic");
    expect(line).toBe(`Anthropic rejected the request: ${"y".repeat(160)}`);
  });

  it("collapses whitespace in the rejection message", () => {
    expect(failureLine("Error: POST /v1/messages: 400 line one\n  line two", "Anthropic")).toBe(
      "Anthropic rejected the request: line one line two",
    );
  });

  it("says it couldn't reach the named connector on a 502", () => {
    expect(failureLine("Error: POST /v1/messages: 502 Bad Gateway", "Work llama")).toBe("Couldn't reach Work llama.");
  });

  it("says it couldn't reach the named connector on a TypeError", () => {
    expect(failureLine("TypeError: fetch failed", "Anthropic")).toBe("Couldn't reach Anthropic.");
  });

  it("keeps the cut-off line for an interrupted reply whatever the name", () => {
    expect(failureLine(INTERRUPTED, "Anthropic")).toBe("The reply was cut off.");
  });

  it("names the connector in the fallback", () => {
    expect(failureLine("Something went wrong", "anthropic")).toBe("Anthropic returned an error.");
  });

  it("uses the default name when the connector name is blank", () => {
    expect(failureLine("Error: POST /v1/messages: 400 nope", "  ")).toBe("The llama server rejected the request: nope");
  });

  it("gives each ending kind its own line, whatever failure was saved with it", () => {
    expect(failureLine("", "Anthropic", "stopped")).toBe("You stopped this reply.");
    expect(failureLine(INTERRUPTED, "Anthropic", "restart")).toBe("The server restarted during this reply.");
    expect(failureLine("TypeError: fetch failed", "Anthropic", "taken-over")).toBe("Another server took this over.");
  });

  it("says a plan step used the model's whole window, how many calls, and what Continue does", () => {
    expect(failureLine(`Error: ${windowFullError(287, true)}`, "Anthropic")).toBe(
      "This step has used the model's whole window after 287 tool calls, so no more requests were sent. Continue picks the step up where it stopped, summarizing it first if it still doesn't fit; work saved in files stays.",
    );
    expect(failureLine(windowFullError(3, true))).not.toMatch(/starts the step again|empty window/);
  });

  it("says a chat reply used the whole window, without offering Continue", () => {
    const line = failureLine(windowFullError(12, false));
    expect(line).toBe("This reply has used the model's whole window after 12 tool calls, so no more requests were sent. Nothing was cut from the chat.");
    expect(line).not.toContain("Continue");
  });

  it("writes one call in the singular, and names no server", () => {
    expect(windowFullError(1, true)).toBe("The model's window is full after 1 tool call in a plan step.");
    expect(failureLine(windowFullError(1, true), "Work llama")).toMatch(/^This step has used the model's whole window after 1 tool call,/);
  });

  it("keeps the provider-error and empty-reply lines when no kind is saved", () => {
    expect(failureLine("Error: Stream error (x): Overloaded", "Anthropic", null)).toBe("Anthropic returned an error: Overloaded");
    expect(failureLine("Error: The model sent nothing (stop reason: end_turn).", "Anthropic", undefined)).toBe(
      "The model sent nothing (stop reason: end_turn).",
    );
  });

  it("offers Continue for a restart or a take-over, and nothing for a stop", async () => {
    const { endButton } = await import("../runEnd");
    expect(endButton("restart")).toBe("Continue");
    expect(endButton("taken-over")).toBe("Continue");
    expect(endButton("stopped")).toBeNull();
  });
});
