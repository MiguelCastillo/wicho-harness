import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

// The step check tool is how the check answers: done as a fixed field, what
// the step still needs beside it. It is offered only to the check's own model
// call, so no chat or step reply request lists it, and Settings can't turn it
// off; the server only checks its arguments.

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests must never touch the real data folder.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  const dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => dir, default: { ...actual, homedir: () => dir } };
});

const { toolRoutes, allToolNames, personaRefusal } = await import("../tools/tools.ts");
const { STEP_CHECK_TOOLS, STEP_CHECK_ANSWER } = await import("../tools/stepCheck.ts");
const { STEP_CHECK_TOOL, readStepCheck } = await import("../../shared/harness/index.ts");
const { ToolError } = await import("../tools/toolkit.ts");

const ctx = { store: {}, chatId: "c", attachments: [], approved: null, todos: [] } as any;
const tool = STEP_CHECK_TOOLS[0];
const done = { done: true, reason: "The import is added and used." };
const notDone = { done: false, missing: "parseVerdict still reads the text", reason: "The reader wasn't changed." };

const route = async (parts: string[], method: string, body: Record<string, unknown> = {}) => {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  let text = "";
  const res = {
    statusCode: 200,
    setHeader() {},
    end: (t: string) => void (text = t),
  } as unknown as ServerResponse;
  await toolRoutes({ req, res, parts, method, search: "" });
  return JSON.parse(text);
};
const names = (definitions: any[]) => definitions.map((d) => d.function.name);

describe("the step check tool's arguments", () => {
  it("answers in one line for a valid call, done or not", async () => {
    expect(await tool.run(ctx, done)).toBe(STEP_CHECK_ANSWER);
    expect(await tool.run(ctx, notDone)).toBe(STEP_CHECK_ANSWER);
  });

  it("reads done, missing and reason as given", () => {
    expect(readStepCheck(done)).toEqual({ check: { done: true, reason: "The import is added and used." } });
    expect(readStepCheck(notDone)).toEqual({
      check: { done: false, missing: "parseVerdict still reads the text", reason: "The reader wasn't changed." },
    });
  });

  it("needs done as a boolean, not a word", async () => {
    await expect(tool.run(ctx, { reason: "x" })).rejects.toThrow(/^done must be true or false/);
    await expect(tool.run(ctx, { ...done, done: "DONE" })).rejects.toThrow(/^done must be true or false/);
    await expect(tool.run(ctx, { ...done, done: 1 })).rejects.toThrow(ToolError);
  });

  it("needs missing when done is false", async () => {
    await expect(tool.run(ctx, { done: false, reason: "x" })).rejects.toThrow(/missing is required when done is false/);
    await expect(tool.run(ctx, { ...notDone, missing: "  " })).rejects.toThrow(/missing is required/);
    await expect(tool.run(ctx, { ...notDone, missing: 3 })).rejects.toThrow(/missing must be a string/);
    await expect(tool.run(ctx, { ...notDone, missing: "x".repeat(601) })).rejects.toThrow(/shorten it to under 600/);
  });

  it("refuses done with something missing instead of guessing which is meant", async () => {
    await expect(tool.run(ctx, { ...done, missing: "the step isn't done" })).rejects.toThrow(/done is true but missing names something/);
    expect(readStepCheck({ ...done, missing: "" })).toEqual({ check: { done: true, reason: done.reason } });
    expect(readStepCheck({ ...done, missing: null })).toHaveProperty("check");
  });

  it("needs a reason, trimmed to one line, and not too long", async () => {
    await expect(tool.run(ctx, { ...done, reason: "  " })).rejects.toThrow(/reason is required/);
    await expect(tool.run(ctx, { ...done, reason: "x".repeat(301) })).rejects.toThrow(/shorten it to under 300/);
    expect(readStepCheck({ ...notDone, reason: "  not \n changed ", missing: " a \n b " })).toMatchObject({
      check: { reason: "not changed", missing: "a b" },
    });
  });

  it("ignores fields it doesn't know", () => {
    expect(readStepCheck({ ...done, extra: 1 })).toHaveProperty("check");
  });

  it("changes nothing, and answers the check only", () => {
    expect(tool.effect).toBe("none");
    expect(tool.onlyIn).toBe("stepCheck");
  });
});

describe("where the step check tool is offered", () => {
  it("is registered, so a call to it runs", async () => {
    expect(allToolNames()).toContain(STEP_CHECK_TOOL);
    expect(await route(["tools", "call"], "POST", { name: STEP_CHECK_TOOL, arguments: JSON.stringify(notDone) })).toEqual({
      result: STEP_CHECK_ANSWER,
    });
  });

  it("is not in a regular chat's tool list, its offered list or its prompt", async () => {
    const main = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work" });
    expect(names(main.definitions)).not.toContain(STEP_CHECK_TOOL);
    expect(main.offered).not.toContain(STEP_CHECK_TOOL);
    expect(main.systemPrompt).not.toContain(STEP_CHECK_TOOL);
  });

  it("is not in a step's reply tool list or prompt", async () => {
    const { step } = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", forSteps: true });
    expect(names(step.definitions)).not.toContain(STEP_CHECK_TOOL);
    expect(step.systemPrompt).not.toContain(STEP_CHECK_TOOL);
  });

  it("is the answer tool for the step check only, not the reply after a failed check", async () => {
    const { step } = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", forSteps: true });
    expect(names(step.answerDefinitions.stepCheck)).toEqual([STEP_CHECK_TOOL]);
    expect(names(step.answerDefinitions.stepDispute)).not.toContain(STEP_CHECK_TOOL);
  });

  it("is offered nowhere when the request has no tools", async () => {
    const { step } = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", forSteps: true, withoutTools: true });
    expect(step.answerDefinitions).toEqual({});
  });

  it("is not listed in Settings, and can't be turned off there", async () => {
    const settings = await route(["tools"], "GET");
    const listed = settings.groups.flatMap((g: any) => g.tools.map((t: any) => t.name));
    expect(listed).not.toContain(STEP_CHECK_TOOL);
    await expect(route(["tools", STEP_CHECK_TOOL], "PUT", { enabled: false })).rejects.toThrow(/No such tool/);
  });

  it("is allowed to every persona, whatever its list", () => {
    expect(personaRefusal(STEP_CHECK_TOOL, { name: "Reader", tools: ["read_file"] } as any)).toBeNull();
  });
});
