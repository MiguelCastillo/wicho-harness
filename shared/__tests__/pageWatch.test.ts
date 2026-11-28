import { describe, expect, it } from "vitest";
import { pushEntry, PAGE_WATCH_MAX_ENTRIES, summarizeWatch, type WatchEntry } from "../state/pageWatch";

const e = (t: number, kind: WatchEntry["kind"], a: number, b = 0, what = "x"): WatchEntry => ({ t, kind, what, a, b });

describe("summarizeWatch", () => {
  it("names the entry before a jump to 0 after a viewport resize", () => {
    const s = summarizeWatch([
      e(1000, "focusin", 600, 0, "INPUT.MuiInputBase"),
      e(1010, "vvresize", 400, 0, "visualViewport"),
      e(1020, "scroll", 0, 0, "window"),
    ]);
    expect(s.scrollBefore).toBe(600);
    expect(s.scrollLowest).toBe(0);
    expect(s.wentToZero).toBe(true);
    expect(s.zeroAt).toBe(20);
    expect(s.before?.kind).toBe("vvresize");
  });

  it("reports no jump when the page stays put", () => {
    const s = summarizeWatch([e(0, "focusin", 600), e(5, "vvresize", 400), e(9, "scroll", 580)]);
    expect(s.wentToZero).toBe(false);
    expect(s.zeroAt).toBeNull();
    expect(s.before).toBeNull();
    expect(s.scrollLowest).toBe(580);
  });

  it("does not call a page that began at 0 a jump", () => {
    const s = summarizeWatch([e(0, "focusin", 0), e(5, "scroll", 0)]);
    expect(s.wentToZero).toBe(false);
  });
});

describe("pushEntry", () => {
  it("caps entries and replaces odd labels", () => {
    const list: WatchEntry[] = [];
    for (let i = 0; i < PAGE_WATCH_MAX_ENTRIES + 10; i++) pushEntry(list, e(i, "scroll", 1, 0, "has spaces"));
    expect(list.length).toBe(PAGE_WATCH_MAX_ENTRIES);
    expect(list[0].what).toBe("other");
  });
});
