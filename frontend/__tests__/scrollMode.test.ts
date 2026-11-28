import { afterEach, describe, expect, it, vi } from "vitest";
import { pinsOnSend, readScrollMode, setScrollMode } from "../scroll/scrollMode";

const store = (initial?: string) => {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set("wicho:scroll-mode", initial);
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
};

afterEach(() => vi.unstubAllGlobals());

describe("scrollMode", () => {
  it("moves the sent message to the top until changed", () => {
    vi.stubGlobal("localStorage", store());
    expect(readScrollMode()).toBe("pin");
  });

  it("ignores a saved value it doesn't know", () => {
    vi.stubGlobal("localStorage", store("sideways"));
    expect(readScrollMode()).toBe("pin");
  });

  it("keeps an explicit choice of following the bottom", () => {
    vi.stubGlobal("localStorage", store("follow"));
    expect(readScrollMode()).toBe("follow");
  });

  it("keeps the choice in this browser", () => {
    vi.stubGlobal("localStorage", store());
    vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
    setScrollMode("follow");
    expect(readScrollMode()).toBe("follow");
    setScrollMode("pin");
    expect(readScrollMode()).toBe("pin");
  });

  it("pins a sent message only in pin mode, and reads the choice at each send", () => {
    vi.stubGlobal("localStorage", store());
    vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
    expect(pinsOnSend(readScrollMode())).toBe(true);
    setScrollMode("follow");
    expect(pinsOnSend(readScrollMode())).toBe(false);
    setScrollMode("pin");
    expect(pinsOnSend(readScrollMode())).toBe(true);
  });

  it("is pin when storage can't be read", () => {
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("blocked");
      },
    });
    expect(readScrollMode()).toBe("pin");
  });
});
