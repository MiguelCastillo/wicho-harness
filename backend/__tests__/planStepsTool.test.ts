import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

// The plan steps tool is how the steps turn inside a create_plan call answers:
// the goal, the steps and the notes as fixed fields. It is offered only in
// that turn, so no chat or step request lists it, a step is never handed it,
// and Settings can't turn it off; the server only checks its arguments.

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
const { PLAN_STEPS_ANSWER } = await import("../tools/plan.ts");
const { PLAN_STEPS_TOOL } = await import("../../shared/harness/index.ts");
const { load, save } = await import("../sessions/store.ts");

const answer = { summary: "Stuck steps retry on their own.", steps: [{ summary: "Retry stuck steps", text: "Edit agent.ts" }] };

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
const context = (extra: Record<string, unknown> = {}) => route(["tools", "context"], "POST", { attachments: [], promptDir: "/work", ...extra });

describe("where the plan steps tool is offered", () => {
  it("is registered, so a call to it runs", async () => {
    expect(allToolNames()).toContain(PLAN_STEPS_TOOL);
    expect(await route(["tools", "call"], "POST", { name: PLAN_STEPS_TOOL, arguments: JSON.stringify(answer) })).toEqual({
      result: PLAN_STEPS_ANSWER,
    });
  });

  it("is the chat's answer tool for the steps turn, and not in its tool list, offered list or prompt", async () => {
    const main = await context();
    expect(names(main.answerDefinitions.planSteps)).toEqual([PLAN_STEPS_TOOL]);
    expect(Object.keys(main.answerDefinitions)).toEqual(["planSteps"]);
    expect(names(main.definitions)).not.toContain(PLAN_STEPS_TOOL);
    expect(main.offered).not.toContain(PLAN_STEPS_TOOL);
    expect(main.systemPrompt).not.toContain(PLAN_STEPS_TOOL);
  });

  it("is never handed to a plan step, in its tool list or its answer tools", async () => {
    const { step } = await context({ forSteps: true });
    expect(names(step.definitions)).not.toContain(PLAN_STEPS_TOOL);
    expect(step.systemPrompt).not.toContain(PLAN_STEPS_TOOL);
    expect(Object.keys(step.answerDefinitions)).not.toContain("planSteps");
    for (const defs of Object.values(step.answerDefinitions)) expect(names(defs as any[])).not.toContain(PLAN_STEPS_TOOL);
  });

  it("is offered nowhere when the request has no tools", async () => {
    expect((await context({ withoutTools: true })).answerDefinitions).toEqual({});
  });

  it("is offered nowhere when create_plan is turned off, since there is no steps turn then", async () => {
    const store = await load();
    await save({ ...store, disabledTools: [...store.disabledTools, "create_plan"] });
    try {
      expect((await context()).answerDefinitions).toEqual({});
    } finally {
      await save(store);
    }
  });

  it("is not listed in Settings, and can't be turned off there", async () => {
    const settings = await route(["tools"], "GET");
    const listed = settings.groups.flatMap((g: any) => g.tools.map((t: any) => t.name));
    expect(listed).not.toContain(PLAN_STEPS_TOOL);
    await expect(route(["tools", PLAN_STEPS_TOOL], "PUT", { enabled: false })).rejects.toThrow(/No such tool/);
  });

  it("is allowed to every persona, whatever its list", () => {
    expect(personaRefusal(PLAN_STEPS_TOOL, { name: "Reader", tools: ["read_file"] } as any)).toBeNull();
  });
});
