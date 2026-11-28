import { describe, expect, it } from "vitest";
import { planRequests, systemPrompt } from "../../scripts/planScenario.ts";
import { settingOf, thinkFields } from "../../scripts/thinkMode.ts";
import { readProps } from "../../shared/connections/index";
import { QWEN_PROPS } from "../../shared/__tests__/capabilityFixtures";

const caps = readProps({ ...QWEN_PROPS, chat_template_caps: { ...QWEN_PROPS.chat_template_caps, reasoning_effort_levels: ["low", "medium", "xhigh"] } });
const thinking = (policy: "app" | "on" | "off", effort?: string) =>
  planRequests("run-x", 400).map((r) => `${r.label}:${settingOf(thinkFields(policy, r.round, effort, caps, r.kind)).thinking ? "on" : "off"}`);

describe("the plan scenario", () => {
  const reqs = planRequests("run-x", 400);
  it("has the chat, the plan, the checks and a turn after the plan, in the order the app sends them", () => {
    expect(reqs.map((r) => `${r.segment}|${r.kind}|${r.round}`)).toEqual([
      ...Array(8).fill(0).map((_, i) => `chat|reply|${[0, 0, 1, 0, 0, 0, 1, 0][i]}`),
      "plan|planning|0", "plan|planning|1",
      "plan|planStep|0", "plan|planStep|1", "check|stepCheck|0",
      "plan|planStep|0", "plan|planStep|1", "check|stepCheck|0",
      "plan|planStep|0", "check|stepCheck|0",
      "after the plan|reply|0",
    ]);
  });
  it("starts every plan step fresh: the step's own messages after the system prompt", () => {
    const first = reqs.find((r) => r.label === "step 2, first request")!;
    expect(first.messages.map((m: any) => m.role)).toEqual(["system", "user"]);
    expect(JSON.stringify(first.messages[1])).toContain("Do step 2");
    const after = reqs.find((r) => r.label === "step 2, after the tool")!;
    expect(after.messages.slice(0, 2)).toEqual(first.messages);
  });
  it("gives the check its own system prompt and only the read tools", () => {
    const check = reqs.find((r) => r.segment === "check")!;
    expect((check.messages[0] as any).content).toMatch(/check whether one step/);
    expect((check.tools as any[]).map((t) => t.function.name)).toEqual(["read_file", "list_directory", "search_files"]);
  });
  it("lets the turn after the plan see everything", () => {
    const last = reqs.at(-1)!;
    const text = JSON.stringify(last.messages);
    for (const word of ["Make a plan", "Do step 1", "Do step 3", "Lisbon", "Oslo"]) expect(text).toContain(word);
  });
  it("makes the system prompt the size asked for, the same every time", () => {
    expect(systemPrompt(5000).length).toBeGreaterThanOrEqual(5000);
    expect(systemPrompt(5000).length).toBeLessThan(5200);
    expect(systemPrompt(5000)).toBe(systemPrompt(5000));
  });
});

describe("thinking per request in the plan scenario, from the connector", () => {
  it("mixed: planning never, a step or check on at its first request, off after a tool result", () => {
    const t = thinking("app");
    expect(t.filter((x) => x.startsWith("planning"))).toEqual(["planning, first request:off", "planning, after the tool:off"]);
    expect(t).toContain("step 1, first request:on");
    expect(t).toContain("step 1, after the tool:off");
    expect(t).toContain("check of step 1:on");
    expect(t).toContain("chat turn after the plan:on");
  });
  it("on: everything thinks except planning", () => {
    const t = thinking("on");
    expect(t.filter((x) => x.endsWith(":off"))).toEqual(["planning, first request:off", "planning, after the tool:off"]);
  });
  it("off: nothing thinks", () => {
    expect(thinking("off").every((x) => x.endsWith(":off"))).toBe(true);
  });
  it("sends a listed effort only with thinking on", () => {
    const sent = planRequests("run-x", 400).map((r) => settingOf(thinkFields("app", r.round, "medium", caps, r.kind)));
    expect(sent.every((s) => (s.thinking ? s.effort === "medium" : s.effort === null))).toBe(true);
  });
});
