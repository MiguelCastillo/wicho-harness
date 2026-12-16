// ToolContext.inStep through the real tool route: true only when the turn
// loop says the call is a plan step's (planStep in the body) and this server
// is running a step in that chat (stepRunningHere). The body alone never sets it.
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolContext } from "../tools/toolkit.ts";

const { stepRunning } = vi.hoisted(() => ({ stepRunning: { value: false, asked: [] as string[] } }));
vi.mock("../sessions/runners.ts", async (original) => ({
  ...(await original<object>()),
  stepRunningHere: (id: string) => {
    stepRunning.asked.push(id);
    return stepRunning.value;
  },
}));

const { toolRoutes, toolSpecs } = await import("../tools/tools.ts");

const call = async (body: object) => {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  await toolRoutes({ req, res, parts: ["tools", "call"], method: "POST", search: "" });
  return JSON.parse(text);
};

// add_idea is always allowed; its run is replaced so the test sees the context it got.
const tool = toolSpecs().find((t) => t.name === "add_idea")!;
let seen: ToolContext | null = null;
let spy: ReturnType<typeof vi.spyOn>;

const idea = (extra: object = {}) =>
  call({ name: "add_idea", arguments: { text: "An idea." }, chatId: "chat-1", attachments: [], ...extra });

beforeEach(() => {
  seen = null;
  stepRunning.value = false;
  stepRunning.asked = [];
  spy = vi.spyOn(tool, "run").mockImplementation(async (ctx) => {
    seen = ctx;
    return "ok";
  });
});

afterEach(() => spy.mockRestore());

describe("a tool call's inStep", () => {
  it("is true for a plan step's call while that chat has a step running here", async () => {
    stepRunning.value = true;
    expect(await idea({ planStep: true })).toEqual({ result: "ok" });
    expect(seen!.inStep).toBe(true);
    expect(stepRunning.asked).toEqual(["chat-1"]);
  });

  it("is absent from a chat reply's call, even while a step runs (a side question)", async () => {
    stepRunning.value = true;
    await idea();
    expect(seen).not.toBeNull();
    expect(seen!.inStep).toBeUndefined();
  });

  it("is absent when the call claims a step but no step runs here", async () => {
    stepRunning.value = false;
    await idea({ planStep: true });
    expect(seen!.inStep).toBeUndefined();
  });

  it("is absent for a claim that isn't exactly true, or a body that sets inStep itself", async () => {
    stepRunning.value = true;
    await idea({ planStep: "true" });
    expect(seen!.inStep).toBeUndefined();
    await idea({ inStep: true });
    expect(seen!.inStep).toBeUndefined();
  });
});
