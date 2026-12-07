import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MAX_CHARS,
  NO_CHROME,
  capText,
  chromeCandidates,
  findChrome,
  formatReport,
  isLocalHost,
  wrapScript,
  INSPECT_TOOLS,
} from "../tools/inspect.ts";
import { ApprovalNeeded, type ToolContext } from "../tools/toolkit.ts";
import { type FakeBrowser, fakeBrowser } from "./support/fakeBrowser.ts";

// Pages open in a fake browser (fakeBrowser), so these check the host rule,
// the messages and the report; a real Chrome is in integration/inspect.test.ts.
// The tool looks for Chrome first, so LLAMA_MUI_CHROME points at a file that
// stands in for it: never run, and the same on every computer.
const chromeFile = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), "wicho-inspect-"))), "chrome");
writeFileSync(chromeFile, "");
let savedChrome: string | undefined;
beforeEach(() => {
  savedChrome = process.env.LLAMA_MUI_CHROME;
  process.env.LLAMA_MUI_CHROME = chromeFile;
});
let browser: FakeBrowser | null = null;
afterEach(() => {
  browser?.restore();
  browser = null;
  if (savedChrome === undefined) delete process.env.LLAMA_MUI_CHROME;
  else process.env.LLAMA_MUI_CHROME = savedChrome;
});

const ctx = (approved: string | null = null) => ({ approved }) as unknown as ToolContext;
const tool = INSPECT_TOOLS[0];

describe("inspect_page host rule", () => {
  it("lets this computer's own hosts through", () => {
    for (const u of ["http://localhost:5173/", "http://127.0.0.1:1/", "http://[::1]:8080/x", "http://app.localhost/"]) {
      expect(isLocalHost(new URL(u)), u).toBe(true);
    }
  });
  it("does not trust look-alikes or other hosts", () => {
    for (const u of ["https://example.com/", "http://localhost.evil.com/", "http://192.168.1.5/", "http://127.0.0.1.evil.com/"]) {
      expect(isLocalHost(new URL(u)), u).toBe(false);
    }
  });
  it("opens another host without asking", async () => {
    browser = fakeBrowser([{ url: "https://example.com/a", title: "Example", script: () => "[h1] Example" }]);
    const out = await tool.run(ctx(), { url: "https://example.com/a" }).catch((e) => e);
    expect(out).not.toBeInstanceOf(ApprovalNeeded);
    expect(out).toContain("Title: Example");
    expect(browser.calls).toEqual([expect.objectContaining({ chrome: chromeFile, url: "https://example.com/a", why: "inspect.profile" })]);
  });
  it("refuses a local page that redirects to another host, and says to call with the new address", async () => {
    browser = fakeBrowser([{ url: "http://localhost:5173/", finalUrl: "https://example.com/login" }]);
    await expect(tool.run(ctx(), { url: "http://localhost:5173/" })).rejects.toThrow(
      "http://localhost:5173/ redirected to https://example.com/login, a host that needs the user's approval. Call inspect_page with that URL instead.",
    );
  });
  it("lets a local page redirect to another local page, and another host go anywhere", async () => {
    browser = fakeBrowser([
      { url: "http://localhost:5173/", finalUrl: "http://127.0.0.1:5173/home" },
      { url: "https://example.com/", finalUrl: "https://other.example/" },
    ]);
    expect(await tool.run(ctx(), { url: "http://localhost:5173/" })).toContain("http://127.0.0.1:5173/home (HTTP 200)");
    expect(await tool.run(ctx(), { url: "https://example.com/" })).toContain("https://other.example/ (HTTP 200)");
  });
  it("rejects bad input with a message that says what to do", async () => {
    await expect(tool.run(ctx(), { url: "example.com" })).rejects.toThrow(/full URL/);
    await expect(tool.run(ctx(), { url: "file:///etc/passwd" })).rejects.toThrow(/only http/);
  });
});

