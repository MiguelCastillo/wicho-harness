// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import AgentStepCheck from "../components/settings/AgentStepCheck";
import AgentSection from "../components/settings/AgentSection";
import type { StepCheckKind, VerificationKind } from "../../shared/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LABEL = "Check model replies to determine if the step is done";
const OFF: StepCheckKind = { id: "off", label: "Off", description: "A step is done when its reply ends." };
const MODEL: StepCheckKind = { id: "modelCheck", label: "Model check", description: "A model checks each step." };
const OTHER: StepCheckKind = { id: "tests", label: "Tests", description: "Run the tests." };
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

const input = () => document.querySelector<HTMLInputElement>(`input[aria-label="${LABEL}"]`);
const select = () => document.querySelector<HTMLSelectElement>(`select[aria-label="${LABEL}"]`);

describe("the plan step check setting", () => {
  it("is a switch saying what the check does and what turning it off means", async () => {
    const chosen: string[] = [];
    await render(<AgentStepCheck kinds={[OFF, MODEL]} chosen="modelCheck" onChoose={(id) => chosen.push(id)} />);
    expect(document.body.textContent).toContain(MODEL.description);
    expect(document.body.textContent).toContain(`Turned off: ${OFF.description}`);
    expect(select()).toBeNull();
    expect(input()?.checked).toBe(true);
    await act(async () => input()!.click());
    expect(chosen).toEqual(["off"]);
  });

  it("turns the check on from off", async () => {
    const chosen: string[] = [];
    await render(<AgentStepCheck kinds={[OFF, MODEL]} chosen="off" onChoose={(id) => chosen.push(id)} />);
    expect(input()?.checked).toBe(false);
    await act(async () => input()!.click());
    expect(chosen).toEqual(["modelCheck"]);
  });

  it("is a picker of every kind once the list has more", async () => {
    await render(<AgentStepCheck kinds={[OFF, MODEL, OTHER]} chosen="tests" onChoose={() => {}} />);
    expect(input()).toBeNull();
    expect([...select()!.options].map((o) => o.textContent)).toEqual(["Off", "Model check", "Tests"]);
    expect(document.body.textContent).toContain(OTHER.description);
  });

  it("draws nothing when the server offers no kind besides off", async () => {
    await render(<AgentStepCheck kinds={[OFF]} chosen="off" onChoose={() => {}} />);
    expect(document.querySelector('[data-testid="agent-step-check"]')).toBeNull();
  });
});

describe("Settings → Agent, plan step check", () => {
  function stubServer(saved: Record<string, unknown>, calls: unknown[][]) {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push([init?.method ?? "GET", url, init?.body]);
      const body = String(url).includes("personas")
        ? { personas: [], defaultPersona: "", problems: [] }
        : init?.method === "PATCH"
          ? { ...saved, ...JSON.parse(String(init.body)) }
          : saved;
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    });
  }

  it("draws the switch from the server's list and saves off", async () => {
    const calls: unknown[][] = [];
    stubServer(
      { answerVerification: "off", verificationKinds: [VERIFY_OFF], stepCheck: "modelCheck", stepCheckKinds: [OFF, MODEL] },
      calls,
    );
    await render(<AgentSection />);
    expect(input()?.checked).toBe(true);
    await act(async () => input()!.click());
    const patch = calls.find((c) => c[0] === "PATCH");
    expect(JSON.parse(String(patch?.[2]))).toEqual({ stepCheck: "off" });
    expect(input()?.checked).toBe(false);
  });

  it("draws no switch when the server's answer has no list", async () => {
    stubServer({ answerVerification: "off", verificationKinds: [VERIFY_OFF], stepCheck: "modelCheck" }, []);
    await render(<AgentSection />);
    expect(document.querySelector('[data-testid="agent-step-check"]')).toBeNull();
  });
});
