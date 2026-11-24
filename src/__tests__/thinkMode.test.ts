import { describe, expect, it } from "vitest";
import { effortLabel, isThinkMode, settingOf, thinkFields } from "../../scripts/thinkMode";

const flag = (f: Record<string, unknown>) => (f.chat_template_kwargs as { enable_thinking: boolean }).enable_thinking;

describe("scripted bench thinking setting", () => {
  it("app mode follows the connector: on at round 0, off after", () => {
    expect(flag(thinkFields("app", 0))).toBe(true);
    expect(flag(thinkFields("app", 1))).toBe(false);
  });
  it("on mode is true at every round", () => {
    expect(flag(thinkFields("on", 0))).toBe(true);
    expect(flag(thinkFields("on", 1))).toBe(true);
  });
  it("off mode is false at every round", () => {
    expect(flag(thinkFields("off", 0))).toBe(false);
    expect(flag(thinkFields("off", 1))).toBe(false);
  });
  it("knows its three names", () => {
    expect(["app", "on", "off"].every(isThinkMode)).toBe(true);
    expect(isThinkMode("maybe")).toBe(false);
  });
});

describe("scripted bench per-request setting", () => {
  const caps = { adaptiveThinking: false, efforts: [], template: { effortLevels: ["low", "medium"] } };
  it("reports thinking and the effort actually sent", () => {
    expect(settingOf(thinkFields("app", 0, "medium", caps))).toEqual({ thinking: true, effort: "medium" });
    expect(settingOf(thinkFields("app", 1, "medium", caps))).toEqual({ thinking: false, effort: null });
    expect(settingOf(thinkFields("off", 0))).toEqual({ thinking: false, effort: null });
    expect(settingOf({})).toEqual({ thinking: null, effort: null });
  });
});

describe("scripted bench reasoning effort", () => {
  const caps = { adaptiveThinking: false, efforts: [], template: { effortLevels: ["low", "medium", "xhigh"] } };
  const kwargs = (f: Record<string, unknown>) => f.chat_template_kwargs as Record<string, unknown>;
  it("asks the connector: a listed level is sent with thinking on", () => {
    expect(kwargs(thinkFields("app", 0, "low", caps)).reasoning_effort).toBe("low");
    expect(kwargs(thinkFields("on", 1, "medium", caps)).reasoning_effort).toBe("medium");
  });
  it("sends nothing for no level, an unlisted level, unknown levels, or thinking off", () => {
    // No level given: the connector's own default applies (medium, listed here).
    expect(kwargs(thinkFields("app", 0, undefined, caps)).reasoning_effort).toBe("medium");
    expect("reasoning_effort" in kwargs(thinkFields("app", 0, undefined, { ...caps, template: { effortLevels: ["low", "xhigh"] } }))).toBe(false);
    expect("reasoning_effort" in kwargs(thinkFields("app", 0, "high", caps))).toBe(false);
    expect("reasoning_effort" in kwargs(thinkFields("app", 0, "low"))).toBe(false);
    expect("reasoning_effort" in kwargs(thinkFields("app", 1, "low", caps))).toBe(false);
    expect("reasoning_effort" in kwargs(thinkFields("off", 0, "low", caps))).toBe(false);
  });
  it("without --effort the connector's own default is sent: medium when listed", () => {
    // The bench passes no level; the llama connector then applies the app's default.
    expect(kwargs(thinkFields("app", 0, undefined, caps)).reasoning_effort).toBe("medium");
    expect(settingOf(thinkFields("app", 0, undefined, caps))).toEqual({ thinking: true, effort: "medium" });
    // --effort xhigh reproduces the old "nothing set" behaviour (the model's own level).
    expect(kwargs(thinkFields("app", 0, "xhigh", caps)).reasoning_effort).toBe("xhigh");
  });
  it("without --effort on a model that does not list medium, nothing is sent", () => {
    const noMedium = { ...caps, template: { effortLevels: ["low", "xhigh"] } };
    expect(settingOf(thinkFields("app", 0, undefined, noMedium))).toEqual({ thinking: true, effort: null });
  });
  it("names the default level plainly", () => {
    expect(effortLabel(undefined)).toBe("default");
    expect(effortLabel("low")).toBe("low");
  });
});
