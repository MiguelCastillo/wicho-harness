import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../shared/types/index";
import { handoffPart } from "../../shared/harness/index";
import { groupTurns } from "../state/messageTurns";
import { lastEditable } from "../state/editLast";
import { isAppWritten } from "../state/verificationCorrection";
import { HANDOFF_TEXT, STEPS_TEXT, liveLine } from "../state/liveLine";
import { projectLineTurnStart } from "../state/projectLineTurn";
import { findPinned } from "../scroll/pinTarget";

// A create_plan call's two turns (shared/harness/handoff.ts) as the page sees
// them: the handoff summary, then the steps. Their requests and answers are
// the app's, kept apart from the plan reply, never drawn, never edited, resent
// or pinned as the user's. While each is written the plan reply's live line
// says which: "Writing the handoff summary…", then "Writing the steps…".

const call = { id: "p1", name: "create_plan", arguments: "{}" };
const stepsCall = { id: "w1", name: "write_plan_steps", arguments: "{}" };
const MESSAGES: ChatMessage[] = [
  { role: "user", content: "make a plan" },
  { role: "assistant", content: "Here is the plan.", toolCalls: [call] },
  { role: "tool", content: "Plan requested.", toolCallId: "p1" },
  { role: "user", content: "Write a handoff summary.", handoff: true },
  { role: "assistant", content: "**Goal:** …", handoff: true },
  { role: "user", content: "Write the steps.", handoff: true, handoffSteps: true },
  { role: "assistant", content: "", toolCalls: [stepsCall], handoff: true, handoffSteps: true },
  { role: "tool", content: "Steps received.", toolCallId: "w1", handoff: true, handoffSteps: true },
];

// What Chat.tsx works out for the plan reply's live line: which turn the last
// (non-aside) turn belongs to.
const runningPart = (ms: ChatMessage[]) => {
  const turns = groupTurns(ms, 0);
  return handoffPart(turns[turns.length - 1].parts[0]);
};

describe("the page and a plan's two turns", () => {
  it("keeps each turn's request and answer out of the plan reply's turn", () => {
    const turns = groupTurns(MESSAGES, 0);
    expect(turns.map((t) => t.start)).toEqual([0, 1, 3, 4, 5, 6]);
    expect(turns[1].parts.some((m) => m.handoff)).toBe(false);
    // A summary right after the reply (no request between) still gets its own turn.
    const joined = groupTurns([MESSAGES[0], MESSAGES[1], MESSAGES[4]], 0);
    expect(joined.map((t) => t.parts.length)).toEqual([1, 1, 1]);
  });

  it("is the app's message: never taken back to edit, nor counted as the user's", () => {
    expect(isAppWritten(MESSAGES[3])).toBe(true);
    expect(isAppWritten(MESSAGES[5])).toBe(true);
    // The answers are the model's, not user messages.
    expect(isAppWritten(MESSAGES[4])).toBe(false);
    expect(isAppWritten(MESSAGES[6])).toBe(false);
    expect(lastEditable(MESSAGES, false, false)).toMatchObject({ index: 0, text: "make a plan" });
    expect(findPinned(MESSAGES, { ordinal: 1, text: "Write a handoff summary." })).toBeNull();
    expect(findPinned(MESSAGES, { ordinal: 1, text: "Write the steps." })).toBeNull();
    expect(projectLineTurnStart(groupTurns(MESSAGES, 3), 3)).toBeUndefined();
    expect(projectLineTurnStart(groupTurns(MESSAGES, 5), 5)).toBeUndefined();
  });

  it("tells the two turns apart by their marks, and no other message", () => {
    expect(MESSAGES.map(handoffPart)).toEqual([null, null, null, "summary", "summary", "steps", "steps", "steps"]);
    // The steps mark alone, without the handoff's, is no handoff.
    expect(handoffPart({ handoffSteps: true })).toBeNull();
  });

  it("says on the plan reply's live line which turn is being written", () => {
    const reply = [MESSAGES[1]];
    // While the summary is written: its request, then its streaming answer.
    expect(runningPart(MESSAGES.slice(0, 4))).toBe("summary");
    expect(runningPart(MESSAGES.slice(0, 5))).toBe("summary");
    expect(liveLine(reply, { handingOff: "summary", hasResult: () => true })).toEqual({ text: HANDOFF_TEXT, writingAnswer: false });
    // While the steps are written: their request, then the answer and its result.
    expect(runningPart(MESSAGES.slice(0, 6))).toBe("steps");
    expect(runningPart(MESSAGES)).toBe("steps");
    expect(liveLine(reply, { handingOff: "steps", hasResult: () => true })).toEqual({ text: STEPS_TEXT, writingAnswer: false });
    expect(HANDOFF_TEXT).toBe("Writing the handoff summary…");
    expect(STEPS_TEXT).toBe("Writing the steps…");
    // Neither turn running: the reply's own line.
    for (const off of [undefined, null]) {
      const text = liveLine(reply, { handingOff: off, hasResult: () => true }).text;
      expect([HANDOFF_TEXT, STEPS_TEXT]).not.toContain(text);
    }
  });
});
