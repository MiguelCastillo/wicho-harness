// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material";
import Settings from "../components/settings/Settings";

// The page watch needs a browser; it only listens, so it is left out here.
vi.mock("../../shared/state/pageWatch", () => ({ startPageWatch: () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const llamaConn = { id: "a", name: "Local", url: "http://x", hasKey: false, kind: "llama", api: "openai" };
// A basalt connector stores no api (its kind is not llama.cpp's own field).
const basaltConn = { id: "c", name: "Basalt", url: "http://z", hasKey: false, kind: "basalt" };
const modelSettings = { defaults: { think: true }, models: {} };

// A basalt 0.9 server's list entries (recorded shape, cut to what the page
// reads): the model list says what each model is, loaded or not. The reasoning
// report (supported_efforts, default_effort) is basalt's own: a model without
// it reads as thinking-unknown, and gets no effort select.
const basaltEntry = (id: string, loaded: boolean, reasoning = true) => ({
  id,
  object: "model",
  created: 1797653576,
  owned_by: "basalt",
  source: "preset",
  status: { value: loaded ? "loaded" : "unloaded" },
  asleep: false,
  meta: { n_ctx: 196608 },
  architecture: { input_modalities: ["text"], output_modalities: ["text"] },
  ...(reasoning ? { reasoning: { supported_efforts: ["max", "high", "low", "none"], default_effort: "high" } } : {}),
  context_length: 196608,
});

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  vi.unstubAllGlobals();
});

async function mountModels(connectors: unknown[]) {
  const calls: string[] = [];
  // The PATCH bodies the page sent, and the settings the fake server holds.
  const patches: Array<{ model: string; connectorId?: string; think?: boolean; effort?: string | null }> = [];
  const saved: Record<string, { think?: boolean; effort?: string }> = {};
  // Which models the faked server says are loaded; the load route adds one,
  // so the page's re-listing after a load sees the new status.
  const loaded = new Set(["qwen4"]);
  // mistral reports no reasoning: its row gets no effort dropdown (basalt
  // rows have no Think switch either — the dropdown's None entry is it).
  const ids = ["qwen4", "mistral"];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${u}`);
    let body: unknown = {};
    if (u.includes("/api/connectors")) body = { connectors };
    else if (u.includes("/api/model-settings")) {
      if (method === "PATCH") {
        const { model, connectorId, ...changes } = JSON.parse(String(init?.body));
        patches.push({ model, connectorId, ...changes });
        // The server's own merge: the defaults, the model's saved settings,
        // then the checked change (null or "" clears the effort).
        const next = { ...saved[model] };
        if (changes.think !== undefined) next.think = changes.think;
        if ("effort" in changes) {
          if (changes.effort === null || changes.effort === "") delete next.effort;
          else next.effort = changes.effort;
        }
        saved[model] = next;
        body = { think: false, ...next };
      } else body = modelSettings;
    } else if (u.includes(`/api/c/${basaltConn.id}/models/load`)) {
      loaded.add(JSON.parse(String(init?.body)).model);
    } else if (u.includes(`/api/c/${basaltConn.id}/models`)) {
      body = { object: "list", data: ids.map((id) => basaltEntry(id, loaded.has(id), id !== "mistral")) };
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

const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

describe("Models page with a basalt connection", () => {
  it("lists the server's models with their load state, and a Load / Unload button per model", async () => {
    await mountModels([basaltConn]);
    expect(document.body.textContent).toContain("qwen4");
    expect(document.body.textContent).toContain("mistral");
    // The loaded model offers Unload; the unloaded one offers Load.
    expect(button("Unload qwen4")).not.toBeNull();
    expect(button("Load mistral")).not.toBeNull();
    expect(button("Load qwen4")).toBeNull();
    // No endless spinner once the list is on screen.
    expect(document.querySelector(".MuiCircularProgress-root")).toBeNull();
  });

  it("loads a model through the server's own route and shows the new state", async () => {
    const { calls } = await mountModels([basaltConn]);
    act(() => button("Load mistral")!.click());
    for (let i = 0; i < 4; i++) await act(async () => {});
    // The page asked the app's route, which the server maps to basalt's
    // /v1/load; the re-listing then sees the model loaded.
    expect(calls.some((c) => c.includes(`/api/c/${basaltConn.id}/models/load`))).toBe(true);
    expect(button("Unload mistral")).not.toBeNull();
    expect(button("Load mistral")).toBeNull();
  });

  it("asks for nothing a basalt server does not have: no download, no search, no event stream, no delete", async () => {
    const { calls } = await mountModels([basaltConn]);
    expect(calls.some((u) => u.includes("/models/search"))).toBe(false);
    expect(calls.some((u) => u.includes("/models/details"))).toBe(false);
    expect(calls.some((u) => u.includes("/models/sse"))).toBe(false);
    // Hugging Face's GGUF section is a llama server's download workflow.
    expect(document.body.textContent).not.toContain("Hugging Face models");
    // basalt offers no delete endpoint, and its list says no model can be
    // removed, so no Delete button is drawn.
    expect(document.querySelectorAll('button[aria-label^="Delete"]').length).toBe(0);
  });

  it("keeps the connection picker, so a llama.cpp connection can be picked", async () => {
    await mountModels([basaltConn, llamaConn]);
    expect(document.body.textContent).toContain("Connection");
    // The list is drawn for the basalt pick (the remembered-first rule opens
    // the page on it when nothing was remembered and it is first).
    expect(document.body.textContent).toContain("qwen4");
  });

  it("offers no Think switch and an effort dropdown fed by the model's own reasoning report", async () => {
    await mountModels([basaltConn]);
    // Basalt rows have no Think switch: the dropdown's None entry is how
    // thinking is turned off. The dropdown is the shared one (ModelKnobs →
    // ChoiceDropdown), drawn like every kind's.
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Think before answering with qwen4"]')).toBeNull();
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Think before answering with mistral"]')).toBeNull();
    // The options: None first — the setting left out, so an unsaved row shows
    // it — then the model's native levels capitalized, in the order the
    // server advertises them. The native "none" is not listed again (None is
    // it), and there is no "Default" entry, which is not basalt's.
    expect(effortPicker("qwen4")).not.toBeNull();
    // Nothing saved starts on None (thinking off, the request side's default).
    expect(effortPicker("qwen4")!.textContent).toBe("None");
    expect((await openEffort("qwen4")).map((o) => o.textContent)).toEqual(["None", "Max", "High", "Low"]);
    // A model whose entry said nothing about reasoning has no effort knob,
    // so its row gets no control at all.
    expect(effortPicker("mistral")).toBeNull();
  });

  it("saves the chosen level per model, through the app's own route, and shows it back", async () => {
    const { patches } = await mountModels([basaltConn]);
    // A level: saved as the model's own native string, thinking on at it.
    const high = (await openEffort("qwen4")).find((o) => o.textContent === "High")!;
    await act(async () => high.click());
    for (let i = 0; i < 4; i++) await act(async () => {});
    // The page saved the model's setting on the connection the model is on.
    expect(patches).toEqual([{ model: "qwen4", connectorId: basaltConn.id, effort: "high" }]);
    // The server's answer (the saved settings) is what the dropdown shows now.
    expect(effortPicker("qwen4")!.textContent).toBe("High");
    // None: the setting left out — sent as null, cleared, never saved as a
    // level — which turns thinking off on the request side.
    const none = (await openEffort("qwen4")).find((o) => o.textContent === "None")!;
    await act(async () => none.click());
    for (let i = 0; i < 4; i++) await act(async () => {});
    expect(patches[1]).toEqual({ model: "qwen4", connectorId: basaltConn.id, effort: null });
    // The dropdown is back on None.
    expect(effortPicker("qwen4")!.textContent).toBe("None");
  });
});

// The Effort picker of one model's row, by its accessible name: the shared
// ChoiceDropdown inside ModelKnobs, like every kind's.
const effortPicker = (id: string) =>
  (document.querySelector(`[aria-label="Effort for ${id}"]`)?.closest(".MuiInputBase-root")?.querySelector('[role="combobox"]') ?? null) as HTMLElement | null;
async function openEffort(id: string) {
  await act(async () => effortPicker(id)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
}
