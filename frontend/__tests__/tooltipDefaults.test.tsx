// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider, Tooltip, createTheme } from "@mui/material";
import { canHover, tooltipDefaultProps } from "../lib/tooltipDefaults";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Pretend the device does (or does not) match "(hover: hover)".
const setHover = (matches: boolean) => {
  window.matchMedia = ((query: string) => ({ matches: query === "(hover: hover)" && matches, media: query })) as unknown as typeof window.matchMedia;
};

let root: Root | undefined;
let host: HTMLElement | undefined;
const originalMatchMedia = window.matchMedia;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  window.matchMedia = originalMatchMedia;
  vi.useRealTimers();
});

// Builds the theme the way the app does (defaults read when the theme is made).
const mount = () => {
  const theme = createTheme({ components: { MuiTooltip: { defaultProps: tooltipDefaultProps() } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <ThemeProvider theme={theme}>
        <Tooltip title="Record voice message">
          <button>mic</button>
        </Tooltip>
      </ThemeProvider>,
    ),
  );
  return host.querySelector("button")!;
};
const tooltipOpen = () => !!document.querySelector('[role="tooltip"]');
const fire = (el: Element, type: string) => act(() => void el.dispatchEvent(new MouseEvent(type, { bubbles: true })));
const wait = () => act(() => void vi.advanceTimersByTime(1000));

describe("how every tooltip opens", () => {
  it("never uses the long-press touch listener", () => {
    setHover(true);
    expect(tooltipDefaultProps().disableTouchListener).toBe(true);
    setHover(false);
    expect(tooltipDefaultProps().disableTouchListener).toBe(true);
  });

  it("assumes hover works when matchMedia is missing", () => {
    (window as { matchMedia?: unknown }).matchMedia = undefined;
    expect(canHover()).toBe(true);
  });

  it("opens on mouse hover where the device can hover", () => {
    vi.useFakeTimers();
    setHover(true);
    const button = mount();
    fire(button, "mouseover");
    wait();
    expect(tooltipOpen()).toBe(true);
  });

  it("does not open from a pretend hover where the device cannot hover", () => {
    vi.useFakeTimers();
    setHover(false);
    const button = mount();
    fire(button, "mouseover");
    wait();
    expect(tooltipOpen()).toBe(false);
  });

  it("still opens on keyboard focus where the device cannot hover", () => {
    vi.useFakeTimers();
    setHover(false);
    const button = mount();
    // Keyboard focus is what MUI treats as focus-visible; jsdom has no :focus-visible, so it counts.
    act(() => button.focus());
    wait();
    expect(tooltipOpen()).toBe(true);
  });
});
