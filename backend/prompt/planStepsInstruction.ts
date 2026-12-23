// The message that asks the model for a plan's steps: the whole text of
// `content/prompts/plan-steps-instructions.md`, a file of its own next to the
// handoff instructions (handoffInstruction.ts), so the wording can be read and
// changed without touching code. It ships with the app.
//
// It is sent after the handoff summary is written, inside the one plan call:
// the model writes the steps with the chat and the summary in view, because a
// step follows its own text over the context when the two disagree, so the
// summary has to exist first. It carries the step-writing guidance (one change
// per step, goal in the user's words, end constraints for choices the user
// never made, …).
//
// Read each time a plan is written, so a change to the file applies to the
// next plan without a restart. The file is only the message: the model reads
// all of it. Surrounding blank lines are trimmed.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const planStepsInstructionFile = () =>
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "content", "prompts", "plan-steps-instructions.md");

// The instruction, or an Error whose message says in plain words which file
// couldn't be read and why. There is no built-in copy: a second wording would
// drift from the file.
export async function planStepsInstruction(file = planStepsInstructionFile()): Promise<string> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e: any) {
    throw new Error(`The plan steps instructions couldn't be read from ${file}: ${e?.message ?? e}`);
  }
  const trimmed = text.trim();
  if (!trimmed) throw new Error(`The plan steps instructions file is empty: ${file}`);
  return trimmed;
}
