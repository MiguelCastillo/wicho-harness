// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import VersionFooter from "../components/settings/VersionFooter";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The page's own stamp, as the build would have injected it. The test build
// injects none (the config skips git under VITEST), so each test sets what
// the bundle carries.
const mocks = vi.hoisted(() => ({ page: null as string | null }));
vi.mock("../lib/appVersion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/appVersion")>();
  return { ...actual, appVersion: () => mocks.page };
});

// Lets the check's fetch and its promise chain settle.
const settle = () => new Promise((r) => setTimeout(r, 0));

// The server's answer for /api/update-check with a named server version.
function answerServer(serverVersion: unknown) {
  return vi.fn(async () => ({ ok: true, json: async () => ({ bundle: null, version: null, serverVersion }) }));
}

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  mocks.page = null;
  vi.unstubAllGlobals();
});

function draw(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

beforeEach(() => {
  mocks.page = null;
});

describe("the version line at the bottom of settings", () => {
  it("draws nothing until the check answers", () => {
    vi.stubGlobal("fetch", answerServer("20260102-a1b2c3d4"));
    const el = draw(<VersionFooter />);
    expect(el.textContent).toBe("");
  });

  it("names the page's and the server's versions when both are known", async () => {
    mocks.page = "20260102-a1b2c3d4";
    vi.stubGlobal("fetch", answerServer("20260103-b2c3d4e5"));
    const el = draw(<VersionFooter />);
    await act(settle);
    expect(el.textContent).toContain("this page 20260102-a1b2c3d4");
    expect(el.textContent).toContain("server 20260103-b2c3d4e5");
  });

  it("says unknown for the page when no build stamped the bundle", async () => {
    vi.stubGlobal("fetch", answerServer("20260103-b2c3d4e5"));
    const el = draw(<VersionFooter />);
    await act(settle);
    expect(el.textContent).toContain("this page unknown");
    expect(el.textContent).toContain("server 20260103-b2c3d4e5");
  });

  it("says unknown for the server when the server names no version", async () => {
    mocks.page = "20260102-a1b2c3d4";
    vi.stubGlobal("fetch", answerServer(null));
    const el = draw(<VersionFooter />);
    await act(settle);
    expect(el.textContent).toContain("this page 20260102-a1b2c3d4");
    expect(el.textContent).toContain("server unknown");
  });

  it("says unknown for the server when the version is mis-shaped", async () => {
    vi.stubGlobal("fetch", answerServer("not-a-version"));
    const el = draw(<VersionFooter />);
    await act(settle);
    expect(el.textContent).toContain("server unknown");
    expect(el.textContent).not.toContain("not-a-version");
  });

  it("says unknown for the server when the check fails", async () => {
    mocks.page = "20260102-a1b2c3d4";
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }));
    const el = draw(<VersionFooter />);
    await act(settle);
    expect(el.textContent).toContain("this page 20260102-a1b2c3d4");
    expect(el.textContent).toContain("server unknown");
  });

  it("asks the update check once", async () => {
    const fetchMock = answerServer("20260103-b2c3d4e5");
    vi.stubGlobal("fetch", fetchMock);
    draw(<VersionFooter />);
    await act(settle);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});