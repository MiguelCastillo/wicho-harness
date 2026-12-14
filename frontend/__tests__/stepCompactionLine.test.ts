import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { groupTurns, stepCompactionDone } from "../state/messageTurns";
import type { ChatMessage } from "../../shared/types/index";

// A plan step that compacts in the middle of its reply: its opening message,
// a round with a call, the compaction's request and summary (both marked with
// the step's id), then the step carrying on.
const opening: ChatMessage = { role: "user", content: "Do step 1.", planStep: "s1" };
const round1: ChatMessage = { role: "assistant", content: "Reading.", planStep: "s1", toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] };
const result1: ChatMessage = { role: "tool", content: "file", toolCallId: "c1", planStep: "s1" };
const request: ChatMessage = { role: "user", content: "Summarize.", planStep: "s1", compaction: true };
const summary: ChatMessage = { role: "assistant", content: "So far: read the file.", planStep: "s1", compaction: true };
const round2: ChatMessage = { role: "assistant", content: "Editing now.", planStep: "s1" };
const step = [opening, round1, result1, request, summary, round2];

describe("a compaction inside a plan step", () => {
  it("keeps the step's next round out of the summary's turn, so hiding the summary hides nothing else", () => {
    const turns = groupTurns(step, 0);
    expect(turns.map((t) => t.start)).toEqual([0, 1, 3, 4, 5]);
    expect(turns.find((t) => t.start === 4)!.parts).toEqual([summary]);
    expect(turns.find((t) => t.start === 5)!.parts).toEqual([round2]);
  });

  it("still joins a reply's rounds, and a compaction's own rounds, into one turn", () => {
    const again: ChatMessage = { role: "assistant", content: "", planStep: "s1", compaction: true };
    expect(groupTurns([opening, round1, result1, round2], 0).map((t) => t.parts.length)).toEqual([1, 2]);
    expect(groupTurns([request, summary, again], 0).map((t) => t.parts.length)).toEqual([1, 2]);
  });

  it("is in progress until the step moves past it, then done", () => {
    expect(stepCompactionDone(step.slice(0, 4), 3, "s1")).toBe(false);
    expect(stepCompactionDone(step.slice(0, 5), 3, "s1")).toBe(false);
    expect(stepCompactionDone(step, 3, "s1")).toBe(true);
  });

  it("is not done by another step's messages", () => {
    expect(stepCompactionDone([...step.slice(0, 5), { role: "assistant", content: "x", planStep: "s2" }], 3, "s1")).toBe(false);
  });
});

describe("the step's details draw it", () => {
  const chat = readFileSync(new URL("../components/chat/Chat.tsx", import.meta.url), "utf8");

  it("as the chat's compaction line, and never the request or the summary as a bubble", () => {
    expect(chat).toContain("t.parts[0].planStep === id && t.parts[0].compaction");
    expect(chat).toContain("<CompactionLine key={t.start} done={stepCompactionDone(messages, t.start, id)} />");
    expect(chat).toContain("groupTurns(messages, contextStart)");
  });
});
