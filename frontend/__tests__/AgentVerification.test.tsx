// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import AgentVerification from "../components/settings/AgentVerification";
import AgentSection from "../components/settings/AgentSection";
import type { VerificationKind } from "../../shared/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LABEL = "Verify chat answers";
const OFF: VerificationKind = { id: "off", label: "Off", description: "No verification." };
const SINGLE: VerificationKind = { id: "singleCheck", label: "Single check", description: "One verification, one correction." };
const PANEL: VerificationKind = { id: "panel", label: "Panel", description: "Several looks." };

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

const input = () => document.querySelector<HTMLInputElement>(`input[aria-label="${LABEL}"]`);
const select = () => document.querySelector<HTMLSelectElement>(`select[aria-label="${LABEL}"]`);

describe("the Verification loop setting", () => {
  it("is a switch with the kind's description while the list has one kind besides off", async () => {
    const chosen: string[] = [];
    await render(<AgentVerification kinds={[OFF, SINGLE]} chosen="singleCheck" onChoose={(id) => chosen.push(id)} />);
    expect(document.body.textContent).toContain("Verification loop");
    expect(document.body.textContent).toContain("A dynamic verification asks a model to review the reply.");
    expect(document.body.textContent).toContain(SINGLE.description);
    expect(select()).toBeNull();
    expect(input()?.checked).toBe(true);
    await act(async () => input()!.click());
    expect(chosen).toEqual(["off"]);
  });

  it("turns the one kind on from off", async () => {
    const chosen: string[] = [];
    await render(<AgentVerification kinds={[OFF, SINGLE]} chosen="off" onChoose={(id) => chosen.push(id)} />);
    expect(input()?.checked).toBe(false);
    await act(async () => input()!.click());
    expect(chosen).toEqual(["singleCheck"]);
  });

  it("is a picker of every kind once the list has more, showing the chosen kind's description", async () => {
    const chosen: string[] = [];
    await render(<AgentVerification kinds={[OFF, SINGLE, PANEL]} chosen="panel" onChoose={(id) => chosen.push(id)} />);
    expect(input()).toBeNull();
    const s = select()!;
    expect([...s.options].map((o) => o.textContent)).toEqual(["Off", "Single check", "Panel"]);
    expect(s.value).toBe("panel");
    expect(document.body.textContent).toContain(PANEL.description);
    await act(async () => {
      s.value = "singleCheck";
      s.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(chosen).toEqual(["singleCheck"]);
  });

  it("draws nothing when the server offers no kind besides off", async () => {
    await render(<AgentVerification kinds={[OFF]} chosen="off" onChoose={() => {}} />);
    expect(document.querySelector('[data-testid="agent-verification"]')).toBeNull();
  });
});

describe("Settings → Agent", () => {
  it("draws the switch from the server's list and saves the chosen kind", async () => {
    const calls: unknown[][] = [];
    const saved = { showContextMeter: true, answerVerification: "singleCheck", verificationKinds: [OFF, SINGLE] };
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push([init?.method ?? "GET", url, init?.body]);
      const body = String(url).includes("personas")
        ? { personas: [], defaultPersona: "", problems: [] }
        : init?.method === "PATCH"
          ? { ...saved, ...JSON.parse(String(init.body)) }
          : saved;
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    });
    await render(<AgentSection />);
    expect(input()?.checked).toBe(true);
    await act(async () => input()!.click());
    const patch = calls.find((c) => c[0] === "PATCH");
    expect(JSON.parse(String(patch?.[2]))).toEqual({ answerVerification: "off" });
    expect(input()?.checked).toBe(false);
  });
});
