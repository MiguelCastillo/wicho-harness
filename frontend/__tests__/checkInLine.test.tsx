import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import VerificationLine from "../components/chat/VerificationLine";
import { isAppWritten, isCheckIn, isCheckInResume } from "../state/verificationCorrection";
import { lastEditable } from "../state/editLast";
import { findPinned, pinKeyFor } from "../scroll/pinTarget";
import { projectLineTurnStart } from "../state/projectLineTurn";
import { CHECKIN_RESUME, checkInPrompt } from "../../shared/harness/index";
import type { ChatMessage } from "../../shared/types/index";

const digest = { rounds: 20, edits: { "a.ts": 5 }, commands: 8, distinctOutputs: 2, failed: 3, rereads: 1, violations: {}, due: [], misses: [] };
const question: ChatMessage = { role: "user", content: "Fix the failing test." };
const work: ChatMessage = { role: "assistant", content: "Adding a print." };
const checkIn: ChatMessage = { role: "user", content: checkInPrompt(digest), checkIn: true };
const answer: ChatMessage = { role: "assistant", content: "STATUS: changing approach\nThe test itself is wrong." };
const resume: ChatMessage = { role: "user", content: CHECKIN_RESUME, checkIn: true };
const chat = [question, work, checkIn, answer, resume];

describe("the progress check-in in the chat", () => {
  it("is drawn as the verification line saying 'Progress check-in', not the question sent to the model", () => {
    const out = renderToStaticMarkup(<VerificationLine message={checkIn} />);
    expect(out).toContain("Progress check-in");
    expect(out).not.toContain("STATUS");
    expect(out).not.toContain("a.ts");
  });

  it("is the user message marked by the loop, never the answer or a plain message", () => {
    expect(isCheckIn(checkIn)).toBe(true);
    expect(isAppWritten(checkIn)).toBe(true);
    expect(isCheckIn(answer)).toBe(false);
    expect(isCheckIn(question)).toBe(false);
    expect(isAppWritten(question)).toBe(false);
  });

  it("draws nothing for the loop's 'go on' message, but does for the check-in itself", () => {
    expect(isCheckInResume(resume)).toBe(true);
    expect(isCheckInResume(checkIn)).toBe(false);
    expect(isCheckInResume({ role: "user", content: CHECKIN_RESUME })).toBe(false);
  });

  it("is not what the up arrow takes back to edit", () => {
    expect(lastEditable(chat, false, false)?.index).toBe(0);
  });

  it("is not counted as a message of the user's for pinning", () => {
    expect(pinKeyFor(chat, "next").ordinal).toBe(1);
    expect(findPinned([...chat, { role: "user", content: "next" }], { ordinal: 1, text: "next" })).toBe(5);
  });

  it("never carries the project-instructions line", () => {
    const turns = chat.map((m, i) => ({ start: i, parts: [m] }));
    expect(projectLineTurnStart(turns, 1)).toBeUndefined();
  });
});
