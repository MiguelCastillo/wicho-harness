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

const STARRED = "unsloth/Qwen3-8B-GGUF:Q4_K_M";
const OTHER = "tiny.gguf";
// A llama connection whose default (starred) model is STARRED.
const llamaConn = {
  id: "a",
  name: "Local",
  url: "http://x",
  hasKey: false,
  kind: "llama",
  api: "openai",
  defaultModel: STARRED,
};
const modelSettings = { defaults: {}, models: {} };

// A llama.cpp admin list entry (recorded shape, cut to what the page reads).
const llamaEntry = (id: string, loaded: boolean) => ({
  id,
  object: "model",
  created: 1797653576,
  owned_by: "llama.cpp",
  source: "cache",
  status: { value: loaded ? "loaded" : "unloaded" },
  asleep: false,
  meta: { n_ctx: 4096 },
  architecture: { input_modalities: ["text"] },
});

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  vi.unstubAllGlobals();
});

async function mountModels(
  connector: unknown = llamaConn,
  opts: { initiallyLoaded?: string[]; thinking?: boolean } = {},
) {
  const calls: string[] = [];
  // What the api module learned about a model (the /props ask's answer) is
  // kept across the tests of this file; forgotten, so each test starts from
  // what its own faked server says.
  forgetCapabilities();
  // The PATCH bodies the page sent, and the settings the fake server holds.
  const patches: Array<{ model: string; connectorId?: string; thinkingLevel?: string }> = [];
  const saved: Record<string, { thinkingLevel?: string }> = {};
  // Which models the faked server says are loaded; the load route adds one and
  // the unload route takes one away, so the page's re-listing after a load or
  // unload sees the new status.
  const loaded = new Set(opts.initiallyLoaded ?? []);
  const ids = [STARRED, OTHER];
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
        // The server's own merge: a null or "" thinkingLevel clears it.
        const next = { ...saved[model] };
        if ("thinkingLevel" in changes) {
          if (changes.thinkingLevel === null || changes.thinkingLevel === "") delete next.thinkingLevel;
          else next.thinkingLevel = changes.thinkingLevel;
        }
        saved[model] = next;
        body = next;
      } else body = modelSettings;
    } else if (u.includes(`/api/c/${(connector as { id: string }).id}/models/load`)) {
      loaded.add(JSON.parse(String(init?.body)).model);
    } else if (u.includes(`/api/c/${(connector as { id: string }).id}/models/unload`)) {
      loaded.delete(JSON.parse(String(init?.body)).model);
    } else if (u.includes("/props")) {
      // The loaded model's /props ask: with `thinking`, a template that has
      // the switch and lists two levels, so the row's knob is live.
      body = opts.thinking
        ? { chat_template: "... {% if enable_thinking %}...{% endif %}...", chat_template_caps: { reasoning_effort_levels: ["low", "high"] } }
        : {};
    } else if (u.includes(`/api/c/${(connector as { id: string }).id}/models/search`)) {
      body = { models: [], next: null };
    } else if (u.includes(`/api/c/${(connector as { id: string }).id}/models/details`)) {
      body = { details: {} };
    } else if (u.includes(`/api/c/${(connector as { id: string }).id}/models`)) {
      body = { object: "list", data: ids.map((id) => llamaEntry(id, loaded.has(id))) };
    }
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
  // A llama connection's live load events come over SSE; the page opens one.
  vi.stubGlobal("EventSource", class {
    onmessage: unknown = null;
    close() {}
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

describe("the starred-model section on the Models page", () => {
  it("shows the connection's starred model above the list, with its name, knobs and load control", async () => {
    await mountModels();
    const sec = section();
    expect(sec).not.toBeNull();
    // The name the list row draws: the author prefix, the family and the quant.
    expect(sec!.textContent).toContain("unsloth/Qwen3-8B");
    expect(sec!.textContent).toContain("Q4_K_M");
    // The same load control as the row's: the starred model is unloaded, so
    // it offers Load.
    expect(sec!.querySelector(`button[aria-label="Load ${STARRED}"]`)).not.toBeNull();
    // The shared knobs: an unloaded model's thinking level is unknown, so the
    // dropdown is there but disabled on None. The label sits on the dropdown's
    // wrapper, as the basalt test's effort picker reads it.
    expect(sec!.querySelector(`[aria-label="Thinking for ${STARRED}"]`)).not.toBeNull();
    // The section sits above the model list.
    const papers = [...document.querySelectorAll(".MuiPaper-root")];
    expect(papers.indexOf(sec!)).toBeLessThan(papers.length - 1);
  });

  it("loads the starred model from the section, and the new state shows there and in the list", async () => {
    const { calls } = await mountModels();
    const sec = section()!;
    await act(async () => (sec.querySelector(`button[aria-label="Load ${STARRED}"]`) as HTMLButtonElement).click());
    for (let i = 0; i < 6; i++) await act(async () => {});
    // The page asked the app's route, which the server maps to the server's
    // /models/load; the re-listing then sees the model loaded.
    expect(calls.some((c) => c.includes(`/api/c/a/models/load`))).toBe(true);
    // The section and the list row both offer Unload now, and no Load.
    expect(section()!.querySelector(`button[aria-label="Unload ${STARRED}"]`)).not.toBeNull();
    expect(section()!.querySelector(`button[aria-label="Load ${STARRED}"]`)).toBeNull();
    expect(document.querySelector(`button[aria-label="Unload ${STARRED}"]`)).not.toBeNull();
    expect(document.querySelector(`button[aria-label="Load ${STARRED}"]`)).toBeNull();
  });

  it("unloads the starred model from the section, and the new state shows there and in the list", async () => {
    const { calls } = await mountModels(llamaConn, { initiallyLoaded: [STARRED] });
    const sec = section()!;
    // It starts loaded, so the section offers Unload.
    expect(sec.querySelector(`button[aria-label="Unload ${STARRED}"]`)).not.toBeNull();
    await act(async () => (sec.querySelector(`button[aria-label="Unload ${STARRED}"]`) as HTMLButtonElement).click());
    for (let i = 0; i < 6; i++) await act(async () => {});
    // The page asked the app's unload route, which the server maps to the
    // server's /models/unload; the re-listing then sees the model unloaded.
    expect(calls.some((c) => c.includes(`/api/c/a/models/unload`))).toBe(true);
    // The section and the list row both offer Load now, and no Unload.
    expect(section()!.querySelector(`button[aria-label="Load ${STARRED}"]`)).not.toBeNull();
    expect(section()!.querySelector(`button[aria-label="Unload ${STARRED}"]`)).toBeNull();
    expect(document.querySelectorAll(`button[aria-label="Load ${STARRED}"]`).length).toBe(2);
    expect(document.querySelector(`button[aria-label="Unload ${STARRED}"]`)).toBeNull();
  });

  it("changes the starred model's thinking knob from the section, through the same route and settings as the list row", async () => {
    const { patches } = await mountModels(llamaConn, { initiallyLoaded: [STARRED], thinking: true });
    // The section's own dropdown (the list row's carries the same label). The
    // template lists the switch, so the entries are None, Default and the
    // template's own levels.
    const sec = section()!;
    const thinkingPicker = (scope: ParentNode) =>
      scope
        .querySelector(`[aria-label="Thinking for ${STARRED}"]`)!
        .closest(".MuiInputBase-root")!
        .querySelector('[role="combobox"]')!;
    await act(async () => thinkingPicker(sec).dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((o) => o.textContent)).toEqual(["None", "Default", "low", "high"]);
    await act(async () => options.find((o) => o.textContent === "high")!.click());
    for (let i = 0; i < 4; i++) await act(async () => {});
    // The page saved the model's setting on the connection: the one PATCH the
    // list row's knob would send for the same change.
    expect(patches).toEqual([{ model: STARRED, connectorId: "a", thinkingLevel: "high" }]);
    // The server's answer is what both dropdowns show now, the section's and
    // the list row's: they are fed by the same settings state.
    const pickers = [...document.querySelectorAll(`[aria-label="Thinking for ${STARRED}"]`)].map(
      (el) => el.closest(".MuiInputBase-root")!.querySelector('[role="combobox"]')!,
    );
    expect(pickers.length).toBe(2);
    expect(pickers.map((p) => p.textContent)).toEqual(["high", "high"]);
  });

  it("is not drawn when nothing is starred on the connection", async () => {
    const { defaultModel: _gone, ...rest } = llamaConn;
    await mountModels(rest);
    expect(section()).toBeNull();
    // The list itself is still drawn.
    expect(document.body.textContent).toContain("tiny.gguf");
  });

  it("is not drawn when the starred id is not in the connection's list", async () => {
    await mountModels({ ...llamaConn, defaultModel: "ghost.gguf" });
    expect(section()).toBeNull();
    expect(document.body.textContent).toContain("tiny.gguf");
  });
});