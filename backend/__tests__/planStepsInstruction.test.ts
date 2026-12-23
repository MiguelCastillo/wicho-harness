import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { planStepsInstruction, planStepsInstructionFile } from "../prompt/planStepsInstruction.ts";
import { serverHost } from "../sessions/harnessHost.ts";

// The wording of the request for a plan's steps, sent after the handoff
// summary, is a file of its own (content/prompts/plan-steps-instructions.md),
// next to the handoff instructions and shipped with the app. Tests that write
// a file use a folder of their own, never the real one.

const dirs: string[] = [];
const fileWith = async (text: string) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wicho-plan-steps-"));
  dirs.push(dir);
  const file = path.join(dir, "plan-steps-instructions.md");
  await writeFile(file, text);
  return file;
};
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("the shipped plan steps instructions", () => {
  it("are in content/prompts/, next to the handoff instructions", () => {
    expect(planStepsInstructionFile()).toMatch(/content[\\/]prompts[\\/]plan-steps-instructions\.md$/);
  });

  it("the loader returns the file's text, trimmed", async () => {
    const raw = await readFile(planStepsInstructionFile(), "utf8");
    expect(await planStepsInstruction()).toBe(raw.trim());
  });

  it("ask for the plan from the chat and the summary, with the user's words winning", async () => {
    const text = await planStepsInstruction();
    expect(text).toContain("calling the one tool offered with this message");
    expect(text).toContain("the handoff summary you just wrote");
    expect(text).toContain("my words win");
    expect(text).toContain("a step follows its own text when the two disagree");
    expect(text).toContain("reply with the one tool call");
  });

  it("carry the step-writing guidance from create_plan's instructions", async () => {
    const text = await planStepsInstruction();
    for (const field of ["`summary`", "`steps`", "`text`", "`context`"]) expect(text, field).toContain(field);
    expect(text).toContain("across ALL of my messages");
    expect(text).toContain("never write a solution you picked into it");
    expect(text).toContain("One step is one change with one check");
    expect(text).toContain("written so someone could check it from the diff alone");
    expect(text).toContain("end constraints");
    expect(text).toContain('"build the entire complex thing from scratch" is not one turn');
    expect(text).toContain("at most about 8 words");
    expect(text).toContain("Label decisions the plan itself made separately from what I stated");
  });

  it("is only the message: nothing in it addressed to people", async () => {
    const text = await planStepsInstruction();
    expect(text.startsWith("Now write the plan")).toBe(true);
    expect(text).not.toMatch(/^#/m);
  });

  it("reaches the harness through the server's Host", async () => {
    expect(await serverHost.planStepsInstruction!()).toBe(await planStepsInstruction());
  });
});

describe("planStepsInstruction", () => {
  it("returns the file's text without the blank lines around it", async () => {
    expect(await planStepsInstruction(await fileWith("\n\n  Write the steps.\n\n"))).toBe("Write the steps.");
  });

  it("reads the file each time, so a change applies to the next plan", async () => {
    const file = await fileWith("First wording.");
    expect(await planStepsInstruction(file)).toBe("First wording.");
    await writeFile(file, "Second wording.");
    expect(await planStepsInstruction(file)).toBe("Second wording.");
  });

  it("says in plain words which file couldn't be read", async () => {
    const missing = path.join(os.tmpdir(), "wicho-no-such-prompt", "plan-steps-instructions.md");
    await expect(planStepsInstruction(missing)).rejects.toThrow(/couldn't be read from .*plan-steps-instructions\.md/);
  });

  it("refuses an empty file instead of sending an empty request", async () => {
    await expect(planStepsInstruction(await fileWith(" \n\n "))).rejects.toThrow(/file is empty/);
  });
});
