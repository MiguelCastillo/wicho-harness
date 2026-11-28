// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material";
import Settings from "../components/settings/Settings";
import { forgetCapabilities } from "../../shared/api";

vi.mock("../../shared/state/pageWatch", () => ({ startPageWatch: () => () => {} }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LABEL = "Reasoning effort";
const saved: Record<string, unknown> = { showContextMeter: true, renderMarkdown: true, freshPlanSteps: true, showModelName: false, sendThinkingBack: false, thinkAllSteps: false };
const llamaConn = { id: "e1", name: "Local", url: "http://x", hasKey: false, kind: "llama", api: "openai" };
const claudeConn = { id: "e2", name: "Claude", url: "http://y", hasKey: true, kind: "anthropic", api: "anthropic" };
const props = (levels: unknown) => ({
  chat_template: "{% if enable_thinking is defined %}{% endif %}",
  chat_template_caps: { supports_tools: true, ...(levels ? { reasoning_effort_levels: levels } : {}) },
});

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  forgetCapabilities();
  vi.unstubAllGlobals();
});

// `loaded`: whether the llama server's model is loaded (only then it has a profile).
async function mount(connectors: unknown[], levels: unknown, calls: unknown[][] = [], prefs: Record<string, unknown> = {}, loaded = true) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push([init?.method ?? "GET", url, init?.body]);
    let body: unknown = { ...saved, ...prefs };
    if (url.includes("/api/connectors")) body = { connectors };
    else if (url.includes("/v1/models"))
      body = { data: [{ id: "m", status: { value: loaded ? "loaded" : "unloaded" }, architecture: { input_modalities: ["text"] } }] };
    else if (url.includes("/props")) body = props(levels);
    else if (init?.method === "PATCH") body = { ...saved, ...prefs, ...JSON.parse(String(init.body)) };
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <ThemeProvider theme={createTheme()}>
        <Settings section="llama" onClose={() => {}} />
      </ThemeProvider>,
    ),
  );
  for (let i = 0; i < 6; i++) await act(async () => {});
}
const select = () => document.querySelector(`select[aria-label="${LABEL}"]`) as HTMLSelectElement | null;
const options = () => [...select()!.options].map((o) => o.value);

describe("Settings → Llama → Reasoning effort", () => {
  it("offers not set and the levels the model's profile lists", async () => {
    await mount([llamaConn], ["low", "medium", "xhigh"]);
    expect(options()).toEqual(["", "low", "medium", "xhigh"]);
    expect(select()!.value).toBe("");
    expect(document.body.textContent).toContain("How hard the model thinks");
  });

  it("saves the chosen level and clears it with not set", async () => {
    const calls: unknown[][] = [];
    await mount([llamaConn], ["low", "xhigh"], calls);
    await act(async () => {
      select()!.value = "xhigh";
      select()!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {});
    const patches = () => calls.filter((c) => c[0] === "PATCH").map((c) => JSON.parse(String(c[2])));
    expect(patches()).toEqual([{ reasoningEffort: "xhigh" }]);
    await act(async () => {
      select()!.value = "";
      select()!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(patches()).toEqual([{ reasoningEffort: "xhigh" }, { reasoningEffort: "" }]);
  });

  it("names the default in the first option when the models list it", async () => {
    await mount([llamaConn], ["low", "medium", "xhigh"]);
    expect(select()!.options[0].value).toBe("");
    expect(select()!.options[0].textContent).toBe("Default (medium)");
  });

  it("reads Not set when the models do not list the default", async () => {
    await mount([llamaConn], ["low", "xhigh"]);
    expect(select()!.options[0].textContent).toBe("Not set");
  });

  it("choosing the default option saves an empty value, choosing xhigh saves xhigh", async () => {
    const calls: unknown[][] = [];
    await mount([llamaConn], ["low", "medium", "xhigh"], calls, { reasoningEffort: "low" });
    const patches = () => calls.filter((c) => c[0] === "PATCH").map((c) => JSON.parse(String(c[2])));
    await act(async () => {
      select()!.value = "";
      select()!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      select()!.value = "xhigh";
      select()!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(patches()).toEqual([{ reasoningEffort: "" }, { reasoningEffort: "xhigh" }]);
  });

  it("shows a saved level the models do not list as not set", async () => {
    await mount([llamaConn], ["low"], [], { reasoningEffort: "ultra" });
    expect(select()!.value).toBe("");
  });

  it("shows nothing when the profile lists no levels", async () => {
    await mount([llamaConn], []);
    expect(select()).toBeNull();
    expect(document.querySelector('input[aria-label="Keep thinking on after tool results"]')).toBeTruthy();
  });

  it("shows nothing when the profile says nothing about levels", async () => {
    await mount([llamaConn], undefined);
    expect(select()).toBeNull();
  });

  it("shows nothing when the model is not loaded (no profile)", async () => {
    await mount([llamaConn], ["low"], [], {}, false);
    expect(select()).toBeNull();
  });

  it("shows nothing with only an Anthropic connector", async () => {
    await mount([claudeConn], ["low"]);
    expect(select()).toBeNull();
  });
});
