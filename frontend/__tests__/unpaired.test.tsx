// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import UnpairedPairing from "../components/settings/UnpairedPairing";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The page a device that isn't signed in yet sees: it makes its own pending
// code, shows it as a QR, polls the status until a signed-in device scans it,
// then claims its cookie with the secret it got. The fake server below is the
// pending-pairing side of the real one: one code at a time, pending until
// scanned, then used; the claim works once, with the right secret, after the scan.
const make = () => {
  const calls: { method: string; url: string; body?: string }[] = [];
  let id = "pending-id";
  let secret = "secret-id";
  let used = false;
  let expired = false;
  let claimed = false;
  let refuseClaim = false;
  const expiresAt = Date.now() + 5 * 60 * 1000;
  const fetch = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? String(init.body) : undefined;
    calls.push({ method, url, body });
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (method === "POST" && url === "/api/phone/pairing") {
      id = `pending-${calls.length}`;
      secret = `secret-${calls.length}`;
      used = false;
      expired = false;
      claimed = false;
      return json({ id, secret, expiresAt });
    }
    if (method === "GET" && url.startsWith("/api/phone/pairing/status?id=")) {
      return json(used ? { status: "used", usedAt: Date.now() } : expired ? { status: "expired" } : { status: "pending" });
    }
    if (method === "POST" && url === "/api/phone/pairing/claim") {
      const sent = JSON.parse(body ?? "{}") as { id?: string; secret?: string };
      if (refuseClaim || !used || claimed || sent.id !== id || sent.secret !== secret) {
        return json({ error: "This code can't be claimed." }, 403);
      }
      claimed = true;
      return json({ ok: true, name: "Mac" });
    }
    if (method === "POST" && url === "/api/pair") {
      return json({ ok: true, name: "iPhone" });
    }
    return json({ ok: true });
  };
  return {
    calls,
    fetch,
    // The signed-in device scans the QR: from then on the status is "used".
    scan: () => void (used = true),
    // The code's five minutes are up: the status says expired.
    expire: () => void (expired = true),
    // The server turns the claim down (for example, its window ran out).
    refuseClaim: () => void (refuseClaim = true),
    id: () => id,
    secret: () => secret,
  };
};

let root: Root | undefined;
let host: HTMLElement | undefined;
let server: ReturnType<typeof make>;
let reload: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  server = make();
  vi.stubGlobal("fetch", server.fetch);
  reload = vi.fn();
  vi.spyOn(window, "location", "get").mockImplementation(
    () =>
      ({
        protocol: "https:",
        hostname: "192.168.1.10",
        port: "5173",
        reload,
      }) as unknown as Location,
  );
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  reload.mockRestore();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<UnpairedPairing />));
  await act(async () => {});
}

