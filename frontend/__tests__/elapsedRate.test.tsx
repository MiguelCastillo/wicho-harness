// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import Elapsed from "../components/chat/Elapsed";

// The speed beside the time comes from the rate the harness puts on the
// streaming round's message: pieces so far and ms from its first piece to the
// latest, shown only after a second of streaming.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("elapsed time with the streaming speed", () => {
  const since = Date.now();
  const visible = (rate?: { pieces: number; ms: number }) => renderToStaticMarkup(<Elapsed since={since} rate={rate} />).split("</span>")[0];

  it("shows no speed without a rate", () => {
    expect(visible()).not.toContain("tps");
  });

  it("waits for a second of streaming before showing a speed", () => {
    expect(visible({ pieces: 20, ms: 999 })).not.toContain("tps");
  });

  it("shows pieces per second once a second has streamed", () => {
    expect(visible({ pieces: 50, ms: 2000 })).toContain("0s · 25 tps");
  });

  // The plan header puts the speed first, so the time stays at the right edge
  // when the speed comes and goes.
  it("puts the speed before the time with speedFirst", () => {
    const html = renderToStaticMarkup(<Elapsed since={since} rate={{ pieces: 50, ms: 2000 }} speedFirst />).split("</span>")[0];
    expect(html).toMatch(/25 tps · \d+s$/);
  });

  // The box makes room for the speed when it appears. When a round ends and the
  // speed goes, the room goes too, so the time sits next to what is beside it.
  it("gives the speed's room back once the speed is gone", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => root.render(<Elapsed since={since} rate={{ pieces: 50, ms: 2000 }} />));
    expect(host.textContent).toContain("tps");
    act(() => root.render(<Elapsed since={since} />));
    expect(host.textContent).not.toContain("tps");
    act(() => root.unmount());
  });
});
