// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import Pair from "../components/settings/Pair";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// What a device already signed in opens from a QR: the page can't tell a
// pending id from the old token (same shape, both 24-byte base64url), so it
// tries the scan first and falls back to the old pairing.
let root: Root | undefined;
let host: HTMLElement | undefined;
let calls: { method: string; url: string; body?: string }[];

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

async function mount(token: string, scan: { fail?: number }, pair: { ok?: boolean; name?: string; fail?: number }) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? String(init.body) : undefined;
    calls.push({ method, url, body });
    if (method === "POST" && url === "/api/phone/pairing/scan") {
      return scan.fail ? json({ error: "That code didn't work." }, scan.fail) : json({ ok: true });
    }
    if (method === "POST" && url === "/api/pair") {
      return pair.fail ? json({ error: "That code didn't work." }, pair.fail) : json({ ok: true, name: pair.name ?? "iPhone" });
    }
    return json({ ok: true });
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<Pair token={token} />));
  await act(async () => {});
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  vi.unstubAllGlobals();
});

describe("the page a signed-in device opens from a QR", () => {
  it("tries the scan first: a pending id approves the other device, not this one", async () => {
    calls = [];
    await mount("pending-id", {}, { fail: 403 });
    expect(calls[0].url).toBe("/api/phone/pairing/scan");
    expect(calls[0].body).toBe(JSON.stringify({ id: "pending-id" }));
    expect(calls.some((c) => c.url === "/api/pair")).toBe(false);
    expect(document.body.textContent).toContain("The other device is signing in now");
    expect(document.body.textContent).not.toContain("Paired");
  });

  it("falls back to the old token when the scan says it isn't a pending id", async () => {
    calls = [];
    await mount("old-token", { fail: 403 }, { name: "Android phone" });
    expect(calls.some((c) => c.url === "/api/phone/pairing/scan")).toBe(true);
    expect(calls.some((c) => c.url === "/api/pair" && c.body === JSON.stringify({ token: "old-token" }))).toBe(true);
    expect(document.body.textContent).toContain("Paired Android phone");
  });

  it("falls back to the old token on a device that isn't signed in, where the server's gate answers the scan 401", async () => {
    calls = [];
    await mount("unsigned-token", { fail: 401 }, { name: "iPhone" });
    expect(calls.some((c) => c.url === "/api/pair" && c.body === JSON.stringify({ token: "unsigned-token" }))).toBe(true);
    expect(document.body.textContent).toContain("Paired iPhone");
  });

  it("shows the server's sentence when neither works", async () => {
    calls = [];
    await mount("nope", { fail: 403 }, { fail: 403 });
    expect(document.body.textContent).toContain("That code didn't work.");
  });
});