const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe("the unpaired pairing page", () => {
  it("makes a pending code, shows its QR, and waits for a scan", async () => {
    await mount();
    expect(server.calls.some((c) => c.method === "POST" && c.url === "/api/phone/pairing")).toBe(true);
    // The QR holds the address with the pending id.
    const qr = document.querySelector('svg[role="img"]');
    expect(qr).not.toBeNull();
    expect(qr!.getAttribute("aria-label")).toContain("signed in");
    expect(document.body.textContent).toContain("Scan this with a device already signed in to wicho");
    expect(document.body.textContent).toContain("Waiting for a scan…");
  });

  it("polls the status while waiting, claims its cookie when it is used, and only then reloads", async () => {
    await mount();
    const first = server.calls.filter((c) => c.url.startsWith("/api/phone/pairing/status")).length;
    expect(first).toBe(0); // the first poll is one second out
    await tick(1000);
    expect(server.calls.filter((c) => c.url.startsWith("/api/phone/pairing/status")).length).toBe(first + 1);
    expect(server.calls.some((c) => c.url === "/api/phone/pairing/claim")).toBe(false);
    server.scan();
    await tick(1000);
    // The claim went out once, with the id and the secret this page got.
    const claims = server.calls.filter((c) => c.method === "POST" && c.url === "/api/phone/pairing/claim");
    expect(claims).toHaveLength(1);
    expect(JSON.parse(claims[0].body!)).toEqual({ id: server.id(), secret: server.secret() });
    expect(document.body.textContent).toContain("Paired. Opening wicho…");
    // The QR stays on screen while the reload is about to fire, so the page
    // never sits on a bare text screen.
    expect(document.querySelector('svg[role="img"]')).not.toBeNull();
    expect(window.location.reload).not.toHaveBeenCalled();
    await tick(1200);
    expect(window.location.reload).toHaveBeenCalled();
  });

  it("shows the error and offers a new code when the claim is refused, and never reloads", async () => {
    await mount();
    server.refuseClaim();
    server.scan();
    await tick(1000);
    expect(server.calls.some((c) => c.method === "POST" && c.url === "/api/phone/pairing/claim")).toBe(true);
    expect(document.body.textContent).toContain("This code can't be claimed.");
    expect(document.body.textContent).not.toContain("Paired. Opening wicho…");
    expect(Array.from(document.querySelectorAll("button")).some((b) => b.textContent === "New code")).toBe(true);
    await tick(3000);
    expect(window.location.reload).not.toHaveBeenCalled();
    // No second claim: a refused claim stays refused until a new code.
    expect(server.calls.filter((c) => c.url === "/api/phone/pairing/claim")).toHaveLength(1);
  });

  it("offers a new code when the code expires", async () => {
    await mount();
    server.expire();
    await tick(1000);
    expect(document.body.textContent).toContain("That code expired");
    const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "New code")!;
    await act(async () => button.click());
    await act(async () => {});
    expect(document.body.textContent).toContain("Waiting for a scan…");
    expect(server.calls.filter((c) => c.method === "POST" && c.url === "/api/phone/pairing").length).toBe(2);
  });

  it("stays paired and reloads when the status flips to expired after a scan", async () => {
    await mount();
    server.scan();
    await tick(1000);
    expect(document.body.textContent).toContain("Paired. Opening wicho…");
    // The code is spent, so the server now answers "expired" — before the
    // 1.2 s reload, that answer must not turn the page into "That code expired".
    server.expire();
    await tick(1000);
    expect(document.body.textContent).not.toContain("That code expired");
    expect(document.body.textContent).toContain("Paired. Opening wicho…");
    await tick(1200);
    expect(window.location.reload).toHaveBeenCalled();
    expect(server.calls.filter((c) => c.url === "/api/phone/pairing/claim")).toHaveLength(1);
  });

  it("keeps polling while the server says the code is alive, even if the page's own clock is far ahead", async () => {
    await mount();
    // The device's clock runs more than five minutes ahead of the server's,
    // so the page's own idea of "now" is past the expiry time the server
    // sent. The server still answers "pending": the code is alive there.
    const ahead = Date.now() + 6 * 60 * 1000;
    vi.setSystemTime(ahead);
    await tick(1000);
    // The first poll landed and the server said "pending". The page must not
    // have decided "expired" from its own clock: no "That code expired", and
    // it is still waiting for a scan.
    expect(document.body.textContent).not.toContain("That code expired");
    expect(document.body.textContent).toContain("Waiting for a scan…");
    // And it keeps polling: a second poll goes out, and a scan that lands
    // after it is still seen.
    await tick(1000);
    expect(server.calls.filter((c) => c.url.startsWith("/api/phone/pairing/status")).length).toBe(2);
    server.scan();
    await tick(1000);
    expect(document.body.textContent).toContain("Paired. Opening wicho…");
  });

  it("pairs by the typed short code as a second option", async () => {
    await mount();
    const input = document.querySelector('input[placeholder="e.g. ABC123"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "ABC123");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Pair")!;
    await act(async () => button.click());
    await act(async () => {});
    expect(server.calls.some((c) => c.method === "POST" && c.url === "/api/pair" && c.body === JSON.stringify({ code: "ABC123" }))).toBe(true);
    expect(document.body.textContent).toContain("Paired iPhone");
  });
});
