import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { onlyVerdict, shownText, withoutVerdictLines } from "../../shared/harness/index";
import type { ChatMessage } from "../../shared/types/index";

const reply = (content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ role: "assistant", content, planStep: "s1", ...extra });

describe("the text a plan step's reply shows", () => {
  it("leaves out a closing STEP NOT DONE and keeps the reasoning before it", () => {
    const m = reply("The file is missing the export, so the check is right.\n\nSTEP NOT DONE");
    expect(shownText(m)).toBe("The file is missing the export, so the check is right.");
    // The stored message still has the line: the plan runner reads the verdict from it.
    expect(m.content).toContain("STEP NOT DONE");
    expect(withoutVerdictLines(m.content)).not.toMatch(/STEP/);
  });

  it("leaves out STEP DONE too, in any case", () => {
    expect(shownText(reply("Fixed it.\nstep done."))).toBe("Fixed it.");
  });

  it("does not touch a message that is not a plan step's reply", () => {
    expect(shownText({ role: "assistant", content: "Tell me when it is STEP DONE\nSTEP DONE" })).toContain("STEP DONE");
    expect(shownText({ role: "user", content: "STEP DONE", planStep: "s1" })).toBe("STEP DONE");
  });
});

describe("a step reply that was only a verdict", () => {
  it("draws no bubble", () => {
    expect(onlyVerdict([reply("STEP DONE")])).toBe(true);
    expect(onlyVerdict([reply("STEP NOT DONE."), reply("STEP DONE")])).toBe(true);
  });

  it("still draws a bubble when there is text, thinking or a tool call", () => {
    expect(onlyVerdict([reply("All good.\nSTEP DONE")])).toBe(false);
    expect(onlyVerdict([reply("STEP DONE", { reasoning: "thinking" })])).toBe(false);
    expect(onlyVerdict([reply("STEP DONE", { toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] })])).toBe(false);
  });

  it("still draws a reply that has no text yet (it may be streaming)", () => {
    expect(onlyVerdict([reply("")])).toBe(false);
  });
});

describe("the chat uses it", () => {
  const chat = readFileSync(new URL("../components/chat/Chat.tsx", import.meta.url), "utf8");

  it("draws a step reply's text and its Copy text without the verdict line", () => {
    expect(chat).toContain("words: shownText(m)");
    expect(chat).toContain("isUser ? m.content : shownText(m)");
  });

  it("skips a verdict-only turn in a step's details", () => {
    expect(chat).toMatch(/planStep === id && !onlyVerdict\(t\.parts\)/);
  });

  it("draws nothing for a step's user message (the message sent to the model)", () => {
    expect(chat).toContain('!onlyVerdict(t.parts) && t.parts[0].role !== "user" ? [bubble(t, i)] : []');
  });
});
