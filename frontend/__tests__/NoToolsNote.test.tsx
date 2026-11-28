// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { NoToolsNote } from "../components/settings/toolsRule";
import type { Capabilities } from "../../shared/connections/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Fixtures only: no real model whose template refuses tools has been seen.
const caps = (template?: Capabilities["template"]): Capabilities => ({ adaptiveThinking: false, efforts: [], template });

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
});

function draw(kind: "llama" | "anthropic", capabilities?: Capabilities) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<NoToolsNote kind={kind} capabilities={capabilities} model="small-model" />));
  return host.textContent ?? "";
}

describe("the no-tools note", () => {
  it("is shown when the connector withholds tools", () => {
    expect(draw("llama", caps({ takesTools: false }))).toBe(
      "small-model's template can't take tools, so none are sent. It can chat but not use tools.",
    );
  });
  it("is not shown when the template takes tools", () => {
    expect(draw("llama", caps({ takesTools: true }))).toBe("");
  });
  it("is not shown when it is unknown", () => {
    expect(draw("llama", caps({}))).toBe("");
    root && act(() => root!.unmount());
    host?.remove();
    expect(draw("llama", undefined)).toBe("");
  });
  it("is not shown for another connector", () => {
    expect(draw("anthropic", caps({ takesTools: false }))).toBe("");
  });
});
