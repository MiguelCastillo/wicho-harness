// The framing a plan step's system prompt starts with: the whole text of
// `content/prompts/plan/step-framing.md`, a file of its own so the wording can be
// read and changed without touching code. It says what a step is (an agent
// working on its own on one step of a plan), the way a persona says what a chat
// is, but it is not a persona: it is not in `content/personas/`, not in the
// persona picker, and chats never see it.
//
// Meant to be read once when a run starts and kept for the whole run (a plan
// never changes while it runs), so an edit applies to the next run. The file is
// only the framing: the model reads all of it. Surrounding blank lines are
// trimmed.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const stepFramingFile = () =>
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "content", "prompts", "plan", "step-framing.md");

// The framing, or no text plus a plain reason. Unlike the compaction
// instructions this never throws: a missing or broken file leaves steps without
// a framing, and they still run with the built-in step working rules. There is
// no built-in copy: a second wording would drift from the file.
export type StepFraming = { text: string; reason?: undefined } | { text: null; reason: string };

export async function stepFraming(file = stepFramingFile()): Promise<StepFraming> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e: any) {
    return { text: null, reason: `The step framing couldn't be read from ${file}: ${e?.message ?? e}` };
  }
  const trimmed = text.trim();
  if (!trimmed) return { text: null, reason: `The step framing file is empty: ${file}` };
  return { text: trimmed };
}
