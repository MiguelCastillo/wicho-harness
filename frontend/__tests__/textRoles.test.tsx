// @vitest-environment jsdom
// The text roles (frontend/lib/theme.ts): each resolves to the size, font and
// color it promises, under the app's real theme, in both color schemes.
import { afterEach, describe, expect, it } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider, Typography, type Palette } from "@mui/material";
import { CODE_FONT, theme } from "../lib/theme";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
});

type Scheme = "light" | "dark";

// Draws node under the app's theme in one scheme; returns the drawn element.
const draw = (node: ReactNode, mode: Scheme = "light"): HTMLElement => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <ThemeProvider theme={theme} defaultMode={mode} noSsr>
        {node}
      </ThemeProvider>,
    ),
  );
  return host.firstElementChild as HTMLElement;
};

// The browser's form of a color, for comparison.
const asComputed = (color: string): string => {
  const probe = document.createElement("span");
  probe.style.color = color;
  return probe.style.color;
};

// The browser's form of a font stack (jsdom drops the quotes).
const asFont = (family: string): string => {
  const probe = document.createElement("span");
  probe.style.fontFamily = family;
  return probe.style.fontFamily;
};

// A computed size in px, as a number (the page's root size is 16px).
const px = (el: Element): number => parseFloat(getComputedStyle(el).fontSize);

// One scheme's palette (the theme keeps both; its type doesn't say so).
const palette = (mode: Scheme): Palette =>
  (theme as unknown as { colorSchemes: Record<Scheme, { palette: Palette }> }).colorSchemes[mode].palette;

describe("card main line", () => {
  it("is the body2 size, in rem, in the primary text color", () => {
    const t = theme.typography;
    expect(t.cardMain.fontFamily).toBe(t.body2.fontFamily);
    expect(t.cardMain.fontSize).toBe(t.body2.fontSize);
    expect(t.cardMain.lineHeight).toBe(t.body2.lineHeight);
    expect(t.cardMain.fontSize).toMatch(/rem$/);
    const el = draw(<Typography variant="cardMain">words</Typography>);
    expect(el.tagName).toBe("P");
    expect(px(el)).toBe(14);
    expect(getComputedStyle(el).fontFamily).toBe(asFont(String(t.fontFamily)));
    expect(getComputedStyle(el).color).not.toBe(asComputed(palette("light").text.secondary));
  });
});

describe("card detail", () => {
  it("is the caption size, in rem", () => {
    const t = theme.typography;
    expect(t.cardDetail.fontFamily).toBe(t.caption.fontFamily);
    expect(t.cardDetail.fontSize).toBe(t.caption.fontSize);
    expect(t.cardDetail.lineHeight).toBe(t.caption.lineHeight);
    expect(t.cardDetail.fontSize).toMatch(/rem$/);
    const el = draw(<Typography variant="cardDetail">details</Typography>);
    expect(el.tagName).toBe("P");
    expect(px(el)).toBe(12);
  });

  it.each(["light", "dark"] as const)("really draws grey in the %s scheme", (mode) => {
    const el = draw(<Typography variant="cardDetail">details</Typography>, mode);
    const color = getComputedStyle(el).color;
    expect(color).toBe(asComputed(palette(mode).text.secondary));
    expect(color).not.toBe(asComputed(palette(mode).text.primary));
  });
});

describe("code", () => {
  it("uses the theme's monospace stack, sized in em and scaled down a little", () => {
    const t = theme.typography;
    expect(t.code.fontFamily).toBe(CODE_FONT);
    expect(CODE_FONT).toMatch(/monospace$/);
    expect(t.code.fontSize).toMatch(/em$/);
    expect(t.code.fontSize).not.toMatch(/rem$/);
    const scale = parseFloat(String(t.code.fontSize));
    expect(scale).toBeGreaterThan(0.75);
    expect(scale).toBeLessThan(1);
  });

  it("draws as an inline code element that inherits color and weight", () => {
    const el = draw(<Typography variant="code">npm test</Typography>);
    expect(el.tagName).toBe("CODE");
    expect(getComputedStyle(el).fontFamily).toBe(asFont(CODE_FONT));
    expect(theme.typography.code.color).toBeUndefined();
    expect(theme.typography.code.fontWeight).toBe("inherit");
  });

  it.each(["light", "dark"] as const)("inside a card detail it stays grey in the %s scheme", (mode) => {
    const detail = draw(
      <Typography variant="cardDetail">
        in <Typography variant="code">~/Projects</Typography>
      </Typography>,
      mode,
    );
    const code = detail.querySelector("code")!;
    expect(getComputedStyle(code).color).toBe(asComputed(palette(mode).text.secondary));
    expect(getComputedStyle(code).fontFamily).toBe(asFont(CODE_FONT));
    // Sized from the detail around it, not from the page.
    expect(px(code)).toBeCloseTo(px(detail) * 0.85, 5);
  });

  it("inside a card main line it keeps the line's color", () => {
    const line = draw(
      <Typography variant="cardMain">
        ran <Typography variant="code">git status</Typography>
      </Typography>,
    );
    const code = line.querySelector("code")!;
    expect(getComputedStyle(code).color).toBe(getComputedStyle(line).color);
    expect(px(code)).toBeCloseTo(px(line) * 0.85, 5);
  });
});
