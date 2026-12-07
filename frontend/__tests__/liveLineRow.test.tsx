// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import LiveLineRow from "../components/chat/LiveLineRow";
import { FOLD_AT } from "../lib/fold";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The live line may open to show the rest of its own status sentence and
// nothing else (see the note in LiveLineRow). Static rendering shows the state
// every line starts in: closed, with the whole sentence available to open.
describe("live status line", () => {
  const text = "Making wasSettings a const since it never changes after the first render";
  const html = renderToStaticMarkup(<LiveLineRow text={text} since={Date.now()} />);

  it("starts closed, and can be opened by tapping the line or with the keyboard", () => {
    expect(html).toContain('role="button"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('tabindex="0"');
  });

  it("holds only its own status sentence", () => {
    expect(html).toContain(text);
    expect(html).toContain(`title="${text}"`);
  });
});

// Opened, a long paragraph of thinking sits in the same capped box as the
// reasoning row and scrolls inside itself, so the reply never grows past the
// cap. jsdom does no layout, so the styling that decides the height is checked.
describe("live status line, opened", () => {
  let host: HTMLDivElement;
  let root: Root;
  const long = "Checking how the plan card decides its buttons before changing anything. ".repeat(80);

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<LiveLineRow text={long} since={Date.now()} />));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const line = () => host.querySelector<HTMLElement>('[role="button"]')!;
  const words = () => host.querySelector<HTMLElement>('[data-testid="live-line-text"]')!;
  const remPx = parseFloat(FOLD_AT) * parseFloat(getComputedStyle(document.documentElement).fontSize || "16");

  it("is one cut-off line while closed, with no cap", () => {
    const s = getComputedStyle(words());
    expect(s.whiteSpace).toBe("nowrap");
    expect(s.maxHeight === "" || s.maxHeight === "none").toBe(true);
  });

  it("caps a very long text at the fold height and scrolls inside itself once tapped", () => {
    act(() => line().click());
    expect(line().getAttribute("aria-expanded")).toBe("true");
    const s = getComputedStyle(words());
    expect([FOLD_AT, `${remPx}px`]).toContain(s.maxHeight);
    expect(s.overflowY).toBe("auto");
    expect(s.whiteSpace).not.toBe("nowrap");
    expect(words().textContent).toBe(long);
  });
});
