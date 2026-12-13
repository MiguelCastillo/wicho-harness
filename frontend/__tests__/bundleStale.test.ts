// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getBundleStale, resetBundleStale, subscribeBundleStale } from "../state/bundleStale";

// Lets the check's fetch and its promise chain settle.
const settle = () => new Promise((r) => setTimeout(r, 0));

// The server's answer: `bundle` plus fields the module must ignore.
function answerBundle(bundle: string | null) {
  const mock = vi.fn(async () => ({ ok: true, json: async () => ({ updateAvailable: true, builtAt: 123, bundle, futureField: "ignored" }) }));
  vi.stubGlobal("fetch", mock);
  return mock;
}

// Puts the page's own main script tag in the document, the way the built
// index.html has it.
function loadPageScript(src: string | null) {
  document.head.innerHTML = src ? `<script type="module" src="${src}"></script>` : "";
}

beforeEach(() => {
  resetBundleStale();
  loadPageScript(null);
  vi.unstubAllGlobals();
});

describe("the page's staleness against the server's bundle", () => {
  it("is stale when the loaded script and the server's bundle differ", async () => {
    answerBundle("index-newhash.js");
    loadPageScript("/assets/index-oldhash.js");
    const seen: boolean[] = [];
    subscribeBundleStale((s) => seen.push(s));
    await settle();
    expect(seen).toEqual([true]);
    expect(getBundleStale()).toBe(true);
  });

  it("is not stale when the loaded script and the server's bundle match", async () => {
    answerBundle("index-same.js");
    loadPageScript("/assets/index-same.js");
    const seen: boolean[] = [];
    subscribeBundleStale((s) => seen.push(s));
    await settle();
    expect(seen).toEqual([false]);
    expect(getBundleStale()).toBe(false);
  });

  it("never treats an unknown server bundle (dev server, no build) as stale", async () => {
    answerBundle(null);
    loadPageScript("/assets/index-oldhash.js");
    const seen: boolean[] = [];
    subscribeBundleStale((s) => seen.push(s));
    await settle();
    expect(seen).toEqual([false]);
  });

  it("never treats a page that names no script as stale", async () => {
    answerBundle("index-newhash.js");
    loadPageScript(null);
    subscribeBundleStale(() => {});
    await settle();
    expect(getBundleStale()).toBe(false);
  });

  it("stays not stale when the server cannot be answered", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("server down");
    }));
    loadPageScript("/assets/index-oldhash.js");
    subscribeBundleStale(() => {});
    await settle();
    expect(getBundleStale()).toBe(false);
  });

  it("reads only the bundle field, ignoring whatever else the answer holds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ bundle: "index-a.js", updateAvailable: true, builtAt: 9, futureField: 1 }) })),
    );
    loadPageScript("/assets/index-b.js");
    subscribeBundleStale(() => {});
    await settle();
    expect(getBundleStale()).toBe(true);
  });

  it("asks once however many listen, and tells later listeners at once", async () => {
    const fetchMock = answerBundle("index-newhash.js");
    loadPageScript("/assets/index-oldhash.js");
    subscribeBundleStale(() => {});
    await settle();
    const later: boolean[] = [];
    subscribeBundleStale((s) => later.push(s));
    expect(later).toEqual([true]); // the answer is already there
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks once when several listen before the first answer", async () => {
    const fetchMock = answerBundle("index-newhash.js");
    loadPageScript("/assets/index-oldhash.js");
    subscribeBundleStale(() => {});
    subscribeBundleStale(() => {});
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("lets go of its listener, and starts fresh after a reset", async () => {
    answerBundle("index-newhash.js");
    loadPageScript("/assets/index-oldhash.js");
    const off = subscribeBundleStale(() => {});
    await settle();
    off();
    resetBundleStale();
    expect(getBundleStale()).toBe(false);
    // After a reset the next listener checks again, not the old answer.
    answerBundle("index-oldhash.js");
    const seen: boolean[] = [];
    subscribeBundleStale((s) => seen.push(s));
    await settle();
    expect(seen).toEqual([false]);
  });
});