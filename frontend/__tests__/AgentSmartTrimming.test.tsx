// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import AgentSmartTrimming, { SMART_TRIMMING_LABEL } from "../components/settings/AgentSmartTrimming";
import AgentSection from "../components/settings/AgentSection";
import type { VerificationKind } from "../../shared/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VERIFY_OFF: VerificationKind = { id: "off", label: "Off", description: "No verification." };

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  vi.unstubAllGlobals();
});

async function render(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await act(async () => {});
}

const input = () => document.querySelector<HTMLInputElement>(`input[aria-label="${SMART_TRIMMING_LABEL}"]`);
const row = () => document.querySelector('[data-testid="agent-smart-trimming"]');

describe("the smart trimming setting", () => {
  it("says what is trimmed, from 80% back to 40%, and that compaction happens at 92% either way", async () => {
    await render(<AgentSmartTrimming on onChange={() => {}} />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("old tool results and thinking");
    expect(text).toContain("80%");
    expect(text).toContain("40%");
    expect(text).toContain("compaction always happens");
    expect(text).toContain("92%");
    expect(text.toLowerCase()).not.toContain("summar");
  });

  it("is a switch that shows the value and reports a change", async () => {
    const changes: boolean[] = [];
    await render(<AgentSmartTrimming on onChange={(on) => changes.push(on)} />);
    expect(input()?.checked).toBe(true);
    await act(async () => input()!.click());
    expect(changes).toEqual([false]);
  });
});

describe("Settings → Agent, smart trimming", () => {
  function stubServer(saved: Record<string, unknown> | null, calls: unknown[][]) {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push([init?.method ?? "GET", url, init?.body]);
      if (String(url).includes("personas")) {
        return new Response(JSON.stringify({ personas: [], defaultPersona: "", problems: [] }), {
          headers: { "content-type": "application/json" },
        });
      }
      // null: the preferences answer never arrives.
      if (saved === null) return new Promise<Response>(() => {});
      const body = init?.method === "PATCH" ? { ...saved, ...JSON.parse(String(init.body)) } : saved;
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    });
  }

  it("draws the row from the server's value and saves turning it off", async () => {
    const calls: unknown[][] = [];
    stubServer({ answerVerification: "off", verificationKinds: [VERIFY_OFF], smartTrimming: true }, calls);
    await render(<AgentSection />);
    expect(input()?.checked).toBe(true);
    await act(async () => input()!.click());
    const patch = calls.find((c) => c[0] === "PATCH");
    expect(JSON.parse(String(patch?.[2]))).toEqual({ smartTrimming: false });
    expect(input()?.checked).toBe(false);
  });

  it("shows off when the server says off", async () => {
    stubServer({ answerVerification: "off", verificationKinds: [VERIFY_OFF], smartTrimming: false }, []);
    await render(<AgentSection />);
    expect(input()?.checked).toBe(false);
  });

  it("draws nothing before the server answers", async () => {
    stubServer(null, []);
    await render(<AgentSection />);
    expect(row()).toBeNull();
  });

  it("draws nothing when the server's answer has no value", async () => {
    stubServer({ answerVerification: "off", verificationKinds: [VERIFY_OFF] }, []);
    await render(<AgentSection />);
    expect(row()).toBeNull();
  });

  it("no longer draws the plan step context choice", async () => {
    stubServer({ answerVerification: "off", verificationKinds: [VERIFY_OFF], smartTrimming: true }, []);
    await render(<AgentSection />);
    expect(document.body.textContent).not.toContain("Plan step context");
    expect(document.querySelector('[data-testid="agent-step-context"]')).toBeNull();
  });
});
