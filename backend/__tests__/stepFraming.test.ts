import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stepFraming, stepFramingFile } from "../prompt/stepFraming.ts";

// The framing of a plan step is a file of its own (content/prompts/plan/step-framing.md),
// shipped with the app, persona-like but not a persona. Tests that write a file use
// a folder of their own, never the real one.

const dirs: string[] = [];
const tempDir = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wicho-step-framing-"));
  dirs.push(dir);
  return dir;
};
const fileWith = async (text: string) => {
  const file = path.join(await tempDir(), "step-framing.md");
  await writeFile(file, text);
  return file;
};
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("the shipped step framing", () => {
  it("is in a plan folder of content/prompts/, not with the personas", () => {
    expect(stepFramingFile()).toMatch(/content[\\/]prompts[\\/]plan[\\/]step-framing\.md$/);
    expect(stepFramingFile()).not.toMatch(/personas/);
  });

  it("describes the job: one step, on its own, finished, checked and reported", async () => {
    const framing = await stepFraming();
    expect(framing.reason).toBeUndefined();
    const text = framing.text!;
    expect(text.length).toBeGreaterThan(200);
    expect(text).toContain("on your own on one step of a plan");
    expect(text).toContain("no one to talk to in the middle of the step");
    expect(text).toContain("finished, checked");
    expect(text).toContain("reported in your closing reply");
  });

  // The stop-or-ask rule is said once, in each step's message next to the task
  // (STEP_STUCK_NOTE in shared/harness/plan.ts), never again in the framing.
  it("leaves the stop-or-ask rule to the step's message", async () => {
    const text = (await stepFraming()).text!;
    expect(text).not.toMatch(/not yours to change/i);
    expect(text).not.toMatch(/asks? the user/i);
  });

  it("is only the framing: nothing in it addressed to people", async () => {
    const text = (await stepFraming()).text!;
    expect(text.startsWith("You are an agent")).toBe(true);
    expect(text).not.toMatch(/^#/m);
  });
});

describe("stepFraming", () => {
  it("returns the file's text without the blank lines around it", async () => {
    expect(await stepFraming(await fileWith("\n\n  Do one step.\n\n"))).toEqual({ text: "Do one step." });
  });

  it("gives no text and a plain reason when the file is missing, without throwing", async () => {
    const missing = path.join(os.tmpdir(), "wicho-no-such-framing", "step-framing.md");
    const framing = await stepFraming(missing);
    expect(framing.text).toBeNull();
    expect(framing.reason).toMatch(/couldn't be read from .*step-framing\.md/);
  });

  it("gives no text and a plain reason when the file is empty", async () => {
    const framing = await stepFraming(await fileWith(" \n\n "));
    expect(framing.text).toBeNull();
    expect(framing.reason).toMatch(/file is empty/);
  });

  it("gives no text and a plain reason when the path can't be read as a file", async () => {
    const dir = path.join(await tempDir(), "step-framing.md");
    await mkdir(dir);
    const framing = await stepFraming(dir);
    expect(framing.text).toBeNull();
    expect(framing.reason).toMatch(/couldn't be read from/);
  });
});
