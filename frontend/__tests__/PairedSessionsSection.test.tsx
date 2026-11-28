// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import PairedSessionsSection from "../components/settings/PairedSessionsSection";
import type { PhoneInfo } from "../../shared/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const info = (local: boolean): PhoneInfo => ({
  local,
  otherDevices: true,
  reachable: true,
  port: 5173,
  addresses: [{ name: "en0", address: "192.168.1.10" }],
  devices: [{ id: "d1", name: "iPhone", pairedAt: Date.now(), lastSeen: Date.now() }],
});

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  vi.unstubAllGlobals();
});

async function mount(local: boolean, calls: unknown[][]) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push([init?.method ?? "GET", url, init?.body]);
    if (url === "/api/phone") return new Response(JSON.stringify(info(local)), { headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<PairedSessionsSection />));
  await act(async () => {});
}

describe("the Pairing section on a paired device", () => {
  it("shows the sign-out page, not the pairing management", async () => {
    await mount(false, []);
    expect(document.body.textContent).toContain("This device is signed in to wicho");
    expect(document.body.textContent).toContain("Sign out this device");
    expect(document.body.textContent).not.toContain("Let other devices connect");
    expect(document.body.textContent).not.toContain("Show QR code");
    expect(document.body.textContent).not.toContain("Paired devices");
  });

  it("signs out through the server and goes back to the chat", async () => {
    const calls: unknown[][] = [];
    await mount(false, calls);
    const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Sign out this device")!;
    await act(async () => button.click());
    await act(async () => {});
    expect(calls).toContainEqual(["POST", "/api/phone/sign-out", undefined]);
    expect(location.hash).toBe("");
  });
});

describe("the Pairing section on the computer", () => {
  it("shows the pairing management as before", async () => {
    await mount(true, []);
    expect(document.body.textContent).toContain("Pairing");
    expect(document.body.textContent).toContain("Let other devices connect");
    expect(document.body.textContent).toContain("Show QR code");
    expect(document.body.textContent).toContain("Devices");
    expect(document.body.textContent).not.toContain("This device is signed in to wicho");
  });
});
