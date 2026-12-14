// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetAppEvents } from "../state/appEvents";
import { getArrivingVersion, getBundleStale, resetBundleStale, subscribeBundleStale } from "../state/bundleStale";

// Lets the check's fetch and its promise chain settle.
const settle = () => new Promise((r) => setTimeout(r, 0));

// A stand-in for the browser's EventSource: records the listeners, lets a
// test fire a named event, and notes when it is closed (the shared stream
// in state/appEvents.ts closes it when the last listener lets go).
class FakeSource {
  static all: FakeSource[] = [];
  closed = false;
  readyState = 1;
  private fns = new Map<string, ((e: any) => void)[]>();
  constructor(public url: string) {
    FakeSource.all.push(this);
  }
  addEventListener(type: string, fn: (e: any) => void) {
    this.fns.set(type, [...(this.fns.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: (e: any) => void) {
    this.fns.set(type, (this.fns.get(type) ?? []).filter((f) => f !== fn));
  }
  close() {
    this.closed = true;
  }
  // Fires one named event the way the server's stream would.
  fire(type: string, data: unknown = {}) {
    for (const fn of this.fns.get(type) ?? []) fn({ data: JSON.stringify(data) });
  }
}

// The server's answer: `bundle` plus a field the module must ignore.
function answerBundle(bundle: string | null) {
  const mock = vi.fn(async () => ({ ok: true, json: async () => ({ bundle, futureField: "ignored" }) }));
  vi.stubGlobal("fetch", mock);
  return mock;
}

// The server's answer with a version label beside the bundle: `version` is
// the arriving build's stamp, null when the build stamped none.
function answerWithVersion(bundle: string | null, version: string | null) {
  const mock = vi.fn(async () => ({ ok: true, json: async () => ({ bundle, version }) }));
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
  resetAppEvents();
  vi.unstubAllGlobals();
  FakeSource.all = [];
  vi.stubGlobal("EventSource", FakeSource);
  loadPageScript(null);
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
      vi.fn(async () => ({ ok: true, json: async () => ({ bundle: "index-a.js", futureField: 1 }) })),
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

describe("the arriving build's version label", () => {
  it("reports the version beside the staleness answer", async () => {
    answerWithVersion("index-newhash.js", "20260101-a1b2c3d4");
    loadPageScript("/assets/index-oldhash.js");
    const seen: Array<[boolean, string | null]> = [];
    subscribeBundleStale((s, v) => seen.push([s, v]));
    await settle();
    expect(seen).toEqual([[true, "20260101-a1b2c3d4"]]);
    expect(getArrivingVersion()).toBe("20260101-a1b2c3d4");
  });

  it("reports null when the answer names no version", async () => {
    answerBundle("index-newhash.js");
    loadPageScript("/assets/index-oldhash.js");
    const seen: Array<[boolean, string | null]> = [];
    subscribeBundleStale((s, v) => seen.push([s, v]));
    await settle();
    expect(seen).toEqual([[true, null]]);
    expect(getArrivingVersion()).toBe(null);
  });

  it("ignores a value that is not a version's shape", async () => {
    answerWithVersion("index-newhash.js", "not-a-version");
    loadPageScript("/assets/index-oldhash.js");
    subscribeBundleStale(() => {});
    await settle();
    expect(getArrivingVersion()).toBe(null);
  });

  it("reports the new version after the server announces a build", async () => {
    answerWithVersion("index-oldhash.js", "20260101-aaaaaaaa");
    loadPageScript("/assets/index-oldhash.js");
    const seen: Array<[boolean, string | null]> = [];
    subscribeBundleStale((s, v) => seen.push([s, v]));
    await settle();
    expect(seen).toEqual([[false, "20260101-aaaaaaaa"]]);
    answerWithVersion("index-newhash.js", "20260102-bbbbbbbb");
    FakeSource.all[0].fire("update");
    await settle();
    expect(seen).toEqual([
      [false, "20260101-aaaaaaaa"],
      [true, "20260102-bbbbbbbb"],
    ]);
    expect(getArrivingVersion()).toBe("20260102-bbbbbbbb");
  });

  it("leaves the version unchanged when the re-check cannot be answered", async () => {
    answerWithVersion("index-newhash.js", "20260101-a1b2c3d4");
    loadPageScript("/assets/index-oldhash.js");
    subscribeBundleStale(() => {});
    await settle();
    expect(getArrivingVersion()).toBe("20260101-a1b2c3d4");
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("server down");
    }));
    FakeSource.all[0].fire("update");
    await settle();
    expect(getArrivingVersion()).toBe("20260101-a1b2c3d4");
  });

  it("forgets the version with the rest on a reset", async () => {
    answerWithVersion("index-newhash.js", "20260101-a1b2c3d4");
    loadPageScript("/assets/index-oldhash.js");
    subscribeBundleStale(() => {});
    await settle();
    expect(getArrivingVersion()).toBe("20260101-a1b2c3d4");
    resetBundleStale();
    expect(getArrivingVersion()).toBe(null);
  });
});

describe("hearing the server's update event", () => {
  it("opens the shared stream with the first listener and lets it go with the last", async () => {
    answerBundle("index-same.js");
    loadPageScript("/assets/index-same.js");
    const off = subscribeBundleStale(() => {});
    await settle();
    expect(FakeSource.all).toHaveLength(1);
    expect(FakeSource.all[0].url).toBe("/api/events");
    off();
    expect(FakeSource.all[0].closed).toBe(true);
  });

  it("re-checks when the server announces, and is stale when the new bundle differs", async () => {
    answerBundle("index-oldhash.js");
    loadPageScript("/assets/index-oldhash.js");
    const seen: boolean[] = [];
    subscribeBundleStale((s) => seen.push(s));
    await settle();
    expect(getBundleStale()).toBe(false);
    const afterNews = answerBundle("index-newhash.js");
    FakeSource.all[0].fire("update");
    await settle();
    expect(afterNews).toHaveBeenCalledTimes(1);
    expect(getBundleStale()).toBe(true);
    expect(seen).toEqual([false, true]);
  });

  it("re-checks, but stays not stale, when the announced bundle is the one the page loaded", async () => {
    answerBundle("index-same.js");
    loadPageScript("/assets/index-same.js");
    subscribeBundleStale(() => {});
    await settle();
    const afterNews = answerBundle("index-same.js");
    FakeSource.all[0].fire("update");
    await settle();
    expect(afterNews).toHaveBeenCalledTimes(1);
    expect(getBundleStale()).toBe(false);
  });

  it("leaves the state unchanged when the re-check cannot be answered", async () => {
    answerBundle("index-newhash.js");
    loadPageScript("/assets/index-oldhash.js");
    subscribeBundleStale(() => {});
    await settle();
    expect(getBundleStale()).toBe(true);
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("server down");
    }));
    FakeSource.all[0].fire("update");
    await settle();
    expect(getBundleStale()).toBe(true);
  });

  it("ignores every other event on the stream", async () => {
    const fetchMock = answerBundle("index-same.js");
    loadPageScript("/assets/index-same.js");
    subscribeBundleStale(() => {});
    await settle();
    for (const type of ["snapshot", "status", "saved", "removed", "thread", "work", "restart"]) {
      FakeSource.all[0].fire(type);
    }
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getBundleStale()).toBe(false);
  });
});