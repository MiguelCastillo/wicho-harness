import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import LiveLineRow from "../components/chat/LiveLineRow";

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
