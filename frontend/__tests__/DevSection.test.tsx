// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material";
import Settings from "../components/settings/Settings";

// The page watch needs a browser; it only listens, so it is left out here.
vi.mock("../../shared/state/pageWatch", () => ({ startPageWatch: () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  vi.unstubAllGlobals();
});

// The server's preferences, as the route answers them; PATCH merges into it.
async function mount(saved: Record<string, unknown>, calls: unknown[][] = []) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push([init?.method ?? "GET", url, init?.body]);
    if (url.includes("/api/connectors")) return Response.json({ connectors: [] });
    if (init?.method === "PATCH") Object.assign(saved, JSON.parse(String(init.body)));
    return Response.json(saved);
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <ThemeProvider theme={createTheme()}>
        <Settings section="dev" onClose={() => {}} />
      </ThemeProvider>,
    ),
  );
  await act(async () => {});
  await act(async () => {});
}
const navLinks = () => [...document.querySelectorAll("nav a")].map((a) => a.textContent);
const recordSwitch = () => document.querySelector<HTMLInputElement>('input[aria-label="Record model traffic"]');

describe("Settings → Dev", () => {
  it("is in the nav, last, and its page draws the recording switch with its description", async () => {
    await mount({ showContextMeter: true, recordWire: false });
    expect(navLinks().at(-1)).toBe("Dev");
    expect(document.querySelector("h5")?.textContent).toBe("Dev");
    expect(recordSwitch()).toBeTruthy();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Record model traffic");
    expect(text).toContain("deleted after 3 days unless you mark one to keep");
    expect(text).toContain("API keys");
  });

  it("shows the switch off when the server says off, or sends nothing for it", async () => {
    await mount({ showContextMeter: true, recordWire: false });
    expect(recordSwitch()!.checked).toBe(false);
    act(() => root?.unmount());
    host?.remove();
    await mount({ showContextMeter: true });
    expect(recordSwitch()!.checked).toBe(false);
  });

  it("links to the recordings viewer, opened in a tab of its own", async () => {
    await mount({ showContextMeter: true, recordWire: false });
    const link = [...document.querySelectorAll("a")].find((a) => a.textContent?.includes("Open viewer"));
    expect(link?.getAttribute("href")).toBe("#/wire");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toContain("noopener");
  });

  it("saves the switch through the server's preferences", async () => {
    const calls: unknown[][] = [];
    await mount({ showContextMeter: true, recordWire: false }, calls);
    await act(async () => recordSwitch()!.click());
    await act(async () => {});
    expect(calls).toContainEqual(["PATCH", "/api/preferences", JSON.stringify({ recordWire: true })]);
    expect(recordSwitch()!.checked).toBe(true);
  });
});
