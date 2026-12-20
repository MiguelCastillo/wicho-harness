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

  it("caps a very long text at the fold height and scrolls the whole line once tapped", () => {
    act(() => line().click());
    expect(line().getAttribute("aria-expanded")).toBe("true");
    const box = getComputedStyle(line());
    expect([FOLD_AT, `${remPx}px`]).toContain(box.maxHeight);
    expect(box.overflowY).toBe("auto");
    const s = getComputedStyle(words());
    expect(s.whiteSpace).not.toBe("nowrap");
    expect(words().textContent).toBe(long);
  });

  // Opened, the arrow and time float at the top right, before the text in the
  // page, so the text flows around them and runs the full width under them. The
  // text is not its own scroll box: that would box it beside the floats.
  it("floats the arrow and time right, before the text, so the text flows around them", () => {
    act(() => line().click());
    const tail = host.querySelector<HTMLElement>('[data-testid="live-line-footer"]')!;
    expect(tail.compareDocumentPosition(words()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(words().contains(tail)).toBe(false);
    expect(getComputedStyle(tail).float).toBe("right");
    expect(tail.textContent).toMatch(/\d+s/);
    expect(words().textContent).not.toMatch(/\d+s$/);
    const s = getComputedStyle(words());
    expect(["", "visible"]).toContain(s.overflowY);
    expect(s.maxHeight === "" || s.maxHeight === "none").toBe(true);
  });

  it("keeps the time at the end of the one-line row while closed", () => {
    const footer = host.querySelector<HTMLElement>('[data-testid="live-line-footer"]')!;
    expect(getComputedStyle(line()).display).toBe("flex");
    expect(getComputedStyle(footer).justifyContent).not.toBe("flex-end");
    expect(words().compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

// The speed comes before the time once the round has streamed for a
// second, and not before.
describe("live status line, speed", () => {
  const html = (rate?: { pieces: number; ms: number }) =>
    renderToStaticMarkup(<LiveLineRow text="Thinking" since={Date.now()} rate={rate} />);

  it("shows tokens per second when the round has streamed for a second", () => {
    expect(html({ pieces: 50, ms: 2000 })).toMatch(/25 tps · \d+s/);
  });

  it("shows no speed before a second of streaming, or without a rate", () => {
    expect(html({ pieces: 5, ms: 500 })).not.toContain("tps");
    expect(html()).not.toContain("tps");
  });
});
