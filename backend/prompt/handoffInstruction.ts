// The message that asks the model for a plan's handoff summary: the whole text
// of `content/prompts/plan-handoff-instructions.md`, a file of its own next to the
// compaction instructions (compactInstruction.ts), so the wording can be read
// and changed without touching code. It ships with the app.
//
// The summary is written right after a plan is saved, for the steps that do the
// work: they start without the chat, so the summary must carry what the user
// agreed to, word for word, and keep the model's own choices apart from the
// user's requirements.
//
// Read each time a handoff runs, so a change to the file applies to the next
// plan without a restart. The file is only the message: the model reads all of
// it. Surrounding blank lines are trimmed.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const handoffInstructionFile = () =>
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "content", "prompts", "plan-handoff-instructions.md");

// The instruction, or an Error whose message says in plain words which file
// couldn't be read and why (the plan's stored context says so when the handoff
// fails). There is no built-in copy: a second wording would drift from the file.
export async function handoffInstruction(file = handoffInstructionFile()): Promise<string> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e: any) {
    throw new Error(`The plan handoff instructions couldn't be read from ${file}: ${e?.message ?? e}`);
  }
  const trimmed = text.trim();
  if (!trimmed) throw new Error(`The plan handoff instructions file is empty: ${file}`);
  return trimmed;
}
