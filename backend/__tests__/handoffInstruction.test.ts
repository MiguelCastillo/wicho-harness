import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handoffInstruction, handoffInstructionFile } from "../prompt/handoffInstruction.ts";
import { serverHost } from "../sessions/harnessHost.ts";

// The wording of the request for a plan's handoff summary is a file of its own
// (content/prompts/plan-handoff-instructions.md), next to the compaction
// instructions and shipped with the app. Tests that write a file use a folder
// of their own, never the real one.

const dirs: string[] = [];
const fileWith = async (text: string) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wicho-handoff-"));
  dirs.push(dir);
  const file = path.join(dir, "plan-handoff-instructions.md");
  await writeFile(file, text);
  return file;
};
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("the shipped handoff instructions", () => {
  it("are in content/prompts/, next to the compaction instructions", () => {
    expect(handoffInstructionFile()).toMatch(/content[\\/]prompts[\\/]plan-handoff-instructions\.md$/);
  });

  it("the loader returns the file's text, trimmed", async () => {
    const raw = await readFile(handoffInstructionFile(), "utf8");
    expect(await handoffInstruction()).toBe(raw.trim());
  });

  it("keep every tested heading and the word-for-word demand", async () => {
    const text = await handoffInstruction();
    // The reader is whoever does the work, without the messages above.
    expect(text).toContain("Whoever does the work will see only this summary");
    for (const heading of [
      "Goal",
      "What I explicitly agreed to",
      "Proposed by you, not confirmed by me",
      "Where my words and your restatements differ",
      "What I rejected",
      "Where we are",
      "Exact details",
    ]) {
      expect(text, heading).toContain(`**${heading}:**`);
    }
    // Tested without it: a separate requirements heading made summaries
    // hedge on restatements instead of saying the user's words win.
    expect(text).not.toContain("**My requirements and corrections:**");
    expect(text).toContain("word for word, in full, typos included; never shorten or reword it");
    expect(text).toContain("Silence or moving on is not agreement");
    expect(text).toContain("If they differ, my words win");
    expect(text).toContain("what you checked and what you only assumed");
    expect(text).toContain("Don't use tools");
    expect(text).toContain("reply with the summary only");
  });

  it("is only the message: nothing in it addressed to people", async () => {
    const text = await handoffInstruction();
    expect(text.startsWith("Before any work starts")).toBe(true);
    expect(text).not.toMatch(/^#/m);
  });

  it("reaches the harness through the server's Host", async () => {
    expect(await serverHost.handoffInstruction!()).toBe(await handoffInstruction());
  });
});

describe("handoffInstruction", () => {
  it("returns the file's text without the blank lines around it", async () => {
    expect(await handoffInstruction(await fileWith("\n\n  Write a handoff.\n\n"))).toBe("Write a handoff.");
  });

  it("reads the file each time, so a change applies to the next plan", async () => {
    const file = await fileWith("First wording.");
    expect(await handoffInstruction(file)).toBe("First wording.");
    await writeFile(file, "Second wording.");
    expect(await handoffInstruction(file)).toBe("Second wording.");
  });

  it("says in plain words which file couldn't be read", async () => {
    const missing = path.join(os.tmpdir(), "wicho-no-such-prompt", "plan-handoff-instructions.md");
    await expect(handoffInstruction(missing)).rejects.toThrow(/couldn't be read from .*plan-handoff-instructions\.md/);
  });

  it("refuses an empty file instead of sending an empty request", async () => {
    await expect(handoffInstruction(await fileWith(" \n\n "))).rejects.toThrow(/file is empty/);
  });
});
