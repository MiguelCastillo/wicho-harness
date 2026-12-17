import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

// The step question tool is how a blocked step's recovery reply asks the
// user: the question as a fixed field, not a "QUESTION:" line in the text. It
// is offered only in recovery replies, so no chat or other step request lists
// it, and Settings can't turn it off; the server only checks its arguments.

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
const { STEP_QUESTION_TOOLS, STEP_QUESTION_ANSWER } = await import("../tools/stepQuestion.ts");
const { STEP_QUESTION_TOOL, readStepQuestion } = await import("../../shared/harness/index.ts");
const { ToolError } = await import("../tools/toolkit.ts");

const ctx = { store: {}, chatId: "c", attachments: [], approved: null, todos: [] } as any;
const tool = STEP_QUESTION_TOOLS[0];
const asks = { question: "Discard your edit to Chat.tsx or stash it?" };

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

describe("the step question tool's arguments", () => {
  it("answers in one line for a valid call, telling the model to stop", async () => {
    expect(await tool.run(ctx, asks)).toBe(STEP_QUESTION_ANSWER);
    expect(STEP_QUESTION_ANSWER).toMatch(/Change nothing more/);
  });

  it("reads the question trimmed to one line", () => {
    expect(readStepQuestion({ question: "  Discard or\n  stash? " })).toEqual({ question: "Discard or stash?" });
  });

  it("needs a question that is a non-empty string, and not too long", async () => {
    await expect(tool.run(ctx, {})).rejects.toThrow(/^question is required/);
    await expect(tool.run(ctx, { question: "  " })).rejects.toThrow(/^question is required/);
    await expect(tool.run(ctx, { question: 3 })).rejects.toThrow(/^question must be a string/);
    await expect(tool.run(ctx, { question: "x".repeat(401) })).rejects.toThrow(/shorten it to under 400/);
    await expect(tool.run(ctx, {})).rejects.toThrow(ToolError);
  });

  it("ignores fields it doesn't know", () => {
    expect(readStepQuestion({ ...asks, extra: 1 })).toEqual(asks);
  });

  it("changes nothing, and answers recovery replies only", () => {
    expect(tool.effect).toBe("none");
    expect(tool.onlyIn).toBe("stepRecovery");
  });
});

describe("where the step question tool is offered", () => {
  it("is registered, so a call to it runs", async () => {
    expect(allToolNames()).toContain(STEP_QUESTION_TOOL);
    expect(await route(["tools", "call"], "POST", { name: STEP_QUESTION_TOOL, arguments: JSON.stringify(asks) })).toEqual({
      result: STEP_QUESTION_ANSWER,
    });
  });

  it("is not in a regular chat's tool list, its offered list or its prompt", async () => {
    const main = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work" });
    expect(names(main.definitions)).not.toContain(STEP_QUESTION_TOOL);
    expect(main.offered).not.toContain(STEP_QUESTION_TOOL);
    expect(main.systemPrompt).not.toContain(STEP_QUESTION_TOOL);
  });

  it("is not in a step's reply tool list or prompt", async () => {
    const { step } = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", forSteps: true });
    expect(names(step.definitions)).not.toContain(STEP_QUESTION_TOOL);
    expect(step.systemPrompt).not.toContain(STEP_QUESTION_TOOL);
  });

  it("is the answer tool for recovery replies only", async () => {
    const { step } = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", forSteps: true });
    expect(names(step.answerDefinitions.stepRecovery)).toEqual([STEP_QUESTION_TOOL]);
    for (const [kind, defs] of Object.entries(step.answerDefinitions)) {
      if (kind !== "stepRecovery") expect(names(defs as any[])).not.toContain(STEP_QUESTION_TOOL);
    }
  });

  it("is offered nowhere when the request has no tools", async () => {
    const { step } = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", forSteps: true, withoutTools: true });
    expect(step.answerDefinitions).toEqual({});
  });

  it("is not listed in Settings, and can't be turned off there", async () => {
    const settings = await route(["tools"], "GET");
    const listed = settings.groups.flatMap((g: any) => g.tools.map((t: any) => t.name));
    expect(listed).not.toContain(STEP_QUESTION_TOOL);
    await expect(route(["tools", STEP_QUESTION_TOOL], "PUT", { enabled: false })).rejects.toThrow(/No such tool/);
  });

  it("is allowed to every persona, whatever its list", () => {
    expect(personaRefusal(STEP_QUESTION_TOOL, { name: "Reader", tools: ["read_file"] } as any)).toBeNull();
  });
});
