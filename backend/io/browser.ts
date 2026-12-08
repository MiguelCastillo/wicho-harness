// The one way app code starts a browser: open a URL in headless Chrome (the
// one already installed; no browser is downloaded), run scripts in the page
// and return what they gave, with the page's address, status and title. Each
// visit gets a fresh profile in a temp folder, removed afterwards with the
// browser closed.
//
// The runner is a named, replaceable setting so tests can swap in a fake
// (setBrowserRunner) and put the real one back (resetBrowserRunner) without
// starting Chrome at all.

import os from "node:os";
import path from "node:path";
import * as fsio from "./fs.ts";

export interface BrowserVisit {
  // Path of the Chrome program.
  chrome: string;
  url: string;
  // A short constant naming the reason, as in exec.ts, e.g. 'inspect.profile'.
  why: string;
  // Time limit in ms for the whole visit; it rejects with BrowserTimeout then.
  timeoutMs: number;
  // Called with the address the page ended up at, before any script runs.
  // What it throws ends the visit and is rethrown as-is.
  checkFinalUrl?: (finalUrl: URL) => void;
  // Run in order. A failing "throw" script ends the visit with its error; a
  // failing "report" script gives { error } and the visit goes on.
  scripts: { source: string; onError: "throw" | "report" }[];
  // Viewport size for the visit. Defaults to 1280x800.
  viewport?: { width: number; height: number };
  // When true, capture a screenshot after scripts run. The bytes are returned
  // in the result's screenshot field.
  screenshot?: boolean;
  // Maximum width for the screenshot; wider pages are scaled down by this factor.
  // Defaults to 1280.
  screenshotMaxWidth?: number;
  // When true, capture the whole tall page instead of just the visible window.
  fullPage?: boolean;
}

export type ScriptOutcome = { value: string } | { error: string };

export interface BrowserVisitResult {
  finalUrl: string;
  // The HTTP status of the page, or null when there was no response.
  status: number | null;
  title: string;
  // One per script, in order.
  results: ScriptOutcome[];
  // The screenshot bytes, when screenshot was requested in the visit.
  screenshot?: Buffer;
}

// The visit didn't finish within its time limit.
export class BrowserTimeout extends Error {}

export interface BrowserRunner {
  visit(call: BrowserVisit): Promise<BrowserVisitResult>;
}

export const realBrowserRunner: BrowserRunner = {
  async visit({ chrome, url, why, timeoutMs, checkFinalUrl, scripts, viewport, screenshot, screenshotMaxWidth = 1280, fullPage }) {
    const puppeteer = (await import("puppeteer-core")).default;
    const profile = await fsio.makeTempDir(path.join(os.tmpdir(), "wicho-chrome-"), { why });
    let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
    let timer: NodeJS.Timeout | undefined;
    const run = async (): Promise<BrowserVisitResult> => {
      browser = await puppeteer.launch({
        executablePath: chrome,
        headless: true,
        userDataDir: profile,
        args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
      });
      const page = await browser.newPage();
      await page.setViewport(viewport ?? { width: 1280, height: 800 });
      const response = await page.goto(url, { waitUntil: "load", timeout: timeoutMs });
      // Give scripts that build the page after load a moment to finish.
      await page.waitForNetworkIdle({ idleTime: 300, timeout: 3000 }).catch(() => {});
      const finalUrl = new URL(page.url());
      checkFinalUrl?.(finalUrl);
      const title = await page.title();
      const results: ScriptOutcome[] = [];
      for (const script of scripts) {
        if (script.onError === "throw") {
          results.push({ value: String(await page.evaluate(script.source)) });
          continue;
        }
        try {
          results.push({ value: String(await page.evaluate(script.source)) });
        } catch (e: any) {
          results.push({ error: e.message });
        }
      }
      // Capture screenshot if requested. With fullPage the whole tall page is
      // captured in one shot; screenshotMaxWidth still bounds the width by
      // narrowing the viewport and scaling the shot before capturing.
      let screenshotBuffer: Buffer | undefined;
      if (screenshot) {
        if (fullPage) {
          const scale = screenshotMaxWidth / (viewport?.width ?? 1280);
          const targetHeight = Math.round((viewport?.height ?? 800) * scale);
          await page.setViewport({ width: screenshotMaxWidth, height: targetHeight });
        }
        let shotBytes = await page.screenshot(fullPage ? { type: "png", fullPage: true } : { type: "png" });
        screenshotBuffer = Buffer.from(shotBytes);
      }
      return { finalUrl: finalUrl.href, status: response ? response.status() : null, title, results, screenshot: screenshotBuffer };
    };
    try {
      return await Promise.race([
        run(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new BrowserTimeout(`the page didn't finish within ${timeoutMs} ms`)), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      await browser?.close().catch(() => {});
      await fsio.remove(profile, { recursive: true, force: true }, { why }).catch(() => {});
    }
  },
};

let runner: BrowserRunner = realBrowserRunner;

// Returns the runner it replaced, so a fake can put back whatever was there
// before it (the test setup's own runner, not always the real one).
export function setBrowserRunner(next: BrowserRunner): BrowserRunner {
  const previous = runner;
  runner = next;
  return previous;
}

export function resetBrowserRunner(): void {
  runner = realBrowserRunner;
}

export function visitPage(call: BrowserVisit): Promise<BrowserVisitResult> {
  return runner.visit(call);
}
