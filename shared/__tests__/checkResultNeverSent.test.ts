// Guard: the verification result (answerCheck) and the "verifying" mark
// (answerChecking) are kept on the chat's messages for the page, and never
// sent to the model. The verification correction's text is sent (it is a user
// message like any other); the result object riding on it is not. Builds both
// kinds of request (llama / OpenAI style, and Anthropic Messages) from a chat
// carrying both fields and fails if any part of them shows up in what is sent.
import { describe, expect, it } from "vitest";
import { verificationCorrectionPrompt } from "../harness/index";
import type { ChatMessage } from "../types/index";
import { toMessages } from "../api";
import { toWire } from "../connections/wires/completions";

// Distinctive values, so a leak can't hide behind a common number or word.
const USAGE = { input: 91357, output: 82461, cacheRead: 73519, cacheWrite: 64283 };
const MS = 4321;

const chat: ChatMessage[] = [
  { role: "system", content: "SYSTEM-TEXT" },
  { role: "user", content: "QUESTION-TEXT" },
  {
    role: "assistant",
    content: "REPLY-TEXT",
    reasoning: "REASONING-TEXT",
    answerChecking: true,
    answerCheck: { verdict: "fix", fix: "SECRET-FIX-ON-REPLY", rounds: 7, ms: MS, kind: "singleCheck", usage: USAGE },
  },
  {
    role: "user",
    content: verificationCorrectionPrompt("VISIBLE-FIX", "QUESTION-TEXT"),
    answerCheck: { verdict: "fix", fix: "SECRET-FIX-ON-NOTE", rounds: 7, ms: MS, kind: "singleCheck", usage: USAGE },
  },
  { role: "assistant", content: "CORRECTED-REPLY-TEXT" },
];

function expectNothingOfTheCheck(sent: string) {
  expect(sent).not.toContain('"answerCheck"');
  expect(sent).not.toContain('"answerChecking"');
  expect(sent).not.toContain("SECRET-FIX-ON-REPLY");
  expect(sent).not.toContain("SECRET-FIX-ON-NOTE");
  expect(sent).not.toContain("singleCheck");
  expect(sent).not.toContain(String(MS));
  for (const n of Object.values(USAGE)) expect(sent).not.toContain(String(n));
}

describe("the verification result and the verifying mark are never sent", () => {
  it.each([false, true])("llama / OpenAI-style request (sendThinking %s)", (sendThinking) => {
    const sent = JSON.stringify(chat.map((m) => toWire(m, undefined, sendThinking)));
    expectNothingOfTheCheck(sent);
    // Positive control: the reply and the correction's text do go.
    expect(sent).toContain("REPLY-TEXT");
    expect(sent).toContain("VISIBLE-FIX");
    expect(sent).toContain("CORRECTED-REPLY-TEXT");
  });

  it.each([false, true])("llama / OpenAI-style request, message by message (sendThinking %s)", (sendThinking) => {
    for (const m of chat) expectNothingOfTheCheck(JSON.stringify(toWire(m, undefined, sendThinking)));
  });

  it("Anthropic Messages request", () => {
    const sent = JSON.stringify(toMessages(chat));
    expectNothingOfTheCheck(sent);
    expect(sent).toContain("REPLY-TEXT");
    expect(sent).toContain("VISIBLE-FIX");
    expect(sent).toContain("CORRECTED-REPLY-TEXT");
  });
});
