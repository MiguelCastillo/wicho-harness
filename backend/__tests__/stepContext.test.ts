import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

// A plan step's request is built without the create_plan tool and without the
// text that explains it (a running plan never changes); the main chat's has
// both. The server builds both variants from the same pieces.

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests must never touch the real data folder.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  const dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => dir, default: { ...actual, homedir: () => dir } };
});

const { toolRoutes } = await import("../tools/tools.ts");
const { planInstructions } = await import("../tools/plan.ts");
const { threadInstructions } = await import("../work/threads.ts");

const ask = async (extra: Record<string, unknown> = {}) => {
  const body = { attachments: [], promptDir: "/work", ...extra };
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  await toolRoutes({ req, res, parts: ["tools", "context"], method: "POST", search: "" });
  return JSON.parse(text);
};
const names = (definitions: any[]) => definitions.map((d) => d.function.name);

describe("the tools and prompt of a plan step", () => {
  it("the main chat's request has create_plan and its instructions", async () => {
    const main = await ask({ forSteps: true });
    expect(names(main.definitions)).toContain("create_plan");
    expect(main.systemPrompt).toContain(planInstructions);
  });

  it("a step's request has no create_plan and no plan instructions", async () => {
    const { step } = await ask({ forSteps: true });
    expect(names(step.definitions)).not.toContain("create_plan");
    expect(step.systemPrompt).not.toContain(planInstructions);
    expect(step.systemPrompt).not.toContain("Before calling create_plan");
  });

  it("everything else is the same: the other tools, and the threads' instructions", async () => {
    const { definitions, step, systemPrompt } = await ask({ forSteps: true });
    expect(names(step.definitions)).toEqual(names(definitions).filter((n: string) => n !== "create_plan"));
    expect(step.systemPrompt).toContain(threadInstructions);
    expect(systemPrompt.length).toBeGreaterThan(step.systemPrompt.length);
  });

  it("the page's own request gets no step variant", async () => {
    expect((await ask()).step).toBeUndefined();
  });

  it("a model that takes no tools has none in a step either", async () => {
    const { step } = await ask({ forSteps: true, withoutTools: true });
    expect(step.definitions).toEqual([]);
  });
});
