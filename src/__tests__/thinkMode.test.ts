import { describe, expect, it } from "vitest";
import { isThinkMode, thinkFields } from "../../scripts/thinkMode";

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
