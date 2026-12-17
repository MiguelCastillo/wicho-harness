// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import AgentStepContext from "../components/settings/AgentStepContext";
import AgentSection from "../components/settings/AgentSection";
import type { StepContextKind, VerificationKind } from "../../shared/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TRIM: StepContextKind = { id: "trim", label: "Trim it", description: "Old results become notes." };
const COMPACT: StepContextKind = { id: "compact", label: "Summarize it", description: "A model summarizes the step." };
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

const row = () => document.querySelector('[data-testid="agent-step-context"]');
const radio = (id: string) => document.querySelector<HTMLInputElement>(`input[type="radio"][value="${id}"]`);

describe("the plan step context setting", () => {
  it("draws every choice with its summary, the saved one selected, and says when it applies", async () => {
    await render(<AgentStepContext kinds={[TRIM, COMPACT]} chosen="compact" onChoose={() => {}} />);
    const text = row()?.textContent ?? "";
    for (const k of [TRIM, COMPACT]) {
      expect(text).toContain(k.label);
      expect(text).toContain(k.description);
    }
    expect(text).toContain("Applies from the next plan run");
    expect(radio("compact")?.checked).toBe(true);
    expect(radio("trim")?.checked).toBe(false);
  });

  it("selects nothing for a saved value the list doesn't have", async () => {
    await render(<AgentStepContext kinds={[TRIM]} chosen="compact" onChoose={() => {}} />);
    expect(radio("trim")?.checked).toBe(false);
    expect(radio("compact")).toBeNull();
  });

  it("draws nothing for an empty list", async () => {
    await render(<AgentStepContext kinds={[]} chosen="trim" onChoose={() => {}} />);
    expect(row()).toBeNull();
  });
});

describe("Settings → Agent, plan step context", () => {
  // The server's answer is held until release() is called, so the test can
  // look at the page before it arrives.
  function stubServer(saved: Record<string, unknown>, calls: unknown[][]) {
    let release = () => {};
    const answered = new Promise<void>((r) => (release = r));
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push([init?.method ?? "GET", url, init?.body]);
      const body = String(url).includes("personas")
        ? { personas: [], defaultPersona: "", problems: [] }
        : init?.method === "PATCH"
          ? { ...saved, ...JSON.parse(String(init.body)) }
          : saved;
      if (!String(url).includes("personas")) await answered;
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    });
    return () => act(async () => release());
  }

  const SAVED = {
    answerVerification: "off",
    verificationKinds: [VERIFY_OFF],
    stepCheck: "off",
    stepCheckKinds: [],
    stepContext: "compact",
    stepContextKinds: [TRIM, COMPACT],
  };

  it("draws nothing before the server answers, then the saved choice", async () => {
    const release = stubServer(SAVED, []);
    await render(<AgentSection />);
    expect(row()).toBeNull();
    expect(document.querySelectorAll('input[type="radio"]').length).toBe(0);
    await release();
    expect(radio("compact")?.checked).toBe(true);
  });

  it("saves the choice the user picks", async () => {
    const calls: unknown[][] = [];
    const release = stubServer(SAVED, calls);
    await render(<AgentSection />);
    await release();
    await act(async () => radio("trim")!.click());
    const patch = calls.find((c) => c[0] === "PATCH");
    expect(JSON.parse(String(patch?.[2]))).toEqual({ stepContext: "trim" });
    expect(radio("trim")?.checked).toBe(true);
    expect(radio("compact")?.checked).toBe(false);
  });

  it("draws no row when the server's answer has no list", async () => {
    const { stepContextKinds: _, ...withoutList } = SAVED;
    const release = stubServer(withoutList, []);
    await render(<AgentSection />);
    await release();
    expect(row()).toBeNull();
  });
});
