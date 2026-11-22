import { describe, expect, it } from "vitest";
import { anthropic } from "../connections/anthropic.ts";
import { llama } from "../connections/llama.ts";
import type { CountPlan } from "../connections/types.ts";

const tools = [{ type: "function", function: { name: "read_file", description: "Reads", parameters: { type: "object", properties: {} } } }];
const plan = (c = anthropic, api: any = "anthropic"): CountPlan => {
  const p = c.countPlan(api, "m1", "SYS", tools);
  if (p === "unsupported") throw new Error("unsupported");
  return p;
};

describe("countPlan", () => {
  it("builds three Anthropic count_tokens requests", () => {
    const p = plan();
    for (const r of [p.baseline, p.withSystem, p.withTools]) {
      expect(r.path).toBe("/v1/messages/count_tokens");
      expect(r.headers["anthropic-version"]).toBe("2023-06-01");
      expect(r.body.model).toBe("m1");
      expect(r.body.messages).toEqual([{ role: "user", content: "hi" }]);
    }
    expect(p.baseline.body).not.toHaveProperty("system");
    expect(p.baseline.body).not.toHaveProperty("tools");
    expect(p.withSystem.body.system).toBe("SYS");
    expect(p.withSystem.body).not.toHaveProperty("tools");
    expect(p.withTools.body).not.toHaveProperty("system");
  });

  it("sends tools in the Messages wire's own shape", () => {
    expect(plan().withTools.body.tools).toEqual([{ name: "read_file", description: "Reads", input_schema: { type: "object", properties: {} } }]);
  });

  it("includes nothing of the conversation", () => {
    const p = plan();
    expect(JSON.stringify([p.baseline, p.withSystem, p.withTools])).not.toMatch(/assistant/);
  });

  it("reads a good answer, a missing field and an error body", () => {
    const { read } = plan();
    expect(read({ input_tokens: 12 })).toBe(12);
    expect(read({ input_tokens: 0 })).toBe(0);
    expect(read({})).toBeUndefined();
    expect(read({ input_tokens: "12" })).toBeUndefined();
    expect(read({ type: "error", error: { message: "no" } })).toBeUndefined();
    expect(read(null)).toBeUndefined();
  });

  it("llama.cpp counts on its Messages API and is unsupported on the OpenAI one", () => {
    expect(plan(llama, "anthropic").withSystem.path).toBe("/v1/messages/count_tokens");
    expect(plan(llama, undefined).baseline.body.model).toBe("m1");
    expect(llama.countPlan("openai", "m1", "SYS", tools)).toBe("unsupported");
  });
});
