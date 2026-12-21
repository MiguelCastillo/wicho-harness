import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The context meter under the Send button is not a setting: it shows whenever
// the chat has context (messages after contextStart). Chat.tsx is far too big to
// mount in a unit test, so this reads its text: the meter's condition must be
// hasContext alone, with no preference in it.

const chat = readFileSync(join(__dirname, "../components/chat/Chat.tsx"), "utf8");

describe("the context meter is always shown", () => {
  it("Chat.tsx never reads a showContextMeter preference", () => {
    expect(chat).not.toMatch(/showContextMeter/);
  });

  it("the meter is drawn when the chat has context, with no preference in the condition", () => {
    expect(chat).toMatch(/const hasContext = messages\.length > contextStart;/);
    expect(chat).toMatch(/context=\{\s*hasContext && \(\s*<Box[^>]*>[\s\S]{0,400}<ContextIndicator/);
  });
});
