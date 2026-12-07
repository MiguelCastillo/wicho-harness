// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { StepPromptRow } from "../components/plan/StepPromptRow";
import type { ChatMessage } from "../../shared/types/index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const draw = (message: ChatMessage) => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<StepPromptRow message={message} />));
  return host.querySelector("button")!;
};

const prompt: ChatMessage = { role: "user", content: "Context: the app\n\nTask: fix it\n\nDo step 2", planStep: "s2" };

describe("a plan step's prompt", () => {
  it("is a closed Context row, with the prompt text not drawn", () => {
    const button = draw(prompt);
    expect(button.textContent).toBe("Context");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(host!.textContent).not.toContain("Do step 2");
  });

  it("shows the whole prompt when opened", () => {
    const button = draw(prompt);
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(host!.textContent).toContain("Context: the app");
    expect(host!.textContent).toContain("Task: fix it");
    expect(host!.textContent).toContain("Do step 2");
  });

  it("also holds what was sent with it unseen, so nothing is lost", () => {
    const button = draw({ ...prompt, update: "Folder list changed", note: "A side note" });
    act(() => button.click());
    expect(host!.textContent).toContain("Folder list changed");
    expect(host!.textContent).toContain("A side note");
  });
});
