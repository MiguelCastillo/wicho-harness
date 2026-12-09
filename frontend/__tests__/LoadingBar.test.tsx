// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { LoadingBar } from "../components/models/LoadingBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
});

function draw(percent: number | null) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<LoadingBar id="small-model" percent={percent} />));
  return host;
}

describe("the loading bar", () => {
  it("shows the percent and a determinate bar", () => {
    const el = draw(42);
    expect(el.textContent).toBe("Loading 42%");
    const bar = el.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute("aria-label")).toBe("Loading small-model: 42%");
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
    expect(el.querySelector(".MuiLinearProgress-determinate")).not.toBeNull();
    expect(el.querySelector(".MuiLinearProgress-indeterminate")).toBeNull();
  });
  it("shows an indeterminate bar when there is no percent", () => {
    const el = draw(null);
    expect(el.textContent).toBe("Loading…");
    const bar = el.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute("aria-label")).toBe("Loading small-model");
    expect(bar.hasAttribute("aria-valuenow")).toBe(false);
    expect(el.querySelector(".MuiLinearProgress-indeterminate")).not.toBeNull();
  });
  it("shows 0% as a percent, not as unknown", () => {
    expect(draw(0).textContent).toBe("Loading 0%");
  });
});
