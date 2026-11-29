import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import AnswerCheckLine from "../components/chat/AnswerCheckLine";
import { isCheckCorrection } from "../state/checkCorrection";
import { lastEditable } from "../state/editLast";
import { findPinned, pinKeyFor } from "../scroll/pinTarget";
import { projectLineTurnStart } from "../state/projectLineTurn";
import type { AnswerCheckResult, ChatMessage } from "../../shared/types/index";

const found: AnswerCheckResult = { verdict: "fix", fix: "The reply names the wrong file.", rounds: 2, ms: 900 };
const question: ChatMessage = { role: "user", content: "Which file holds it?" };
const first: ChatMessage = { role: "assistant", content: "a.ts", answerCheck: found };
const correction: ChatMessage = { role: "user", content: "An answer check of your reply found a problem: …", answerCheck: found };
const second: ChatMessage = { role: "assistant", content: "b.ts, not a.ts." };
const chat = [question, first, correction, second];

describe("the answer check's correction in the chat", () => {
  it("is drawn as one line saying what the check found, not the instruction sent to the model", () => {
    const out = renderToStaticMarkup(<AnswerCheckLine message={correction} />);
    expect(out).toContain("Check: The reply names the wrong file.");
    expect(out).not.toContain("An answer check of your reply");
  });

  it("is the user message tagged by the check, never the checked reply or a plain message", () => {
    expect(isCheckCorrection(correction)).toBe(true);
    expect(isCheckCorrection(first)).toBe(false);
    expect(isCheckCorrection(question)).toBe(false);
  });

  it("is not what the up arrow takes back to edit", () => {
    expect(lastEditable(chat, false, false)?.index).toBe(0);
  });

  it("is not counted as a message of the user's for pinning", () => {
    expect(pinKeyFor(chat, "next").ordinal).toBe(1);
    expect(findPinned([...chat, { role: "user", content: "next" }], { ordinal: 1, text: "next" })).toBe(4);
  });

  it("never carries the project-instructions line", () => {
    const turns = chat.map((m, i) => ({ start: i, parts: [m] }));
    expect(projectLineTurnStart(turns, 1)).toBeUndefined();
  });
});
