// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material";
import Settings from "../components/settings/Settings";
import { forgetCapabilities } from "../../shared/api";

// The page watch needs a browser; it only listens, so it is left out here.
vi.mock("../../shared/state/pageWatch", () => ({ startPageWatch: () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STARRED = "claude-sonnet-5-5";
const OTHER = "claude-haiku-4-5";
// An Anthropic connection whose default (starred) model is STARRED.
const anthropicConn = {
  id: "anth",
  name: "Claude",
  url: "https://api.anthropic.com",
  hasKey: true,
  kind: "anthropic",
  api: "anthropic",
  defaultModel: STARRED,
};
const modelSettings = { defaults: {}, models: {} };

// A Claude list entry: the capabilities the Models API's list carries, so the
// row's Effort knob is live with the levels below.
const claudeEntry = (id: string) => ({
  id,
  display_name: id,
  capabilities: {
    effort: { supported: true, low: { supported: true }, high: { supported: true } },
  },
});

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  vi.unstubAllGlobals();
});

async function mountModels(connector: unknown = anthropicConn) {
  const calls: string[] = [];
  // What the api module learned about a model is kept across the tests of
  // this file; forgotten, so each test starts from what its faked server says.
  forgetCapabilities();
  // The PATCH bodies the page sent, and the settings the fake server holds.
  const patches: Array<{ model: string; connectorId?: string; effort?: string | null }> = [];
  const saved: Record<string, { effort?: string }> = {};
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${u}`);
    let body: unknown = {};
    if (u.includes("/api/connectors")) body = { connectors: [connector] };
    else if (u.includes("/api/model-settings")) {
      if (method === "PATCH") {
        const { model, connectorId, ...changes } = JSON.parse(String(init?.body));
        patches.push({ model, connectorId, ...changes });
        // The server's own merge: a null effort clears it.
        const next = { ...saved[model] };
        if ("effort" in changes) {
          if (changes.effort === null || changes.effort === "") delete next.effort;
          else next.effort = changes.effort;
        }
        saved[model] = next;
        body = next;
      } else body = modelSettings;
    } else if (u.includes(`/api/c/${(connector as { id: string }).id}/v1/models`)) {
      body = { data: [claudeEntry(STARRED), claudeEntry(OTHER)] };
    }
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <ThemeProvider theme={createTheme()}>
        <Settings section="models" onClose={() => {}} />
      </ThemeProvider>,
    ),
  );
  for (let i = 0; i < 4; i++) await act(async () => {});
  return { calls, patches };
}

// The starred section's card, found by its label; null when it is not drawn.
const section = () =>
  [...document.querySelectorAll(".MuiPaper-root")].find((p) => p.textContent?.includes("Starred model")) ?? null;

describe("the starred-model section on the Models page (Claude)", () => {
  it("shows the connection's starred model above the list, with its name and Effort picker", async () => {
    await mountModels();
    const sec = section();
    expect(sec).not.toBeNull();
    expect(sec!.textContent).toContain(STARRED);
    // The shared knobs: the Effort dropdown of the row, same as the list's.
    expect(sec!.querySelector(`[aria-label="Effort for ${STARRED}"]`)).not.toBeNull();
    // There is no load control: Anthropic runs the models.
    expect(sec!.querySelector(`button[aria-label="Load ${STARRED}"]`)).toBeNull();
    // The section sits above the model list.
    const papers = [...document.querySelectorAll(".MuiPaper-root")];
    expect(papers.indexOf(sec!)).toBeLessThan(papers.length - 1);
  });

  it("changes the starred model's effort from the section, through the same route and settings as the list row", async () => {
    const { patches } = await mountModels();
    // The section's own dropdown (the list row's carries the same label).
    const sec = section()!;
    const effortPicker = (scope: ParentNode) =>
      scope
        .querySelector(`[aria-label="Effort for ${STARRED}"]`)!
        .closest(".MuiInputBase-root")!
        .querySelector('[role="combobox"]')!;
    await act(async () => effortPicker(sec).dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((o) => o.textContent)).toEqual(["Default", "low", "high"]);
    await act(async () => options.find((o) => o.textContent === "high")!.click());
    for (let i = 0; i < 4; i++) await act(async () => {});
    // The page saved the model's setting on the connection: the one PATCH the
    // list row's knob would send for the same change.
    expect(patches).toEqual([{ model: STARRED, connectorId: "anth", effort: "high" }]);
    // The server's answer is what both dropdowns show now, the section's and
    // the list row's: they are fed by the same settings state.
    const pickers = [...document.querySelectorAll(`[aria-label="Effort for ${STARRED}"]`)].map(
      (el) => el.closest(".MuiInputBase-root")!.querySelector('[role="combobox"]')!,
    );
    expect(pickers.length).toBe(2);
    expect(pickers.map((p) => p.textContent)).toEqual(["high", "high"]);
  });

  it("is not drawn when nothing is starred on the connection", async () => {
    const { defaultModel: _gone, ...rest } = anthropicConn;
    await mountModels(rest);
    expect(section()).toBeNull();
    // The list itself is still drawn.
    expect(document.body.textContent).toContain(OTHER);
  });

  it("is not drawn when the starred id is not in the connection's list", async () => {
    await mountModels({ ...anthropicConn, defaultModel: "claude-ghost-1" });
    expect(section()).toBeNull();
    expect(document.body.textContent).toContain(OTHER);
  });
});