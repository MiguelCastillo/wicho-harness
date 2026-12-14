// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material";
import Settings from "../components/settings/Settings";
import { preferenceRowsFor } from "../../shared/connections";

// The page watch needs a browser; it only listens, so it is left out here.
vi.mock("../../shared/state/pageWatch", () => ({ startPageWatch: () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BACK = "Send the model's thinking back";
const ALL = "Keep thinking on after tool results";
const saved: Record<string, unknown> = { showContextMeter: true, renderMarkdown: true, showModelName: false, thinkAllSteps: false };
const llamaConn = { id: "a", name: "Local", url: "http://x", hasKey: false, kind: "llama", api: "openai" };
const claudeConn = { id: "b", name: "Claude", url: "http://y", hasKey: true, kind: "anthropic", api: "anthropic" };

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  vi.unstubAllGlobals();
});

async function mount(section: string, connectors: unknown[], calls: unknown[][] = []) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push([init?.method ?? "GET", url, init?.body]);
    const body = url.includes("/api/connectors")
      ? { connectors }
      : init?.method === "PATCH"
        ? { ...saved, ...JSON.parse(String(init.body)) }
        : saved;
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(
      <ThemeProvider theme={createTheme()}>
        <Settings section={section} onClose={() => {}} />
      </ThemeProvider>,
    ));
  await act(async () => {});
  await act(async () => {});
}
const input = (label: string) => document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement | null;
const navLinks = () => [...document.querySelectorAll("nav a")].map((a) => a.textContent);

describe("Settings → Llama", () => {
  it("shows the keep-thinking switch off by default, and no thinking-back switch", async () => {
    await mount("llama", [llamaConn]);
    expect(input(ALL)!.checked).toBe(false);
    expect(input(BACK)).toBeNull();
    expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    expect(document.body.textContent).toContain("Only matters when the model's own thinking switch is on.");
    expect(document.body.textContent).not.toContain("scored lower on two no-tool tasks");
  });

  it("draws no thinking-back switch even when an old saved value is on", async () => {
    saved.sendThinkingBack = true;
    try {
      await mount("llama", [llamaConn]);
      expect(input(BACK)).toBeNull();
      expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    } finally {
      delete saved.sendThinkingBack;
    }
  });

  it("saves only the preference that is switched", async () => {
    const calls: unknown[][] = [];
    await mount("llama", [llamaConn], calls);
    await act(async () => input(ALL)!.click());
    const patches = calls.filter((c) => c[0] === "PATCH");
    expect(patches).toHaveLength(1);
    expect(JSON.parse(String(patches[0][2]))).toEqual({ thinkAllSteps: true });
    expect(input(ALL)!.checked).toBe(true);
  });

  it("is in the nav between Chat and Pairing with a llama connector", async () => {
    await mount("chat", [llamaConn]);
    const links = navLinks();
    expect(links.indexOf("Llama")).toBe(links.indexOf("Chat") + 1);
    expect(links.indexOf("Pairing")).toBe(links.indexOf("Llama") + 1);
  });

  it("is not in the nav, and its page shows Chat, with only an Anthropic connector", async () => {
    await mount("llama", [claudeConn]);
    expect(navLinks()).not.toContain("Llama");
    expect(input(BACK)).toBeNull();
    expect(document.querySelector('input[aria-label="Show context meter"]')).toBeTruthy();
  });

  it("is not in the nav with no connectors", async () => {
    await mount("llama", []);
    expect(navLinks()).not.toContain("Llama");
    expect(input(ALL)).toBeNull();
  });

  it("draws nothing for a kind the connector list lacks", () => {
    expect(preferenceRowsFor([]).length).toBe(0);
    expect(preferenceRowsFor(["anthropic"]).length).toBe(0);
    expect(preferenceRowsFor(["llama", "anthropic", "llama"]).map((r) => r.key)).toEqual(["reasoningEffort", "thinkAllSteps"]);
  });

  it("hands the page the effort row's default as data (the page names no level itself)", () => {
    const row = preferenceRowsFor(["llama"]).find((r) => r.key === "reasoningEffort")!;
    expect(row.defaultLevel).toBe("medium");
    expect(row.description).toContain("medium");
  });
});
