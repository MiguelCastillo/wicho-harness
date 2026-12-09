import { afterAll, describe, expect, it, vi } from "vitest";
import { testHost } from "../../shared/__tests__/testHost.ts";
import { stepPrompt } from "../../shared/harness/index.ts";
import type { RunPlanCallbacks, RunnerEnv } from "../../shared/harness/index.ts";

// A plan's steps are told no plan-wide task: neither the plan's goal sentence
// nor the user's last message ("yes write it up"). The goal stays on the card.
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

const env = {
  connector: { id: "c", name: "C", url: "http://x", hasKey: false } as any,
  model: "m",
  models: [],
  toolContext: { definitions: [], checkCommands: {} } as any,
  host: testHost, toolsOn: false,
  modelOptions: {},
} as RunnerEnv;

afterAll(() => runners.resetRunners());

// Runs a one-step plan after "Write the plan" / "yes write it up", and returns
// the first step's prompt as the harness builds it from the runner's callbacks.
async function stepPromptFor(id: string, planSummary: string | null | undefined) {
  await sessionFile.writeSession(id, {
    id, title: id, model: "m", contextStart: 0, attachments: [], usage: null, failed: null,
    messages: [
      { role: "user", content: "Write the plan" },
      { role: "assistant", content: "", tool_calls: [{ id: "call-1", type: "function", function: { name: "create_plan", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "call-1", content: "Plan saved." },
      { role: "user", content: "yes write it up" },
    ],
    plan: [{ id: "s1", text: "Do the thing", status: "pending" }],
    planAnchor: "call-1",
    ...(planSummary === undefined ? {} : { planSummary }),
    revision: 1,
  } as any);
  let seen: RunPlanCallbacks | null = null;
  const run = await runners.startRunner(id, env, {
    reply: () => async (_t: string, before: any) => ({ ok: true, messages: before }),
    run: async (cb: RunPlanCallbacks) => {
      seen = cb;
      cb.planRunningRef.current = true;
      cb.setStep("s1", { status: "done" });
      cb.planRunningRef.current = false;
    },
  });
  await run.done;
  const cb = seen as RunPlanCallbacks | null;
  expect(cb).not.toBeNull();
  return { prompt: stepPrompt(cb!.planRef.current ?? [{ id: "s1", text: "Do the thing", status: "pending" as const }], 0) };
}

describe("what a plan run tells its steps", () => {
  it("sends neither the plan's goal nor the user's last message", async () => {
    const { prompt } = await stepPromptFor("with-goal", "  Name sessions after their first message  ");
    expect(prompt).toContain("Do step 1 of 1: Do the thing");
    expect(prompt).not.toContain("The task the plan is for");
    expect(prompt).not.toContain("Name sessions after their first message");
    expect(prompt).not.toContain("yes write it up");
  }, 20_000);

  it("sends no task block for an old plan without a goal either", async () => {
    for (const [i, goal] of [undefined, null, "", "   "].entries()) {
      const { prompt } = await stepPromptFor(`no-goal-${i}`, goal);
      expect(prompt).not.toContain("The task the plan is for");
      expect(prompt).not.toContain("yes write it up");
    }
  }, 20_000);
});
