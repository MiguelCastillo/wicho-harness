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
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(String(url));
    const body = String(url).includes("/api/connectors")
      ? { connectors }
      : String(url).includes("/api/model-settings")
        ? modelSettings
        : {};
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
  await act(async () => {});
  await act(async () => {});
  return calls;
}

describe("Models page with a basalt connection", () => {
  it("says model management is not built yet, with no endless spinner", async () => {
    await mountModels([basaltConn]);
    expect(document.body.textContent).toContain("Managing models on basalt servers is not built yet");
    expect(document.querySelector(".MuiCircularProgress-root")).toBeNull();
  });

  it("asks the server for no model list, downloads or search of a basalt connection", async () => {
    const calls = await mountModels([basaltConn]);
    expect(calls.some((u) => u.includes(`/api/c/${basaltConn.id}`))).toBe(false);
  });

  it("keeps the connection picker, so a llama.cpp connection can be picked", async () => {
    await mountModels([basaltConn, llamaConn]);
    expect(document.body.textContent).toContain("Connection");
    // The notice is drawn for the basalt pick (the remembered-first rule opens
    // the page on it when nothing was remembered and it is first).
    expect(document.body.textContent).toContain("Managing models on basalt servers is not built yet");
  });
});