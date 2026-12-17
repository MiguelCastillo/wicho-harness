import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

// The step verdict tool answers a failed step check with two separate
// answers (was the check right, is the step done now). It is offered only in
// that reply, so no chat or step request lists it, and Settings can't turn it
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
const { STEP_VERDICT_TOOLS, STEP_VERDICT_ANSWER } = await import("../tools/stepVerdict.ts");
const { STEP_VERDICT_TOOL, readStepVerdict } = await import("../../shared/harness/index.ts");
const { ToolError } = await import("../tools/toolkit.ts");

const ctx = { store: {}, chatId: "c", attachments: [], approved: null, todos: [] } as any;
const tool = STEP_VERDICT_TOOLS[0];
const good = { check_was_right: true, step_done_now: true, reason: "The check was right; I added the missing import." };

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

describe("the step verdict tool's arguments", () => {
  it("answers in one line for a valid call, either way round", async () => {
    expect(await tool.run(ctx, good)).toBe(STEP_VERDICT_ANSWER);
    expect(await tool.run(ctx, { ...good, check_was_right: false, step_done_now: true })).toBe(STEP_VERDICT_ANSWER);
  });

  it("keeps the two answers apart: right check, fixed now", () => {
    expect(readStepVerdict(good)).toEqual({
      verdict: { checkWasRight: true, stepDoneNow: true, reason: "The check was right; I added the missing import." },
    });
  });

  it("names the missing or non-boolean fields", async () => {
    await expect(tool.run(ctx, { reason: "x" })).rejects.toThrow(/check_was_right and step_done_now must be true or false/);
    await expect(tool.run(ctx, { ...good, step_done_now: "yes" })).rejects.toThrow(/^step_done_now must be true or false/);
    await expect(tool.run(ctx, { ...good, check_was_right: 1 })).rejects.toThrow(ToolError);
  });

  it("needs a reason, trimmed, and not too long", async () => {
    await expect(tool.run(ctx, { ...good, reason: "  " })).rejects.toThrow(/reason is required/);
    await expect(tool.run(ctx, { ...good, reason: "x".repeat(301) })).rejects.toThrow(/shorten it to under 300/);
    expect(readStepVerdict({ ...good, reason: "  fixed \n it " })).toMatchObject({ verdict: { reason: "fixed it" } });
  });

  it("ignores fields it doesn't know", () => {
    expect(readStepVerdict({ ...good, extra: 1 })).toHaveProperty("verdict");
  });

  it("changes nothing outside the reply", () => {
    expect(tool.effect).toBe("none");
    expect(tool.onlyIn).toBe("stepDispute");
  });
});

describe("where the step verdict tool is offered", () => {
  it("is registered, so a call to it runs", async () => {
    expect(allToolNames()).toContain(STEP_VERDICT_TOOL);
    expect(await route(["tools", "call"], "POST", { name: STEP_VERDICT_TOOL, arguments: JSON.stringify(good) })).toEqual({
      result: STEP_VERDICT_ANSWER,
    });
  });

  it("is not in a regular chat's tool list, its offered list or its prompt", async () => {
    const main = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work" });
    expect(names(main.definitions)).not.toContain(STEP_VERDICT_TOOL);
    expect(main.offered).not.toContain(STEP_VERDICT_TOOL);
    expect(main.systemPrompt).not.toContain(STEP_VERDICT_TOOL);
  });

  it("is not in a step's default tool list", async () => {
    const { step } = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", forSteps: true });
    expect(names(step.definitions)).not.toContain(STEP_VERDICT_TOOL);
    expect(step.systemPrompt).not.toContain(STEP_VERDICT_TOOL);
  });

  it("is a step's answer tool for the reply to a failed check only", async () => {
    const { step } = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", forSteps: true });
    expect(names(step.answerDefinitions.stepDispute)).toEqual([STEP_VERDICT_TOOL]);
    for (const [kind, defs] of Object.entries(step.answerDefinitions)) {
      if (kind !== "stepDispute") expect(names(defs as any[])).not.toContain(STEP_VERDICT_TOOL);
    }
  });

  it("is offered nowhere when the request has no tools", async () => {
    const { step } = await route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", forSteps: true, withoutTools: true });
    expect(step.answerDefinitions).toEqual({});
  });

  it("is not listed in Settings, and can't be turned off there", async () => {
    const settings = await route(["tools"], "GET");
    const listed = settings.groups.flatMap((g: any) => g.tools.map((t: any) => t.name));
    expect(listed).not.toContain(STEP_VERDICT_TOOL);
    await expect(route(["tools", STEP_VERDICT_TOOL], "PUT", { enabled: false })).rejects.toThrow(/No such tool/);
  });

  it("is allowed to every persona, whatever its list", () => {
    expect(personaRefusal(STEP_VERDICT_TOOL, { name: "Reader", tools: ["read_file"] } as any)).toBeNull();
  });
});
