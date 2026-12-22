import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

// The step result tool is how a plan step's own reply says how it ended:
// finished, or blocked with a question for the user, as fixed fields, never
// words in its text (a step that wrote "I stopped to ask" was counted done).
// It is the answer tool of every plan step reply ("stepResult"), so no chat
// reply or check lists it, and Settings can't turn it off;
// the server only checks its arguments.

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
const { STEP_RESULT_TOOLS, STEP_FINISHED_ANSWER, STEP_BLOCKED_ANSWER } = await import("../tools/stepResult.ts");
const { STEP_RESULT_TOOL, readStepResult } = await import("../../shared/harness/index.ts");
const { ToolError } = await import("../tools/toolkit.ts");

const ctx = { store: {}, chatId: "c", attachments: [], approved: null, todos: [] } as any;
const tool = STEP_RESULT_TOOLS[0];
const blocked = { finished: false, question: "Merge steps 2 and 3, or do step 2 alone?" };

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

describe("the step result tool's arguments", () => {
  it("answers a finished step: no more changes, write the closing reply", async () => {
    expect(await tool.run(ctx, { finished: true })).toBe(STEP_FINISHED_ANSWER);
    expect(STEP_FINISHED_ANSWER).toMatch(/closing reply/);
  });

  it("answers a blocked step: it waits for the user, change nothing more", async () => {
    expect(await tool.run(ctx, blocked)).toBe(STEP_BLOCKED_ANSWER);
    expect(STEP_BLOCKED_ANSWER).toMatch(/waits for the user's answer/);
    expect(STEP_BLOCKED_ANSWER).toMatch(/Change nothing more/);
  });

  it("reads finished, and a blocked step's question trimmed to one line", () => {
    expect(readStepResult({ finished: true })).toEqual({ result: { finished: true } });
    expect(readStepResult({ finished: false, question: "  Merge or\n  split? " })).toEqual({
      result: { finished: false, question: "Merge or split?" },
    });
  });

  it("needs finished as a boolean", async () => {
    await expect(tool.run(ctx, {})).rejects.toThrow(/^finished must be true or false/);
    await expect(tool.run(ctx, { finished: "yes" })).rejects.toThrow(/^finished must be true or false/);
    await expect(tool.run(ctx, {})).rejects.toThrow(ToolError);
  });

  it("needs a short question when not finished", async () => {
    await expect(tool.run(ctx, { finished: false })).rejects.toThrow(/^question is required when finished is false/);
    await expect(tool.run(ctx, { finished: false, question: "  " })).rejects.toThrow(/^question is required/);
    await expect(tool.run(ctx, { finished: false, question: 3 })).rejects.toThrow(/^question must be a string/);
    await expect(tool.run(ctx, { finished: false, question: "x".repeat(401) })).rejects.toThrow(/shorten it to under 400/);
  });

  it("refuses a question on a finished step, since asking means it isn't finished", async () => {
    await expect(tool.run(ctx, { finished: true, question: "Merge?" })).rejects.toThrow(/a finished step asks no question/);
    expect(readStepResult({ finished: true, question: "  " })).toEqual({ result: { finished: true } });
  });

  it("ignores fields it doesn't know", () => {
    expect(readStepResult({ ...blocked, extra: 1 })).toEqual({ result: { finished: false, question: blocked.question } });
  });

  it("changes nothing, and answers plan step replies only", () => {
    expect(tool.effect).toBe("none");
    expect(tool.onlyIn).toBe("stepResult");
  });
});

describe("where the step result tool is offered", () => {
  it("is registered, so a call to it runs", async () => {
    expect(allToolNames()).toContain(STEP_RESULT_TOOL);
    expect(await route(["tools", "call"], "POST", { name: STEP_RESULT_TOOL, arguments: JSON.stringify({ finished: true }) })).toEqual({
      result: STEP_FINISHED_ANSWER,
    });
  });

  it("is not in a regular chat's tool list, its offered list, its prompt or its answer tools", async () => {
    const main = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work" });
    expect(names(main.definitions)).not.toContain(STEP_RESULT_TOOL);
    expect(main.offered).not.toContain(STEP_RESULT_TOOL);
    expect(main.systemPrompt).not.toContain(STEP_RESULT_TOOL);
    // A create_plan steps turn uses the chat's answer tools: it is not
    // among them.
    for (const defs of Object.values(main.answerDefinitions)) expect(names(defs as any[])).not.toContain(STEP_RESULT_TOOL);
  });

  it("is not in a step's plain tool list or prompt: the page adds it to every step reply", async () => {
    const { step } = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", forSteps: true });
    expect(names(step.definitions)).not.toContain(STEP_RESULT_TOOL);
    expect(step.systemPrompt).not.toContain(STEP_RESULT_TOOL);
  });

  it("is the answer tool of every step reply, and of no other kind (the check's included)", async () => {
    const { step } = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", forSteps: true });
    expect(names(step.answerDefinitions.stepResult)).toEqual([STEP_RESULT_TOOL]);
    for (const [kind, defs] of Object.entries(step.answerDefinitions)) {
      if (kind !== "stepResult") expect(names(defs as any[])).not.toContain(STEP_RESULT_TOOL);
    }
    expect(names(step.answerDefinitions.stepCheck)).not.toContain(STEP_RESULT_TOOL);
  });

  it("is offered nowhere when the request has no tools", async () => {
    const { step } = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", forSteps: true, withoutTools: true });
    expect(step.answerDefinitions).toEqual({});
  });

  it("is not listed in Settings, and can't be turned off there", async () => {
    const settings = await route(["tools"], "GET");
    const listed = settings.groups.flatMap((g: any) => g.tools.map((t: any) => t.name));
    expect(listed).not.toContain(STEP_RESULT_TOOL);
    await expect(route(["tools", STEP_RESULT_TOOL], "PUT", { enabled: false })).rejects.toThrow(/No such tool/);
  });

  it("is allowed to every persona, whatever its list", () => {
    expect(personaRefusal(STEP_RESULT_TOOL, { name: "Reader", tools: ["read_file"] } as any)).toBeNull();
  });
});
