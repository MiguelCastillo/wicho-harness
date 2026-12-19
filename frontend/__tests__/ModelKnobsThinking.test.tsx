// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material";
import ModelKnobs, { type KnobChanges } from "../components/models/ModelKnobs";
import Settings from "../components/settings/Settings";
import { readProps } from "../../shared/connections/index";
import { forgetCapabilities, type ModelSettings } from "../../shared/api";
import type { Capabilities } from "../../shared/types/index";
import { PLAIN_PROPS, QWEN_PROPS } from "../../shared/__tests__/capabilityFixtures";

// The page watch needs a browser; it only listens, so it is left out here.
vi.mock("../../shared/state/pageWatch", () => ({ startPageWatch: () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A llama.cpp model row's Thinking picker, drawn by the shared ChoiceDropdown:
// exactly the entries the knob gives (None first) for what is known of the
// model (shared/connections/llama.ts thinkingKnobs). The page draws the list;
// it never works one out itself.

const LEVELS_PROPS = { ...QWEN_PROPS, chat_template_caps: { ...QWEN_PROPS.chat_template_caps, reasoning_effort_levels: ["low", "medium", "high"] } };
const WITH_LEVELS: Capabilities = readProps(LEVELS_PROPS);
const QWEN: Capabilities = readProps(QWEN_PROPS);
const NO_SWITCH: Capabilities = readProps(PLAIN_PROPS);
// The line an unloaded model's picker once had under it; it must not come back.
const LOAD_LINE = "Load the model to see its thinking options.";

let root: Root | undefined;
let host: HTMLElement | undefined;
function unmount() {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
}
afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
  forgetCapabilities();
});

function mount(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<ThemeProvider theme={createTheme()}>{node}</ThemeProvider>));
}

function drawKnob(capabilities: Capabilities | undefined, settings: ModelSettings = {}) {
  const changes: KnobChanges[] = [];
  mount(<ModelKnobs kind="llama" id="m1" capabilities={capabilities} settings={settings} change={(_id, c) => changes.push(c)} />);
  return changes;
}

// The Thinking picker of model m1 (the page has other pickers, such as the
// connection's).
const picker = () =>
  (document.querySelector('[aria-label="Thinking for m1"]')?.closest(".MuiInputBase-root")?.querySelector('[role="combobox"]') ??
    null) as HTMLElement | null;
async function openPicker() {
  await act(async () => picker()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
}
async function pick(label: string) {
  const option = (await openPicker()).find((o) => o.textContent === label)!;
  await act(async () => option.click());
}

describe("the Thinking picker on a llama.cpp model row", () => {
  it("lists None, Default, then the template's levels", async () => {
    drawKnob(WITH_LEVELS);
    expect(document.body.textContent).not.toContain(LOAD_LINE);
    expect((await openPicker()).map((o) => o.textContent)).toEqual(["None", "Default", "low", "medium", "high"]);
  });

  it("lists None and Default for a template with the switch but no levels", async () => {
    drawKnob(QWEN);
    expect((await openPicker()).map((o) => o.textContent)).toEqual(["None", "Default"]);
  });

  it("shows None, disabled and with no line under it, for a model not loaded", () => {
    drawKnob(undefined);
    expect(document.body.textContent).not.toContain(LOAD_LINE);
    expect(picker()!.textContent).toBe("None");
    expect(picker()!.getAttribute("aria-disabled")).toBe("true");
  });

  it("draws no picker for a template with no thinking switch, and no Think switch either", () => {
    drawKnob(NO_SWITCH);
    expect(picker()).toBeNull();
    expect(document.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it("shows the saved level when listed, and None when not, changing nothing", () => {
    expect(drawKnob(WITH_LEVELS, { thinkingLevel: "high" })).toEqual([]);
    expect(picker()!.textContent).toBe("high");
    unmount();
    // Not loaded: the saved level isn't in the list, so None shows; drawing
    // it doesn't change the saved level.
    expect(drawKnob(undefined, { thinkingLevel: "high" })).toEqual([]);
    expect(picker()!.textContent).toBe("None");
  });

  it("ignores an old saved Think switch: with no level it shows None", () => {
    drawKnob(WITH_LEVELS, { think: true });
    expect(picker()!.textContent).toBe("None");
  });

  it("tells the row what was picked: a level, Default, or None as undefined", async () => {
    const changes = drawKnob(WITH_LEVELS, { thinkingLevel: "low" });
    await pick("medium");
    await pick("Default");
    await pick("None");
    expect(changes).toEqual([{ thinkingLevel: "medium" }, { thinkingLevel: "default" }, { thinkingLevel: undefined }]);
  });
});

describe("saving a Thinking pick from Settings → Models", () => {
  const llamaConn = { id: "a", name: "Local", url: "http://x", hasKey: false, kind: "llama", api: "openai" };

  // One model, m1, loaded or not; a loaded one answers /props with levels.
  // The PATCH answer echoes the saved level, as the server will.
  async function mountModels(status: "loaded" | "unloaded", saved: Record<string, ModelSettings>) {
    const patches: Record<string, unknown>[] = [];
    // The page listens for model loads; nothing arrives in these tests.
    vi.stubGlobal(
      "EventSource",
      class {
        onmessage: unknown = null;
        onerror: unknown = null;
        addEventListener() {}
        close() {}
      },
    );
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/api/model-settings") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        patches.push(body);
        return Response.json(body.thinkingLevel ? { thinkingLevel: body.thinkingLevel } : {});
      }
      if (u.includes("/props?")) {
        return status === "loaded" ? Response.json(LEVELS_PROPS) : Response.json({ error: { message: "model is not loaded" } }, { status: 400 });
      }
      const body = u.includes("/api/connectors")
        ? { connectors: [llamaConn] }
        : u.includes("/api/model-settings")
          ? { defaults: {}, models: saved }
          : u.endsWith(`/api/c/${llamaConn.id}/models`)
            ? { data: [{ id: "m1", status: { value: status } }] }
            : {};
      return Response.json(body);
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
    for (let i = 0; i < 5; i++) await act(async () => {});
    return patches;
  }

  it("sends the pick with the model and connection, and None as null", async () => {
    const patches = await mountModels("loaded", {});
    expect(document.querySelector('[aria-label="Thinking for m1"]'), "no Thinking picker on the model's row").not.toBeNull();
    expect(document.body.textContent).not.toContain(LOAD_LINE);
    await pick("high");
    expect(picker()!.textContent).toBe("high");
    await pick("None");
    expect(picker()!.textContent).toBe("None");
    expect(patches).toEqual([
      { model: "m1", connectorId: "a", thinkingLevel: "high" },
      { model: "m1", connectorId: "a", thinkingLevel: null },
    ]);
    expect(patches.some((p) => "think" in p)).toBe(false);
  });

  it("shows None, disabled, for an unloaded model, keeping its saved level", async () => {
    const patches = await mountModels("unloaded", { m1: { thinkingLevel: "high" } });
    expect(document.body.textContent).not.toContain(LOAD_LINE);
    expect(picker()!.textContent).toBe("None");
    expect(picker()!.getAttribute("aria-disabled")).toBe("true");
    expect(patches).toEqual([]);
  });
});
