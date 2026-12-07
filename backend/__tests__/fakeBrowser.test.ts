import { afterEach, describe, expect, it } from "vitest";

import { BrowserTimeout, resetBrowserRunner, setBrowserRunner, visitPage, type BrowserVisit } from "../io/browser.ts";
import { fakeBrowser, refusingBrowserRunner, UnmockedBrowserError } from "./support/fakeBrowser.ts";

const visit: BrowserVisit = { chrome: "/Applications/Chrome", url: "http://localhost:5173/", why: "inspect.profile", timeoutMs: 20_000, scripts: [] };

afterEach(() => {
  resetBrowserRunner();
});

describe("fakeBrowser", () => {
  it("answers a visit from the first handler whose URL matches", async () => {
    const browser = fakeBrowser([
      { url: "http://other/", title: "wrong" },
      { url: /localhost:5173/, title: "wicho", status: 201 },
      { url: () => true, title: "later" },
    ]);
    expect(await visitPage(visit)).toEqual({ finalUrl: "http://localhost:5173/", status: 201, title: "wicho", results: [] });
    expect((await visitPage({ ...visit, url: "http://example.com/" })).title).toBe("later");
    browser.restore();
  });

  it("gives each script its answer by source and place, an empty value when none", async () => {
    fakeBrowser([{ url: visit.url, script: (source, i) => (source === "document.title" ? "Home" : i === 1 ? { error: "boom" } : "") }]);
    const r = await visitPage({
      ...visit,
      scripts: [
        { source: "document.title", onError: "throw" },
        { source: "bad()", onError: "report" },
        { source: "other", onError: "report" },
      ],
    });
    expect(r.results).toEqual([{ value: "Home" }, { error: "boom" }, { value: "" }]);
  });

  it("ends the visit when a script that must work fails, as the real runner does", async () => {
    fakeBrowser([{ url: visit.url, script: () => ({ error: "ReferenceError: x is not defined" }) }]);
    await expect(visitPage({ ...visit, scripts: [{ source: "x", onError: "throw" }] })).rejects.toThrow("ReferenceError: x is not defined");
  });

  it("calls the visit's check with the final address, so the caller's rules still run", async () => {
    fakeBrowser([{ url: visit.url, finalUrl: "https://evil.example/" }]);
    const seen: string[] = [];
    const checkFinalUrl = (u: URL) => {
      seen.push(u.href);
      throw new Error(`redirected to ${u.host}`);
    };
    await expect(visitPage({ ...visit, checkFinalUrl })).rejects.toThrow("redirected to evil.example");
    expect(seen).toEqual(["https://evil.example/"]);
  });

  it("fails a visit with a timeout or an error, and gives no status when asked", async () => {
    fakeBrowser([
      { url: "http://slow/", fail: { timeout: true } },
      { url: "http://broken/", fail: { error: "Failed to launch the browser process" } },
      { url: "file:///x", status: null },
    ]);
    const err = await visitPage({ ...visit, url: "http://slow/" }).catch((e) => e);
    expect(err).toBeInstanceOf(BrowserTimeout);
    expect(err.message).toBe("the page didn't finish within 20000 ms");
    await expect(visitPage({ ...visit, url: "http://broken/" })).rejects.toThrow("Failed to launch the browser process");
    expect((await visitPage({ ...visit, url: "file:///x" })).status).toBeNull();
  });

  it("refuses an unmatched visit with the URL, the test name and the fix", async () => {
    fakeBrowser([{ url: "http://other/" }]);
    const err = await visitPage(visit).catch((e) => e);
    expect(err).toBeInstanceOf(UnmockedBrowserError);
    expect(err.message).toContain("open http://localhost:5173/");
    expect(err.message).toContain("with: /Applications/Chrome");
    expect(err.message).toContain("refuses an unmatched visit");
    expect(err.message).toContain("fakeBrowser(...)");
    expect(err.message).toContain("integration tests");
  });

  it("has a runner that refuses every visit, for the test setup", async () => {
    setBrowserRunner(refusingBrowserRunner);
    await expect(visitPage(visit)).rejects.toBeInstanceOf(UnmockedBrowserError);
  });

  it("records every visit in order, matched or not, with the full call", async () => {
    const browser = fakeBrowser([{ url: visit.url }]);
    await visitPage(visit);
    await visitPage({ ...visit, url: "http://nope/" }).catch(() => {});
    expect(browser.calls.map((c) => c.url)).toEqual([visit.url, "http://nope/"]);
    expect(browser.calls[0]).toMatchObject({ why: "inspect.profile", timeoutMs: 20_000, chrome: "/Applications/Chrome" });
  });

  it("restore puts back the runner that was there before, not always the real one", async () => {
    setBrowserRunner({ visit: async () => ({ finalUrl: "x", status: 200, title: "before", results: [] }) });
    const browser = fakeBrowser([{ url: visit.url, title: "fake" }]);
    expect((await visitPage(visit)).title).toBe("fake");
    browser.restore();
    expect((await visitPage(visit)).title).toBe("before");
  });
});
