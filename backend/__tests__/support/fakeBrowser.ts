// A fake browser for unit tests. fakeBrowser(handlers) swaps the runner in
// io/browser.ts for one that answers each visit from a list of handlers, so no
// test starts Chrome.
//
// Each visit is matched against the handlers in order; the first whose URL
// matches answers it. A handler gives the page's final address (the visit's
// own URL unless given), status and title, and one result per script; the
// visit's checkFinalUrl is called with the final address as the real runner
// does, so the caller's own rules still run. A failing "throw" script ends the
// visit with its error, as in the real runner. A handler can instead fail the
// visit: a timeout (BrowserTimeout) or an error such as Chrome not starting.
// A visit no handler matches is refused with a message naming the URL, the
// test and the fix.
//
// Every visit is recorded in order, matched or not, for assertions.

import { expect } from "vitest";

import { BrowserTimeout, setBrowserRunner, type BrowserRunner, type BrowserVisit, type BrowserVisitResult, type ScriptOutcome } from "../../io/browser.ts";

// A URL matches by equality (a string), a pattern (a RegExp) or a test.
export type BrowserUrlMatch = string | RegExp | ((url: string) => boolean);

// How a visit fails: it runs out of time, or throws this message.
export interface BrowserFailure {
  timeout?: boolean;
  error?: string;
}

export interface BrowserHandler {
  url: BrowserUrlMatch;
  // Where the page ended up (after redirects); the visit's URL when not given.
  finalUrl?: string;
  // The HTTP status, 200 when not given; null for no response.
  status?: number | null;
  title?: string;
  // What each script gives, by its source and place; a string is its value.
  // A script with no answer gives an empty value.
  script?: (source: string, index: number) => string | ScriptOutcome;
  // When true, the visit returns a screenshot buffer (a minimal PNG).
  screenshot?: boolean;
  // When the visit asked for a full-page capture, the fake records it as a
  // screenshot byte marker so tests can tell the two apart.
  fullPage?: boolean;
  // Fail the visit instead of answering.
  fail?: BrowserFailure;
}

export interface FakeBrowser {
  // Every visit the fake saw, in order.
  calls: BrowserVisit[];
  // Whether each call asked for a full-page capture, in the same order as
  // calls; false when the visit did not ask for fullPage.
  fullPageFlags: boolean[];
  // Puts back the runner that was there before fakeBrowser.
  restore: () => void;
}

// The message for a visit no fake answers: what was opened, from which test,
// and how to fix it.
export function unmockedBrowserMessage(call: Pick<BrowserVisit, "url" | "chrome">): string {
  const test = expect.getState().currentTestName ?? "(outside a test)";
  return (
    `Unit tests don't start a real browser. This visit has no fake:\n` +
    `  open ${call.url}\n` +
    `  with: ${call.chrome}\n` +
    `  test: ${test}\n` +
    `Give this test a fake with fakeBrowser(...) (backend/__tests__/support/fakeBrowser.ts) or move it to the integration tests.`
  );
}

export class UnmockedBrowserError extends Error {
  constructor(call: Pick<BrowserVisit, "url" | "chrome">) {
    super(unmockedBrowserMessage(call));
    this.name = "UnmockedBrowserError";
  }
}

// A runner that refuses every visit, for the test setup.
export const refusingBrowserRunner: BrowserRunner = {
  visit: async (call) => {
    throw new UnmockedBrowserError(call);
  },
};

function matches(handler: BrowserHandler, url: string): boolean {
  const want = handler.url;
  if (typeof want === "string") return want === url;
  if (want instanceof RegExp) return want.test(url);
  return want(url);
}

function answer(handler: BrowserHandler, call: BrowserVisit): BrowserVisitResult {
  if (handler.fail?.timeout) throw new BrowserTimeout(`the page didn't finish within ${call.timeoutMs} ms`);
  if (handler.fail) throw new Error(handler.fail.error ?? "the browser failed");
  const finalUrl = new URL(handler.finalUrl ?? call.url);
  call.checkFinalUrl?.(finalUrl);
  const results: ScriptOutcome[] = [];
  call.scripts.forEach((s, i) => {
    const given = handler.script?.(s.source, i) ?? "";
    const outcome = typeof given === "string" ? { value: given } : given;
    if ("error" in outcome && s.onError === "throw") throw new Error(outcome.error);
    results.push(outcome);
  });
  // Return a screenshot buffer if requested. This is a minimal valid PNG.
  let screenshot: Buffer | undefined;
  if (call.screenshot && handler.screenshot) {
    screenshot = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
      0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
      0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
      0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xd5, 0x87,
      0x5b, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
      0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
  }
  return { finalUrl: finalUrl.href, status: handler.status === undefined ? 200 : handler.status, title: handler.title ?? "", results, screenshot };
}

export function fakeBrowser(handlers: readonly BrowserHandler[]): FakeBrowser {
  const calls: BrowserVisit[] = [];
  const fullPageFlags: boolean[] = [];
  const previous = setBrowserRunner({
    visit: async (call) => {
      calls.push(call);
      fullPageFlags.push(call.fullPage === true);
      const handler = handlers.find((h) => matches(h, call.url));
      if (!handler) throw new UnmockedBrowserError(call);
      return answer(handler, call);
    },
  });
  return { calls, fullPageFlags, restore: () => void setBrowserRunner(previous) };
}
