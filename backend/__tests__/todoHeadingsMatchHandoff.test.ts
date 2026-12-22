// Guard: a todo's notes use the same headings as a plan's handoff summary. The
// heading names are read from the handoff wording itself
// (content/prompts/plan-handoff-instructions.md, the bold names), so a heading
// renamed, added or dropped there fails here until the todo instructions
// (backend/work/todos.ts) follow. Read as text, so it is listed in
// scripts/guardTests.ts and npm run test:affected runs it after any edit.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TODO_NOTE_HEADINGS, TODO_TOOLS, stepTodoInstructions, todoInstructions } from "../work/todos.ts";

const HANDOFF = path.resolve(__dirname, "../../content/prompts/plan-handoff-instructions.md");

// The handoff's heading names: each "- **Name:**" list item, in order.
function handoffHeadings(): string[] {
  const text = fs.readFileSync(HANDOFF, "utf8");
  return [...text.matchAll(/^- \*\*(.+?):\*\*/gm)].map((m) => m[1]);
}

// Headings a todo leaves out on purpose, and why. Goal: the todo's summary and
// description already say what it is for. Keep this list short and reasoned.
const LEFT_OUT: Record<string, string> = {
  Goal: "the todo's summary and description say what it is for",
};

const contextField = () =>
  (TODO_TOOLS.find((t) => t.name === "add_todo")!.definition as any).function.parameters.properties.context.description as string;

describe("todo notes share the plan handoff's headings", () => {
  it("reads the headings from the handoff wording", () => {
    const headings = handoffHeadings();
    expect(headings.length).toBeGreaterThanOrEqual(6);
    // Every left-out heading still exists there, so the exception can't go stale.
    for (const h of Object.keys(LEFT_OUT)) expect(headings, `left-out heading ${h}`).toContain(h);
  });

  it("names every other handoff heading, word for word and in order", () => {
    const expected = handoffHeadings().filter((h) => !(h in LEFT_OUT));
    expect([...TODO_NOTE_HEADINGS]).toEqual(expected);
  });

  it("asks for each heading in the chat and step instructions and the context field", () => {
    const places = { todoInstructions, stepTodoInstructions, "add_todo context field": contextField() };
    const expected = handoffHeadings().filter((h) => !(h in LEFT_OUT));
    for (const [where, text] of Object.entries(places)) {
      const missing = expected.filter((h) => !text.includes(`**${h}:**`));
      expect(missing, `${where} is missing the plan handoff headings: ${missing.join(", ")}`).toEqual([]);
    }
  });
});
