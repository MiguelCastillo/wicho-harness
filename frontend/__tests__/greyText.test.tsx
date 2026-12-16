// @vitest-environment jsdom
// Grey text under MUI 9: Typography's color takes only its own names, so a
// theme path ("text.secondary") is dropped and the text stays primary. The
// app's grey goes through GREY_TEXT (docs/guide.md, "Styling").
import { afterEach, expect, it } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider, Typography } from "@mui/material";
import { GREY_TEXT, theme } from "../lib/theme";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
});

// The color a Typography ends up with, under the app's theme.
const colorOf = (node: ReactNode): string => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<ThemeProvider theme={theme}>{node}</ThemeProvider>));
  return getComputedStyle(host.firstElementChild!).color;
};

// The browser's form of a theme color, for comparison.
const asComputed = (color: string): string => {
  const probe = document.createElement("span");
  probe.style.color = color;
  return probe.style.color;
};

it("a theme path in Typography's color is ignored under MUI 9 (the bug)", () => {
  // If this starts failing, MUI accepts theme paths again: revisit GREY_TEXT.
  expect(colorOf(<Typography color="text.secondary">words</Typography>)).not.toBe(
    asComputed(theme.palette.text.secondary),
  );
});

it("GREY_TEXT draws grey, not the primary text color", () => {
  const color = colorOf(<Typography color={GREY_TEXT}>words</Typography>);
  expect(color).toBe(asComputed(theme.palette.text.secondary));
  expect(color).not.toBe(asComputed(theme.palette.text.primary));
});
