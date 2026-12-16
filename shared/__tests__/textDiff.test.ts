import { describe, expect, it } from "vitest";
import { DIFF_CONTEXT_CHARS, compareRequests } from "../lib/textDiff";

// Fixed examples of two turns of one chat, as the recorded request bodies are:
// the JSON a wire sends, compared character by character.

const firstDifference = (a: string, b: string) => {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return n;
};

const system = [{ type: "text", text: "You are wicho." }];
// One chat's first request: a user message.
const prev = (messages: unknown[]) => JSON.stringify({ model: "claude-x", max_tokens: 1024, stream: true, system, messages });
const assistantTurn = [
  { type: "thinking", thinking: "I should read the file first.", signature: "sig-1" },
  { type: "tool_use", id: "t1", name: "read_file", input: { path: "notes.md" } },
];
const toolResult = [{ type: "tool_result", tool_use_id: "t1", content: "# Notes\n- buy milk" }];

describe("comparing two recorded request bodies", () => {
  it("identical texts: everything matches and nothing is left to show", () => {
    const body = prev([{ role: "user", content: "hi" }]);
    const diff = compareRequests(body, body);
    expect(diff.common).toBe(body.length);
    expect(diff.previousAfter).toBe("");
    expect(diff.currentAfter).toBe("");
    expect(diff.previousBefore).toBe(body.slice(body.length - DIFF_CONTEXT_CHARS));
  });

  it("an identical prefix, then the turn grows: the difference is where the new message starts", () => {
    const before = prev([
      { role: "user", content: "What is in notes.md?" },
      { role: "assistant", content: assistantTurn },
      { role: "user", content: toolResult },
    ]);
    const after = prev([
      { role: "user", content: "What is in notes.md?" },
      { role: "assistant", content: assistantTurn },
      { role: "user", content: toolResult },
      { role: "user", content: "Thanks, now summarize it." },
    ]);
    const diff = compareRequests(before, after);
    expect(diff.common).toBe(firstDifference(before, after));
    // The whole conversation matched; the difference is where the old body
    // closes its messages array and the new one opens another message.
    expect(before[diff.common]).toBe("]");
    expect(after[diff.common]).toBe(",");
    // The tool result's content is an array inside the message, so the raw
    // body closes `"}]}` before the messages array's own `]`.
    expect(diff.previousBefore.endsWith("buy milk\"}]}")).toBe(true);
    expect(diff.previousAfter).toBe("]}");
    expect(diff.currentAfter.startsWith(",{")).toBe(true);
    expect(diff.currentLength - before.length).toBeGreaterThan(0);
  });

  it("a difference inside the thinking sent back: the context shows the thinking around it", () => {
    const sentBack = (thinking: string) => [{ role: "assistant", content: [{ type: "thinking", thinking, signature: "sig-1" }] }];
    const before = prev(sentBack("I should read the file first."));
    const after = prev(sentBack("I should read the file, quickly."));
    const diff = compareRequests(before, after);
    expect(diff.common).toBe(firstDifference(before, after));
    // The difference sits inside the sent-back thinking block, so both sides
    // show the block's opening in their context.
    expect(diff.previousBefore).toContain('"thinking":"I should read the file');
    expect(diff.currentBefore).toContain('"thinking":"I should read the file');
    expect(diff.previousBefore.length).toBeLessThanOrEqual(DIFF_CONTEXT_CHARS);
    // The words diverge at the space after "file": one side goes on "first.",
    // the other ", quickly.".
    expect(diff.previousAfter.startsWith(" first.")).toBe(true);
    expect(diff.currentAfter.startsWith(", quickly.")).toBe(true);
  });

  it("a different system prompt: the difference is near the start", () => {
    const body = (text: string) => JSON.stringify({ model: "claude-x", system: [{ type: "text", text }], messages: [] });
    const a = body("You are wicho.");
    const b = body("You are a pirate.");
    const diff = compareRequests(a, b);
    expect(diff.common).toBe(firstDifference(a, b));
    // The system prompt is near the body's start, so the difference is early
    // and the context shows the words on each side of it.
    expect(diff.common).toBeLessThan(80);
    expect(diff.previousBefore).toContain("You are");
    expect(diff.previousAfter.startsWith("wicho.")).toBe(true);
    expect(diff.currentAfter.startsWith("a pirate.")).toBe(true);
  });

  it("a request that stops short of the previous one: the shorter side runs out", () => {
    const before = prev([{ role: "user", content: "hi there friend" }]);
    const after = before.slice(0, before.length - 12);
    const diff = compareRequests(before, after);
    expect(diff.common).toBe(after.length);
    expect(diff.currentAfter).toBe("");
    expect(diff.previousAfter.length).toBeGreaterThan(0);
  });
});