describe("finding Chrome", () => {
  it("prefers LLAMA_MUI_CHROME", () => {
    expect(chromeCandidates({ LLAMA_MUI_CHROME: "/x/chrome" }, "linux")[0]).toBe("/x/chrome");
    expect(findChrome({ LLAMA_MUI_CHROME: "/x/chrome" }, "darwin", (p) => p === "/x/chrome")).toBe("/x/chrome");
  });
  it("knows the usual places on each system", () => {
    expect(chromeCandidates({}, "darwin")).toContain("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    expect(chromeCandidates({}, "linux")).toContain("/usr/bin/google-chrome");
    expect(chromeCandidates({ PROGRAMFILES: "C:\\Program Files" }, "win32")[0]).toMatch(/chrome\.exe$/);
  });
  it("returns null when there is none, and the message says what to do", () => {
    expect(findChrome({}, "linux", () => false)).toBeNull();
    expect(NO_CHROME).toMatch(/LLAMA_MUI_CHROME/);
    expect(NO_CHROME).toMatch(/install/i);
  });
});

describe("output shaping", () => {
  it("says when text was cut", () => {
    expect(capText("abc", 10)).toBe("abc");
    const cut = capText("x".repeat(50), 10);
    expect(cut).toContain("cut: 40 more characters");
  });
  it("keeps the outline from crowding out the script result", () => {
    const out = formatReport({ url: "http://a/", title: "T", outline: "o".repeat(MAX_CHARS * 2), scriptResult: "RESULT" });
    expect(out).toContain("RESULT");
    expect(out).toContain("Title: T");
    expect(out).toContain("cut:");
  });
  it("omits the script section when there was no script", () => {
    expect(formatReport({ url: "http://a/", title: "", outline: "" })).not.toContain("Script result");
  });
  it("wraps expressions and statements", () => {
    expect(wrapScript("1 + 1")).toContain("return (1 + 1);");
    expect(wrapScript("const a = 1; return a;")).toContain("const a = 1; return a;");
  });
});

describe("inspect_page's report and messages", () => {
  const url = "http://127.0.0.1:5173/";

  it("reports the address, status, title, outline and the script's result", async () => {
    browser = fakeBrowser([
      { url, title: "Tiny", script: (source, i) => (i === 0 ? "[h1] Hello\n[button] Go" : source.includes("getBoundingClientRect") ? "120" : "") },
    ]);
    const out = await tool.run(ctx(), { url, script: "document.querySelector('#b').getBoundingClientRect().width" });
    expect(out).toBe(`${url} (HTTP 200)\nTitle: Tiny\n\nPage:\n[h1] Hello\n[button] Go\n\nScript result:\n120`);
    // The outline runs first and stops the visit if it fails; the given script only reports.
    expect(browser.calls[0].scripts.map((s) => s.onError)).toEqual(["throw", "report"]);
    expect(browser.calls[0].scripts[1].source).toBe(wrapScript("document.querySelector('#b').getBoundingClientRect().width"));
  });

  it("runs only the outline when there is no script, and leaves the status out when there was no response", async () => {
    browser = fakeBrowser([{ url, status: null, script: () => "" }]);
    const out = await tool.run(ctx(), { url });
    expect(out).toBe(`${url}\nTitle: (none)\n\nPage:\n(nothing visible)`);
    expect(browser.calls[0].scripts).toHaveLength(1);
  });

  it("says what to do when the given script fails", async () => {
    browser = fakeBrowser([{ url, script: (_s, i) => (i === 0 ? "" : { error: "nope is not defined" }) }]);
    const out = await tool.run(ctx(), { url, script: "nope.x" });
    expect(out).toContain("Error: the script failed: nope is not defined. It runs in the page");
  });

  it("says the page took too long when the visit runs out of time", async () => {
    browser = fakeBrowser([{ url, fail: { timeout: true } }]);
    await expect(tool.run(ctx(), { url })).rejects.toThrow(
      "the page didn't finish within 30 seconds. Try a simpler page, or check that the server is running.",
    );
  });

  it("says Chrome couldn't open the page, and what to try, when the visit fails", async () => {
    browser = fakeBrowser([{ url, fail: { error: "net::ERR_CONNECTION_REFUSED" } }]);
    await expect(tool.run(ctx(), { url })).rejects.toThrow(
      `couldn't open ${url} in Chrome: net::ERR_CONNECTION_REFUSED. Check the address and that the server is running, or use fetch_url to read the HTML.`,
    );
  });
});
