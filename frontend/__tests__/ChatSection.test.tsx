// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import ChatSection from "../components/settings/ChatSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const saved = { renderMarkdown: true, showModelName: false, answerVerification: "singleCheck" };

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
  it("no longer holds the Verify chat answers switch (it moved to Settings → Agent)", async () => {
    await mount([]);
    expect(document.querySelector('input[aria-label="Render Markdown"]')).toBeTruthy();
    expect(document.querySelector('input[aria-label="Verify chat answers"]')).toBeNull();
  });

  it("has no context meter or send-scroll setting: the meter is always shown and a sent message is always pinned", async () => {
    await mount([]);
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("Show context meter");
    expect(text).not.toContain("When I send a message");
    expect(text).not.toContain("Keep newest text in view");
    expect(text).not.toContain("Move my message to the top");
    expect(document.querySelector('input[aria-label="Show context meter"]')).toBeNull();
    expect(document.querySelector('input[type="radio"]')).toBeNull();
    // What stays: Show steps, Render Markdown, Show model name.
    expect([...document.querySelectorAll("input")].map((i) => i.getAttribute("aria-label"))).toEqual(["Show steps", "Render Markdown", "Show model name"]);
  });
});
