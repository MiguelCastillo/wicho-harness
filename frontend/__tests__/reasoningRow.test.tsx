// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import ReasoningRow from "../components/chat/ReasoningRow";
import { FOLD_AT } from "../lib/fold";
import { formatSeconds } from "../lib/stepFormat";

// The thinking a model does is never chat text. A finished reply shows only the
// row: a label, and how long the thinking took. The text is drawn once the row
// is opened, and then only inside a box capped at FOLD_AT that scrolls inside
// itself, so opening it never changes the chat's height (AGENTS.md, "What's on
// screen stays"). The row is drawn only once its round's thinking is done (see
// reasoningStreamingTurn.test.tsx).

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LONG = Array.from({ length: 60 }, (_, i) => `Line ${i}: the model thinks this, then goes on.`).join("\n");
const stats = { ms: 12345, tokens: 4242 };

let host: HTMLDivElement;
let root: Root;

const render = (text: string) => {
  act(() => {
    root.render(<ReasoningRow stats={stats} detail={(s) => formatSeconds(s.ms)} text={text} />);
  });
};

const clickRow = () => {
  act(() => {
    (host.querySelector(".MuiAccordionSummary-root") as HTMLElement).click();
  });
};

describe("the reasoning row", () => {
  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("shows the row closed, with no thinking text", () => {
    render(LONG);
    expect(host.textContent).toContain("Reasoning");
    expect(host.textContent).toContain(formatSeconds(stats.ms));
    expect(host.textContent).not.toContain("Line 0:");
    expect(host.querySelector('[data-testid="reasoning-text"]')).toBeNull();
  });

  it("opens on click, and the text stays in a box capped at the fold height", () => {
    render(LONG);
    clickRow();

    const box = host.querySelector<HTMLElement>('[data-testid="reasoning-text"]');
    expect(box, "opened thinking is not drawn in its own box").not.toBeNull();
    expect(box!.textContent).toContain("Line 0:");
    // The cap and the scrolling are on the box itself, so the text can't push
    // the chat taller than the cap. jsdom resolves rem to px (1rem = 16px).
    const style = getComputedStyle(box!);
    expect(style.getPropertyValue("max-height")).toBe(`${parseFloat(FOLD_AT) * 16}px`);
    expect(style.getPropertyValue("overflow-y")).toBe("auto");
    // No "show all": the box's own scrollbar is the only way to read the rest.
    expect(host.textContent).not.toMatch(/show all/i);
  });
});