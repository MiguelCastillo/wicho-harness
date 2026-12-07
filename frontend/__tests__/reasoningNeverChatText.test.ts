import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// A model's thinking is never chat text, in a finished reply or while a round
// is still streaming. This is the cheap half of that rule, checked where it
// could come back from: the chat screen, and the row that draws a round's
// thinking. What the row does with the text once opened is tested in
// reasoningRow.test.tsx.

const chat = readFileSync(join(__dirname, "../components/chat/Chat.tsx"), "utf8");
const row = readFileSync(join(__dirname, "../components/chat/ReasoningRow.tsx"), "utf8");
const connection = readFileSync(join(__dirname, "../../shared/connections/types.ts"), "utf8");

describe("thinking is never drawn as chat text", () => {
  it("the chat hands a round's thinking to the row, never to the reply", () => {
    // One place hands it over, and it is the row.
    expect(chat).toMatch(/<ReasoningRow[\s\S]*?text=\{r\.reasoning\}/);
    // No connection gets a path that draws its thinking as plain text, and no
    // connection has a say in how its thinking is drawn.
    expect(chat).not.toMatch(/IsSummary/);
    expect(connection).not.toMatch(/IsSummary/);
    const others = [...chat.matchAll(/r\.reasoning(?![\s\S]*?<ReasoningRow)/g)];
    expect(others.length, "thinking is drawn somewhere else too").toBeLessThanOrEqual(2);
  });

  it("the row shows the text only in a box capped at the fold height", () => {
    const details = row.slice(row.indexOf("<AccordionDetails>"), row.indexOf("</AccordionDetails>"));
    expect(details).toContain("maxHeight: FOLD_AT");
    expect(details).toContain("overflowY: \"auto\"");
    // No "show all" button, and no path that shows the text at full height.
    // (The comment above the component mentions the words; code only.)
    expect(row.slice(row.indexOf("export default"))).not.toMatch(/show all/i);
    expect(row).not.toMatch(/maxHeight:\s*"none"/);
  });

  it("there is no in-progress Reasoning bar while a round thinks", () => {
    // While thinking streams only the live line at the bottom says so; a bar
    // in the chat would say the same thing twice. The row has no in-progress
    // form (no dots, no disabled state), and the chat draws it in one place:
    // the steps row, once the round's thinking is done.
    expect(row).not.toMatch(/streaming/);
    expect(row).not.toMatch(/TypingDots/);
    expect(row).not.toMatch(/disabled=/);
    expect(chat).not.toMatch(/thinkingRowFor/);
    expect([...chat.matchAll(/<ReasoningRow\b/g)], "the Reasoning bar is drawn somewhere besides the steps row").toHaveLength(1);
    const steps = chat.slice(chat.indexOf("const stepsRowFor"));
    expect(steps.indexOf("<ReasoningRow"), "the Reasoning bar is not inside the steps row").toBeLessThan(steps.indexOf("</StepsRow>"));
  });
});