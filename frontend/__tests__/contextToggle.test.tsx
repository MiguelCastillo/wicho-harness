// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ContextToggle } from "../components/plan/ContextToggle";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const draw = (label?: string) => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<ContextToggle text="The whole message" label={label} />));
  return host.querySelector("button")!;
};

describe("the Context toggle", () => {
  it("is closed by default, with the text not drawn", () => {
    const button = draw();
    expect(button.textContent).toBe("Context");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(host!.textContent).not.toContain("The whole message");
  });

  it("opens and closes on click, keeping aria-expanded in step", () => {
    const button = draw();
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(host!.textContent).toContain("The whole message");
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows the label it is given", () => {
    expect(draw("Message sent").textContent).toBe("Message sent");
  });
});
