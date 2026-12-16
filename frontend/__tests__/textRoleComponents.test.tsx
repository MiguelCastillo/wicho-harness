// @vitest-environment jsdom
// The shared text-role components (frontend/components/shared/TextRoles.tsx;
// the roles themselves are tested in textRoles.test.tsx):
// each draws its role's size, font and color under the app's real theme, takes
// content only, and wraps (or cuts to one line) the way it promises.
import { afterEach, describe, expect, it } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider, type Palette } from "@mui/material";
import { CODE_FONT, theme } from "../lib/theme";
import { breakAfterSlashes, CardDetail, CardMainLine, Code, CodeBlock } from "../components/shared/TextRoles";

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

// The browser's form of a color or font stack, for comparison.
const asComputed = (color: string): string => {
  const probe = document.createElement("span");
  probe.style.color = color;
  return probe.style.color;
};
const asFont = (family: string): string => {
  const probe = document.createElement("span");
  probe.style.fontFamily = family;
  return probe.style.fontFamily;
};

// A computed size in px, as a number (the page's root size is 16px).
const px = (el: Element): number => parseFloat(getComputedStyle(el).fontSize);

const palette = (mode: Scheme): Palette =>
  (theme as unknown as { colorSchemes: Record<Scheme, { palette: Palette }> }).colorSchemes[mode].palette;

describe("CardMainLine", () => {
  it("draws the main-line role in the primary color and wraps long words", () => {
    const el = draw(<CardMainLine>Fix the build</CardMainLine>);
    const style = getComputedStyle(el);
    expect(el.tagName).toBe("P");
    expect(px(el)).toBe(14);
    expect(style.fontFamily).toBe(asFont(String(theme.typography.fontFamily)));
    expect(style.color).not.toBe(asComputed(palette("light").text.secondary));
    expect(style.overflowWrap).toBe("anywhere");
    expect(style.whiteSpace).not.toBe("nowrap");
  });

  it("cuts to one line with an ellipsis when asked", () => {
    const style = getComputedStyle(draw(<CardMainLine oneLine>a long title</CardMainLine>));
    expect(style.whiteSpace).toBe("nowrap");
    expect(style.textOverflow).toBe("ellipsis");
    expect(style.overflow).toBe("hidden");
  });
});

describe("CardDetail", () => {
  it.each(["light", "dark"] as const)("draws the detail size in grey in the %s scheme", (mode) => {
    const el = draw(<CardDetail>3 files changed</CardDetail>, mode);
    expect(px(el)).toBe(12);
    expect(getComputedStyle(el).color).toBe(asComputed(palette(mode).text.secondary));
    expect(getComputedStyle(el).overflowWrap).toBe("anywhere");
  });

  it("cuts to one line with an ellipsis when asked", () => {
    const style = getComputedStyle(draw(<CardDetail oneLine>details</CardDetail>));
    expect(style.whiteSpace).toBe("nowrap");
    expect(style.textOverflow).toBe("ellipsis");
  });
});

describe("Code", () => {
  it("inside a detail: monospace, scaled from the detail, still grey", () => {
    const detail = draw(
      <CardDetail>
        in <Code>~/Projects/wicho</Code>
      </CardDetail>,
    );
    const code = detail.querySelector("code")!;
    expect(getComputedStyle(code).fontFamily).toBe(asFont(CODE_FONT));
    expect(px(code)).toBeCloseTo(px(detail) * 0.85, 5);
    expect(getComputedStyle(code).color).toBe(asComputed(palette("light").text.secondary));
    expect(getComputedStyle(code).overflowWrap).toBe("anywhere");
  });

  it("inside a main line: scaled from the line, in its color", () => {
    const line = draw(
      <CardMainLine>
        ran <Code>git status</Code>
      </CardMainLine>,
    );
    const code = line.querySelector("code")!;
    expect(px(code)).toBeCloseTo(px(line) * 0.85, 5);
    expect(getComputedStyle(code).color).toBe(getComputedStyle(line).color);
  });

  it("lets a path break after each slash", () => {
    const code = draw(<Code>/Users/me/Projects</Code>);
    expect(code.querySelectorAll("wbr")).toHaveLength(3);
    expect(code.textContent).toBe("/Users/me/Projects");
  });
});

describe("CodeBlock", () => {
  it("keeps line breaks, wraps long lines, and is sized like code in a main line", () => {
    const outer = draw(<CodeBlock>{"npm run build \\\n  && npm test"}</CodeBlock>);
    const pre = outer.querySelector("pre")!;
    const style = getComputedStyle(pre);
    expect(style.whiteSpace).toBe("pre-wrap");
    expect(style.overflowWrap).toBe("anywhere");
    expect(style.display).toBe("block");
    expect(style.fontFamily).toBe(asFont(CODE_FONT));
    expect(px(pre)).toBeCloseTo(14 * 0.85, 5);
    expect(pre.textContent).toBe("npm run build \\\n  && npm test");
  });

  it("breaks a long path after its slashes", () => {
    const pre = draw(<CodeBlock>/a/b/c</CodeBlock>).querySelector("pre")!;
    expect(pre.querySelectorAll("wbr")).toHaveLength(3);
    expect(pre.textContent).toBe("/a/b/c");
  });
});

describe("callers pass content only", () => {
  it("has no way to set a size, font or color", () => {
    // Each line fails the type check if the component starts taking styles.
    // @ts-expect-error no sx
    void (<CardMainLine sx={{ fontSize: 20 }}>x</CardMainLine>);
    // @ts-expect-error no variant
    void (<CardDetail variant="h1">x</CardDetail>);
    // @ts-expect-error no color
    void (<Code color="red">x</Code>);
    // @ts-expect-error no style
    void (<CodeBlock style={{ fontFamily: "serif" }}>x</CodeBlock>);
  });
});

describe("breakAfterSlashes", () => {
  it("leaves text without slashes and non-text content as given", () => {
    expect(breakAfterSlashes("abc")).toBe("abc");
    const node = <b>x/y</b>;
    expect(breakAfterSlashes(node)).toBe(node);
  });
});
