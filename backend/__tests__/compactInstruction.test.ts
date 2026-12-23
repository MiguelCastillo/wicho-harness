import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compactInstruction, compactInstructionFile } from "../prompt/compactInstruction.ts";

// The wording of the request for a compaction summary is a file of its own
// (content/prompts/compaction-instructions.md), shipped with the app. Tests that write a
// file use a folder of their own, never the real one.

const dirs: string[] = [];
const fileWith = async (text: string) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wicho-prompt-"));
  dirs.push(dir);
  const file = path.join(dir, "compaction-instructions.md");
  await writeFile(file, text);
  return file;
};
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("the shipped compaction instructions", () => {
  it("are in content/prompts/, and say what the summary is for", async () => {
    expect(compactInstructionFile()).toMatch(/content[\\/]prompts[\\/]compaction-instructions\.md$/);
    const text = await compactInstruction();
    expect(text.length).toBeGreaterThan(200);
    // The reader is the model itself, with no access to the messages above.
    expect(text).toContain("It replaces the older messages");
    // The headings the next messages depend on.
    for (const heading of [
      "Goal",
      "What I explicitly agreed to",
      "Proposed by you, not confirmed by me",
      "Where my words and your restatements differ",
      "What I rejected",
      "Where we are",
      "Decisions",
      "Not working",
      "Exact details",
      "Next",
    ]) {
      expect(text, heading).toContain(`**${heading}:**`);
    }
    // Approved material survives a compaction whole, with where it came from,
    // and the model's own additions are never passed off as the user's
    // (measured: the first wording marked only 2 of 6 of the model's own
    // choices and filed an implicitly approved design as the model's own).
    // Same wording as the plan handoff (plan-handoff-instructions.md).
    expect(text).toContain("word for word, in full, typos included; never shorten or reword it");
    expect(text).toContain("Say which message it came from");
    expect(text).toContain("Silence or moving on is not agreement");
    expect(text).toContain("put my exact words next to how you restated or planned it");
    expect(text).toContain("If they differ, my words win");
    // The order the handoff uses: agreed, proposed, differ, then rejected.
    const order = [
      "**What I explicitly agreed to:**",
      "**Proposed by you, not confirmed by me:**",
      "**Where my words and your restatements differ:**",
      "**What I rejected:**",
    ].map((h) => text.indexOf(h));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // The old headings are gone, so the model is never asked for both.
    expect(text).not.toContain("**What I agreed to:**");
    expect(text).not.toContain("**Your own choices:**");
    // It must leave the summary its room: the request is allowed 1,024 tokens
    // (COMPACT_PROMPT_ROOM); at roughly 4 characters a token, stay well under.
    expect(text.length).toBeLessThan(3200);
    // The most recent part, which nothing keeps whole after a compaction.
    expect(text).toContain("most recent part in the most detail");
    expect(text).toContain("Copy error messages exactly");
    // Checked versus assumed, and carrying an earlier summary forward.
    expect(text).toContain("what you checked and what you only assumed");
    expect(text).toContain("earlier summary");
    expect(text).toContain("keep its unconfirmed items as still unconfirmed");
    // Text only: the tools stay in the request but may not run (see COMPACT_REFUSAL).
    expect(text).toContain("Don't use tools");
    expect(text).toContain("reply with the summary only");
  });

  it("is only the message: nothing in it addressed to people", async () => {
    const text = await compactInstruction();
    expect(text.startsWith("Please write a summary")).toBe(true);
    expect(text).not.toMatch(/^#/m);
  });
});

describe("compactInstruction", () => {
  it("returns the file's text without the blank lines around it", async () => {
    expect(await compactInstruction(await fileWith("\n\n  Write a summary.\n\n"))).toBe("Write a summary.");
  });

  it("reads the file each time, so a change applies to the next compaction", async () => {
    const file = await fileWith("First wording.");
    expect(await compactInstruction(file)).toBe("First wording.");
    await writeFile(file, "Second wording.");
    expect(await compactInstruction(file)).toBe("Second wording.");
  });

  it("says in plain words which file couldn't be read", async () => {
    const missing = path.join(os.tmpdir(), "wicho-no-such-prompt", "compaction-instructions.md");
    await expect(compactInstruction(missing)).rejects.toThrow(/couldn't be read from .*compaction-instructions\.md/);
  });

  it("refuses an empty file instead of sending an empty request", async () => {
    await expect(compactInstruction(await fileWith(" \n\n "))).rejects.toThrow(/file is empty/);
  });
});
