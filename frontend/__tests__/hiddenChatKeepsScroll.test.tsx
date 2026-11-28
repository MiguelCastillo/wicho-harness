// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { useVisibleHeight } from "../hooks/useVisibleHeight";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The chat stays mounted under Settings. On a phone, when the keyboard opens
// its height hook used to scroll the whole window to the top, which threw the
// Settings page up. A hidden chat must leave the page alone.
function Probe({ active }: { active: boolean }) {
  useVisibleHeight(active);
  return null;
}

class FakeViewport extends EventTarget {
  height = 400;
  offsetTop = 30;
}

let root: Root;
let host: HTMLElement;
let scrollTo: ReturnType<typeof vi.fn>;
const realVv = Object.getOwnPropertyDescriptor(window, "visualViewport");

beforeEach(() => {
  scrollTo = vi.fn();
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
  Object.defineProperty(window, "visualViewport", { configurable: true, value: new FakeViewport() });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  if (realVv) Object.defineProperty(window, "visualViewport", realVv);
  else delete (window as unknown as { visualViewport?: unknown }).visualViewport;
});

describe("the chat's keyboard handling", () => {
  it("scrolls the page to the top when the chat is shown and the keyboard moved it", () => {
    act(() => root.render(<Probe active />));
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("leaves the page alone while the chat is hidden under Settings", () => {
    act(() => root.render(<Probe active={false} />));
    (window.visualViewport as unknown as FakeViewport).dispatchEvent(new Event("resize"));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
