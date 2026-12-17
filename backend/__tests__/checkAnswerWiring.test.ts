import { afterAll, describe, expect, it, vi } from "vitest";
import { testHost } from "../../shared/__tests__/testHost.ts";
import type { RunPlanCallbacks, RunnerEnv } from "../../shared/harness/index.ts";

// A plan run hands the step check its answer tool: the server's
// step.answerDefinitions.stepCheck, and nothing when the server sent none
// (then the check can't say done). Only the check is given it.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});
vi.mock("../platform/audit.ts", () => ({
  audit: () => {},
  noteSession: () => {},
  auditSessionDeleted: () => {},
}));

const runners = await import("../sessions/runners.ts");
const sessionFile = await import("../sessions/sessionFile.ts");

afterAll(() => runners.resetRunners());

const checkTool = { type: "function", function: { name: "report_step_check" } };
const verdictTool = { type: "function", function: { name: "report_step_verdict" } };

async function callbacksFor(id: string, toolContext: object) {
  const env = {
    connector: { id: "c", name: "C", url: "http://x", hasKey: false } as any,
    model: "m",
    models: [],
    toolContext: { definitions: [], checkCommands: {}, ...toolContext } as any,
    host: testHost, toolsOn: false,
    modelOptions: {},
  } as RunnerEnv;
  await sessionFile.writeSession(id, {
    id, title: id, model: "m", contextStart: 0, attachments: [], usage: null, failed: null,
    messages: [{ role: "user", content: "Write the plan" }],
    plan: [{ id: "s1", text: "Do the thing", status: "pending" }],
    revision: 1,
  } as any);
  let seen: RunPlanCallbacks | null = null;
  const run = await runners.startRunner(id, env, {
    reply: () => async (_t: string, before: any) => ({ ok: true, messages: before }),
    run: async (cb: RunPlanCallbacks) => {
      seen = cb;
    },
  });
  await run.done;
  expect(seen).not.toBeNull();
  return seen as unknown as RunPlanCallbacks;
}

describe("the step check's answer tool on a plan run", () => {
  it("is the server's stepCheck answer definitions, and not the dispute's", async () => {
    const cb = await callbacksFor("with-answers", { step: { answerDefinitions: { stepCheck: [checkTool], stepDispute: [verdictTool] } } });
    expect(cb.checkAnswerDefinitions).toEqual([checkTool]);
    expect(cb.toolDefinitions).toEqual([]);
  }, 20_000);

  it("is none when the server sent no answer tools", async () => {
    expect((await callbacksFor("no-step", {})).checkAnswerDefinitions).toEqual([]);
    expect((await callbacksFor("no-answers", { step: { answerDefinitions: {} } })).checkAnswerDefinitions).toEqual([]);
  }, 20_000);
});
