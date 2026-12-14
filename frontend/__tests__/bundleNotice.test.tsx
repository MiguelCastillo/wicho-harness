// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import BundleNotice from "../components/chat/BundleNotice";
import { resetBundleStale } from "../state/bundleStale";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Lets the check's fetch and its promise chain settle.
const settle = () => new Promise((r) => setTimeout(r, 0));

// The server's answer for /api/update-check: the built page's main script,
// null when the server does not serve a built page.
function answerBundle(bundle: string | null) {
  const mock = vi.fn(async () => ({ ok: true, json: async () => ({ bundle }) }));
  vi.stubGlobal("fetch", mock);
  return mock;
}

// The same answer with the arriving build's version label beside it, null
// when the build stamped none.
function answerWithVersion(bundle: string | null, version: string | null) {
  const mock = vi.fn(async () => ({ ok: true, json: async () => ({ bundle, version }) }));
  vi.stubGlobal("fetch", mock);
  return mock;
}

// Puts the page's own main script tag in the document, the way the built
// index.html has it. Only script tags are touched: the head also holds the
// style tags the component library injects, and wiping those would take the
// banners' styles away for the tests that check them.
function loadPageScript(src: string | null) {
  document.head.querySelectorAll("script").forEach((s) => s.remove());
  if (src) {
    const script = document.createElement("script");
    script.type = "module";
    script.src = src;
    document.head.appendChild(script);
  }
}

let root: Root | undefined;
let host: HTMLElement | undefined;
let reload: ReturnType<typeof vi.fn>;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  reload.mockRestore();
  resetBundleStale();
  loadPageScript(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function draw(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

beforeEach(() => {
  loadPageScript(null);
  reload = vi.fn();
  vi.spyOn(window, "location", "get").mockImplementation(() => ({ reload }) as unknown as Location);
});

describe("the new-version banner in the chat", () => {
  it("draws nothing while the check has not answered", () => {
    answerBundle("index-newhash.js");
    loadPageScript("/assets/index-oldhash.js");
    const el = draw(<BundleNotice />);
    expect(el.textContent).toBe("");
  });

  it("draws nothing when the page runs the bundle the server has", async () => {
    answerBundle("index-same.js");
    loadPageScript("/assets/index-same.js");
    const el = draw(<BundleNotice />);
    await act(settle);
    expect(el.textContent).toBe("");
  });

  it("draws nothing when the server names no bundle (dev server, no build)", async () => {
    answerBundle(null);
    loadPageScript("/assets/index-oldhash.js");
    const el = draw(<BundleNotice />);
    await act(settle);
    expect(el.textContent).toBe("");
  });

  it("draws nothing when the server cannot be answered", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("server down");
    }));
    loadPageScript("/assets/index-oldhash.js");
    const el = draw(<BundleNotice />);
    await act(settle);
    expect(el.textContent).toBe("");
  });

  it("appears when the page runs an older bundle than the server's", async () => {
    answerBundle("index-newhash.js");
    loadPageScript("/assets/index-oldhash.js");
    const el = draw(<BundleNotice />);
    await act(settle);
    expect(el.textContent).toContain("A new version of the page is available");
    expect(el.textContent).toContain("Reload");
    expect(el.querySelector(".MuiAlert-action")).toBeNull(); // the banner rule: no action slot
  });

  it("names the arriving version when the server says one", async () => {
    answerWithVersion("index-newhash.js", "20260101-a1b2c3d4");
    loadPageScript("/assets/index-oldhash.js");
    const el = draw(<BundleNotice />);
    await act(settle);
    expect(el.textContent).toContain("A new version (20260101-a1b2c3d4) is available. Reload to use it.");
    expect(el.textContent).toContain("Reload");
  });

  it("falls back to the wording without a number when the version is unknown", async () => {
    answerWithVersion("index-newhash.js", null);
    loadPageScript("/assets/index-oldhash.js");
    const el = draw(<BundleNotice />);
    await act(settle);
    expect(el.textContent).toContain("A new version of the page is available");
    expect(el.textContent).not.toContain("(");
  });

  it("falls back to the wording without a number when the version is mis-shaped", async () => {
    answerWithVersion("index-newhash.js", "not-a-version");
    loadPageScript("/assets/index-oldhash.js");
    const el = draw(<BundleNotice />);
    await act(settle);
    expect(el.textContent).toContain("A new version of the page is available");
    expect(el.textContent).not.toContain("not-a-version");
  });

  it("never clears on its own", async () => {
    answerBundle("index-newhash.js");
    loadPageScript("/assets/index-oldhash.js");
    const el = draw(<BundleNotice />);
    await act(settle); // the check runs on real timers
    expect(el.textContent).toContain("A new version");
    // Time passing changes nothing: the page can only become fresh by
    // reloading, so the banner schedules no timer to take itself away.
    vi.useFakeTimers();
    act(() => vi.advanceTimersByTime(600_000));
    expect(el.textContent).toContain("A new version");
  });

  it("reloads the page when the button is pressed", async () => {
    answerBundle("index-newhash.js");
    loadPageScript("/assets/index-oldhash.js");
    const el = draw(<BundleNotice />);
    await act(settle);
    const button = [...el.querySelectorAll("button")].find((b) => b.textContent === "Reload")!;
    expect(button).toBeDefined();
    act(() => button.click());
    expect(reload).toHaveBeenCalledTimes(1);
    // The banner stays until the page actually reloads: the click alone
    // never takes it away.
    expect(el.textContent).toContain("A new version");
  });
});

describe("the banner stays in view", () => {
  // The banner is pinned to the top of the chat's scrolling area (the same
  // sticky pattern as RestartNotice in the same message stack), so the word
  // about the new version is never scrolled out of sight.
  it("pins the banner", async () => {
    answerBundle("index-newhash.js");
    loadPageScript("/assets/index-oldhash.js");
    const el = draw(<BundleNotice />);
    await act(settle);
    const alert = el.querySelector(".MuiAlert-root") as HTMLElement;
    expect(getComputedStyle(alert).position).toBe("sticky");
    expect(getComputedStyle(alert).top).toBe("0px");
  });
});