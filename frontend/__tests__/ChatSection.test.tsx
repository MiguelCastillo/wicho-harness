// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import ChatSection from "../components/settings/ChatSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LABEL = "Send the model's thinking back";
const saved = { showContextMeter: true, renderMarkdown: true, freshPlanSteps: true, showModelName: false, sendThinkingBack: false, checkChatAnswers: true };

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

describe("the Chat section", () => {
  it("no longer holds the thinking-back toggle (it moved to Settings → Llama)", async () => {
    await mount([]);
    expect(document.querySelector('input[aria-label="Show context meter"]')).toBeTruthy();
    expect(document.querySelector(`input[aria-label="${LABEL}"]`)).toBeNull();
  });

  it("shows the Check chat answers switch on, and saves it off when turned off", async () => {
    const calls: unknown[][] = [];
    await mount(calls);
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Check chat answers"]');
    expect(input?.checked).toBe(true);
    await act(async () => input!.click());
    const patch = calls.find((c) => c[0] === "PATCH");
    expect(JSON.parse(String(patch?.[2]))).toEqual({ checkChatAnswers: false });
  });
});
