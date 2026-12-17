import { afterEach, describe, expect, it, vi } from "vitest";
import { readSectionOpen, setSectionOpen } from "../state/panelSections";

const store = () => {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
};

afterEach(() => vi.unstubAllGlobals());

describe("panelSections", () => {
  it("is open until folded", () => {
    vi.stubGlobal("localStorage", store());
    expect(readSectionOpen("sessions")).toBe(true);
    expect(readSectionOpen("work")).toBe(true);
    expect(readSectionOpen("jobs")).toBe(true);
  });

  it("keeps the choice in this browser", () => {
    vi.stubGlobal("localStorage", store());
    setSectionOpen("work", false);
    expect(readSectionOpen("work")).toBe(false);
    // The other sections are untouched.
    expect(readSectionOpen("sessions")).toBe(true);
    setSectionOpen("work", true);
    expect(readSectionOpen("work")).toBe(true);
  });

  it("is open when storage can't be read", () => {
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("blocked");
      },
    });
    expect(readSectionOpen("sessions")).toBe(true);
  });
});