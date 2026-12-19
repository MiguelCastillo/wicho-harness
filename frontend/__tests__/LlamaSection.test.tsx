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

const saved: Record<string, unknown> = { showContextMeter: true, renderMarkdown: true, showModelName: false };
const llamaConn = { id: "a", name: "Local", url: "http://x", hasKey: false, kind: "llama", api: "openai" };
const claudeConn = { id: "b", name: "Claude", url: "http://y", hasKey: true, kind: "anthropic", api: "anthropic" };
// A basalt connector stores no api (its kind is not llama.cpp's own field).
const basaltConn = { id: "c", name: "Basalt", url: "http://z", hasKey: false, kind: "basalt" };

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
const navLinks = () => [...document.querySelectorAll("nav a")].map((a) => a.textContent);

describe("Settings → Llama", () => {
  it("is in the nav between Chat and Pairing with a llama connector", async () => {
    await mount("chat", [llamaConn]);
    const links = navLinks();
    expect(links.indexOf("Llama")).toBe(links.indexOf("Chat") + 1);
    expect(links.indexOf("Pairing")).toBe(links.indexOf("Llama") + 1);
  });

  it("is not in the nav, and its page shows Chat, with only an Anthropic connector", async () => {
    await mount("llama", [claudeConn]);
    expect(navLinks()).not.toContain("Llama");
    expect(document.querySelector('input[aria-label="Show context meter"]')).toBeTruthy();
  });

  it("is not in the nav with no connectors", async () => {
    await mount("llama", []);
    expect(navLinks()).not.toContain("Llama");
  });

  it("is not in the nav, and its page shows Chat, with only a basalt connector", async () => {
    await mount("llama", [basaltConn]);
    expect(navLinks()).not.toContain("Llama");
    expect(document.querySelector('input[aria-label="Show context meter"]')).toBeTruthy();
  });

  it("is not in the nav with only basalt and Anthropic connectors", async () => {
    await mount("llama", [basaltConn, claudeConn]);
    expect(navLinks()).not.toContain("Llama");
  });

  it("draws nothing for a kind the connector list lacks", () => {
    expect(preferenceRowsFor([]).length).toBe(0);
    expect(preferenceRowsFor(["anthropic"]).length).toBe(0);
    expect(preferenceRowsFor(["basalt"]).length).toBe(0);
    expect(preferenceRowsFor(["llama", "anthropic", "llama"]).map((r) => r.key)).toEqual(["reasoningEffort"]);
    // A basalt connector contributes no rows to the Llama page: the list with
    // it draws exactly the rows the llama-only list draws.
    expect(preferenceRowsFor(["llama", "basalt"]).map((r) => r.key)).toEqual(["reasoningEffort"]);
  });

  it("hands the page the effort row's default as data (the page names no level itself)", () => {
    const row = preferenceRowsFor(["llama"]).find((r) => r.key === "reasoningEffort")!;
    expect(row.defaultLevel).toBe("medium");
    expect(row.description).toContain("medium");
  });
});
