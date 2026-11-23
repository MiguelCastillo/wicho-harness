// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import ChatSection from "../ChatSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LABEL = "Send the model's thinking back";
const saved = { showContextMeter: true, renderMarkdown: true, freshPlanSteps: true, showModelName: false, sendThinkingBack: false };

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  vi.unstubAllGlobals();
});

async function mount(calls: unknown[][]) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push([init?.method ?? "GET", url, init?.body]);
    const body = init?.method === "PATCH" ? { ...saved, ...JSON.parse(String(init.body)) } : saved;
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<ChatSection />));
  await act(async () => {});
}
const toggle = () => document.querySelector(`input[aria-label="${LABEL}"]`) as HTMLInputElement;

describe("the Chat section's thinking-back toggle", () => {
  it("shows the toggle off by default, with its plain description", async () => {
    await mount([]);
    expect(toggle()).toBeTruthy();
    expect(toggle().checked).toBe(false);
    expect(document.body.textContent).toContain("Off by default.");
  });

  it("saves only that preference when it is switched on", async () => {
    const calls: unknown[][] = [];
    await mount(calls);
    await act(async () => toggle().click());
    const patch = calls.find((c) => c[0] === "PATCH");
    expect(patch).toBeTruthy();
    expect(JSON.parse(String(patch![2]))).toEqual({ sendThinkingBack: true });
    expect(toggle().checked).toBe(true);
  });
});
