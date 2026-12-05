import type { IncomingMessage, ServerResponse } from "node:http";
import { dataDir } from "../platform/dataDir.ts";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests never touch the real the data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const pairedSessions = await import("../sessions/pairedSessions.ts");
const { setOtherDevices, otherDevicesAllowed } = await import("../platform/lan.ts");
const { COOKIE, PAIRING_TTL_MS, _resetPairing, isAllowed, isLocal, isPairing, nameFor, pairedSessionRoutes, setListenAddress } = pairedSessions;

const LAN = "192.168.1.50";
const request = (parts: string[], method: string, opts: { from?: string; cookie?: string; body?: unknown; headers?: object } = {}) => {
  const req = Object.assign(Readable.from(opts.body === undefined ? [] : [Buffer.from(JSON.stringify(opts.body))]), {
    method,
    headers: { ...(opts.cookie ? { cookie: opts.cookie } : {}), "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)", ...opts.headers },
    socket: { remoteAddress: opts.from ?? "127.0.0.1" },
  }) as unknown as IncomingMessage;
  const sent: { status: number; text: string; cookie?: string } = { status: 200, text: "" };
  const res = {
    statusCode: 200,
    setHeader: (n: string, v: string) => void (n === "Set-Cookie" && (sent.cookie = v)),
    end: (t: string) => {
      sent.status = res.statusCode;
      sent.text = t;
    },
  };
  return { req, res: res as unknown as ServerResponse, sent, parts, method };
};

const run = async (parts: string[], method: string, opts: { from?: string; cookie?: string; body?: unknown; search?: string; headers?: object } = {}, now?: number) => {
  const { search, ...rest } = opts;
  const r = request(parts, method, rest);
  try {
    await pairedSessionRoutes({ ...r, search: search ?? "" }, now);
  } catch (e: any) {
    return { status: e.status as number, body: { error: e.message }, cookie: undefined as string | undefined };
  }
  return { status: r.sent.status, body: r.sent.text ? JSON.parse(r.sent.text) : null, cookie: r.sent.cookie };
};

// Pairs a phone and returns the cookie it would send back.
async function pair(now = Date.now()) {
  const { body } = await run(["phone", "pairing"], "POST", {}, now);
  const done = await run(["pair"], "POST", { from: LAN, body: { token: body.token } }, now);
  expect(done.status).toBe(200);
  return done.cookie!.split(";")[0];
}

beforeEach(() => {
  _resetPairing();
  setOtherDevices(true);
  setListenAddress({ address: "::", family: "IPv6", port: 5173 });
});

describe("who counts as this computer", () => {
  it("is loopback with no proxy header", () => {
    expect(isLocal(request([], "GET").req)).toBe(true);
    expect(isLocal(request([], "GET", { from: "::1" }).req)).toBe(true);
    expect(isLocal(request([], "GET", { from: LAN }).req)).toBe(false);
    // A proxy on this computer connects from loopback but says who it forwards for.
    expect(isLocal(request([], "GET", { headers: { "x-forwarded-for": LAN } }).req)).toBe(false);
  });

  it("lets this computer in without a cookie, and other devices only with a paired one", async () => {
    expect(await isAllowed(request([], "GET").req)).toBe(true);
    expect(await isAllowed(request([], "GET", { from: LAN }).req)).toBe(false);
    const cookie = await pair();
    expect(await isAllowed(request([], "GET", { from: LAN, cookie }).req)).toBe(true);
    expect(await isAllowed(request([], "GET", { from: LAN, cookie: `${COOKIE}=guess` }).req)).toBe(false);
  });
});

describe("pairing", () => {
  it("gives a code once: it works one time and then not again", async () => {
    const { body } = await run(["phone", "pairing"], "POST");
    const first = await run(["pair"], "POST", { from: LAN, body: { token: body.token } });
    expect(first.status).toBe(200);
    expect(first.cookie).toMatch(new RegExp(`^${COOKIE}=[\\w-]{40,}; Path=/; HttpOnly; SameSite=Strict`));
    expect((await run(["pair"], "POST", { from: LAN, body: { token: body.token } })).status).toBe(403);
  });

  it("pairs by the short code the same way as by the token", async () => {
    const { body } = await run(["phone", "pairing"], "POST");
    const done = await run(["pair"], "POST", { from: LAN, body: { code: body.code } });
    expect(done.status).toBe(200);
    expect(done.cookie).toMatch(new RegExp(`^${COOKIE}=[\\w-]{40,}; Path=/; HttpOnly; SameSite=Strict`));
    // The code and the token name the same pairing: the token is used up too.
    expect((await run(["pair"], "POST", { from: LAN, body: { token: body.token } })).status).toBe(403);
  });

  it("refuses a wrong short code", async () => {
    const { body } = await run(["phone", "pairing"], "POST");
    const wrong = body.code.slice(0, 5) + (body.code[5] === "A" ? "B" : "A");
    expect((await run(["pair"], "POST", { from: LAN, body: { code: wrong } })).status).toBe(403);
    // The pairing survived the wrong guess: the real code still works.
    expect((await run(["pair"], "POST", { from: LAN, body: { code: body.code } })).status).toBe(200);
  });

  it("makes a short code of six letters with no 0, O, 1 or I", async () => {
    for (let i = 0; i < 20; i++) {
      const { body } = await run(["phone", "pairing"], "POST");
      expect(body.code).toMatch(/^[2-9A-HJ-NP-Z]{6}$/);
    }
  });

  it("stops a code after five minutes", async () => {
    const t0 = Date.now();
    const { body } = await run(["phone", "pairing"], "POST", {}, t0);
    const late = await run(["pair"], "POST", { from: LAN, body: { token: body.token } }, t0 + PAIRING_TTL_MS + 1);
    expect(late.status).toBe(403);
    expect(late.body.error).toContain("make a new one");
  });

  it("refuses a wrong code, and waits after too many", async () => {
    for (let i = 0; i < 10; i++) expect((await run(["pair"], "POST", { from: LAN, body: { token: `nope${i}` } })).status).toBe(403);
    const { body } = await run(["phone", "pairing"], "POST");
    expect((await run(["pair"], "POST", { from: LAN, body: { token: body.token } })).status).toBe(429);
  });

  it("saves only a hash of the cookie, in a private file", async () => {
    const cookie = await pair();
    const file = path.join(dataDir(home.dir), "devices.json");
    const text = await readFile(file, "utf8");
    expect(text).not.toContain(cookie.split("=")[1]);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("names the device from its browser", async () => {
    await pair();
    const { body } = await run(["phone"], "GET");
    expect(body.devices.at(-1).name).toBe("iPhone");
    expect(nameFor("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile")).toBe("Android phone");
  });

  it("only makes codes while other devices are allowed to connect", async () => {
    setOtherDevices(false);
    const r = await run(["phone", "pairing"], "POST");
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("Let other devices connect");
  });

  it("only makes codes while the server is listening beyond this computer", async () => {
    setListenAddress({ address: "127.0.0.1", family: "IPv4", port: 5173 });
    const r = await run(["phone", "pairing"], "POST");
    expect(r.status).toBe(409);
  });

  it("turns other devices on and off from this computer, and says so", async () => {
    setOtherDevices(false);
    expect((await run(["phone"], "GET")).body.otherDevices).toBe(false);
    const on = await run(["phone", "other-devices"], "PUT", { body: { on: true } });
    expect(on.status).toBe(200);
    expect(otherDevicesAllowed()).toBe(true);
    expect((await run(["phone"], "GET")).body).toMatchObject({ otherDevices: true, reachable: true });
    await run(["phone", "other-devices"], "PUT", { body: { on: false } });
    expect(otherDevicesAllowed()).toBe(false);
    expect((await run(["phone"], "GET")).body.reachable).toBe(false);
  });

  it("refuses a bad value, and any change from another device", async () => {
    expect((await run(["phone", "other-devices"], "PUT", { body: { on: "yes" } })).status).toBe(400);
    expect((await run(["phone", "other-devices"], "PUT", { from: LAN, body: { on: false } })).status).toBe(403);
    expect(otherDevicesAllowed()).toBe(true);
  });
});

describe("a paired phone reading the info", () => {
  it("gets 200 with local false, from the LAN", async () => {
    const cookie = await pair();
    const r = await run(["phone"], "GET", { from: LAN, cookie });
    expect(r.status).toBe(200);
    expect(r.body.local).toBe(false);
    expect(r.body.devices).toBeDefined();
  });

  it("is refused at the gate without a cookie", async () => {
    // A LAN request with no cookie is refused before it reaches the route:
    // isAllowed is false, so the /api gate answers 401.
    expect(await isAllowed(request([], "GET", { from: LAN }).req)).toBe(false);
  });

  it("stays refused for management routes even with a cookie", async () => {
    const cookie = await pair();
    expect((await run(["phone", "other-devices"], "PUT", { from: LAN, cookie, body: { on: true } })).status).toBe(403);
    expect((await run(["phone", "devices", "some-id"], "DELETE", { from: LAN, cookie })).status).toBe(403);
  });
});

describe("managing devices", () => {
  it("is for this computer only", async () => {
    const cookie = await pair();
    // Not even a paired phone.
    expect((await run(["phone", "other-devices"], "PUT", { from: LAN, cookie, body: { on: false } })).status).toBe(403);
    // A paired phone can still read the info; the answer says it is not local.
    expect((await run(["phone"], "GET", { from: LAN, cookie })).body.local).toBe(false);
  });

  it("says whether the page's own connection is this computer", async () => {
    expect((await run(["phone"], "GET")).body.local).toBe(true);
    expect((await run(["phone"], "GET", { from: "::1" })).body.local).toBe(true);
    // A request from a LAN address is refused before it can answer, so the
    // false side is checked on the signal itself.
    expect(isLocal(request([], "GET", { from: LAN }).req)).toBe(false);
  });

  it("signs a device out when it's removed", async () => {
    const cookie = await pair();
    const { body } = await run(["phone"], "GET");
    const id = body.devices.at(-1).id;
    expect(await isAllowed(request([], "GET", { from: LAN, cookie }).req)).toBe(true);
    expect((await run(["phone", "devices", id], "DELETE")).status).toBe(200);
    expect(await isAllowed(request([], "GET", { from: LAN, cookie }).req)).toBe(false);
    expect((await run(["phone", "devices", id], "DELETE")).status).toBe(404);
  });

  it("lets a paired phone sign itself out, from anywhere, by its cookie", async () => {
    const cookie = await pair();
    const { body } = await run(["phone"], "GET");
    const id = body.devices.at(-1).id;
    // The point: it is not behind the "this computer" check, so a LAN request works.
    const out = await run(["phone", "sign-out"], "POST", { from: LAN, cookie });
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ ok: true });
    // The cookie is expired so the browser drops it.
    expect(out.cookie).toBe(`${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
    expect(await isAllowed(request([], "GET", { from: LAN, cookie }).req)).toBe(false);
    expect((await run(["phone"], "GET")).body.devices.some((d: { id: string }) => d.id === id)).toBe(false);
  });

  it("refuses sign-out without a paired device's cookie", async () => {
    expect((await run(["phone", "sign-out"], "POST", { from: LAN })).status).toBe(403);
    expect((await run(["phone", "sign-out"], "POST", { from: LAN, cookie: `${COOKIE}=guess` })).status).toBe(403);
    // Even from this computer, without a cookie it is refused: the cookie names the device.
    expect((await run(["phone", "sign-out"], "POST")).status).toBe(403);
  });
});

describe("the pending pairing (the new device shows the QR)", () => {
  // The new device makes a code: anyone may, it is not a secret.
  const makePending = (from?: string, now?: number) => run(["phone", "pairing"], "POST", { from }, now);
  const status = (id: string, now?: number) => run(["phone", "pairing", "status"], "GET", { search: `?id=${id}` }, now);

  it("makes a pending code for a device that isn't this computer, and this computer keeps the old route", async () => {
    const { body } = await makePending(LAN);
    expect(body.id).toMatch(/^[\w-]{30,}$/);
    expect(body.expiresAt).toBeGreaterThan(Date.now());
    // This computer still gets the computer-made pairing (token and short code).
    const local = await run(["phone", "pairing"], "POST");
    expect(local.body.token).toBeDefined();
    expect(local.body.code).toBeDefined();
  });

  const scan = (id: string, cookie?: string, now?: number) => run(["phone", "pairing", "scan"], "POST", { from: LAN, cookie, body: { id } }, now);
  const claim = (body: unknown, now?: number, headers?: object) => run(["phone", "pairing", "claim"], "POST", { from: LAN, body, headers }, now);
  const deviceCount = async () => (await run(["phone"], "GET")).body.devices.length;

  it("hands the secret only to the device that made the code", async () => {
    const { body } = await makePending(LAN);
    expect(body.secret).toMatch(/^[\w-]{40,}$/);
    // The status the scanner (or anyone) can read never carries it.
    expect(JSON.stringify((await status(body.id)).body)).not.toContain(body.secret);
  });

  it("the status goes pending, then used, then the code is gone", async () => {
    const { body } = await makePending(LAN);
    expect((await status(body.id)).body).toEqual({ status: "pending" });
    // A paired device scans: the code is approved.
    const scanner = await pair();
    expect((await scan(body.id, scanner)).status).toBe(200);
    expect((await status(body.id)).body.status).toBe("used");
    // Approved already: a second scan is refused.
    expect((await scan(body.id, scanner)).status).toBe(403);
    // Still "used" once claimed, so the polling page doesn't see "expired".
    expect((await claim({ id: body.id, secret: body.secret })).status).toBe(200);
    expect((await status(body.id)).body.status).toBe("used");
  });

  it("a scan approves the code but sets no cookie and adds no device", async () => {
    const { body } = await makePending(LAN);
    // A phone that is already signed in (its own cookie) scans the QR.
    const scanner = await pair();
    const before = await deviceCount();
    const r = await scan(body.id, scanner);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true });
    expect(r.cookie).toBeUndefined();
    expect(await deviceCount()).toBe(before);
  });

  it("a claim before the scan is 403, and the code still works after", async () => {
    const { body } = await makePending(LAN);
    const early = await claim({ id: body.id, secret: body.secret });
    expect(early.status).toBe(403);
    expect(early.cookie).toBeUndefined();
    expect(early.body.error).toContain("hasn't been scanned");
    expect((await status(body.id)).body).toEqual({ status: "pending" });
    expect((await scan(body.id, await pair())).status).toBe(200);
    expect((await claim({ id: body.id, secret: body.secret })).status).toBe(200);
  });

  it("a claim with a wrong or missing secret is 403, and the right one still works after", async () => {
    const { body } = await makePending(LAN);
    await scan(body.id, await pair());
    const before = await deviceCount();
    const wrong = await claim({ id: body.id, secret: "guess" });
    expect(wrong.status).toBe(403);
    expect(wrong.cookie).toBeUndefined();
    expect((await claim({ id: body.id })).status).toBe(403);
    expect(await deviceCount()).toBe(before);
    expect((await claim({ id: body.id, secret: body.secret })).status).toBe(200);
  });

  it("a claim after the scan signs in the claiming device, named from its own browser", async () => {
    const { body } = await makePending(LAN);
    // The scanner is an iPhone; the device that showed the QR is a Mac.
    await scan(body.id, await pair());
    const before = await deviceCount();
    const mac = { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)" };
    const r = await claim({ id: body.id, secret: body.secret }, undefined, mac);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, name: "Mac" });
    expect(r.cookie).toMatch(new RegExp(`^${COOKIE}=[\\w-]{40,}; Path=/; HttpOnly; SameSite=Strict`));
    expect(await deviceCount()).toBe(before + 1);
    expect((await run(["phone"], "GET")).body.devices.at(-1).name).toBe("Mac");
    // The new cookie works: the device can use the api.
    expect(await isAllowed(request([], "GET", { from: LAN, cookie: r.cookie!.split(";")[0] }).req)).toBe(true);
  });

  it("a second claim is 403", async () => {
    const { body } = await makePending(LAN);
    await scan(body.id, await pair());
    expect((await claim({ id: body.id, secret: body.secret })).status).toBe(200);
    const again = await claim({ id: body.id, secret: body.secret });
    expect(again.status).toBe(403);
    expect(again.cookie).toBeUndefined();
  });

  it("a claim after the code expires is 403", async () => {
    const t0 = Date.now();
    const { body } = await makePending(LAN, t0);
    await scan(body.id, await pair(t0), t0);
    // After the scan, the claim has a minute; well past it, it is refused.
    const late = await claim({ id: body.id, secret: body.secret }, t0 + PAIRING_TTL_MS + 1);
    expect(late.status).toBe(403);
    expect(late.cookie).toBeUndefined();
    // Unscanned, the code itself runs out too.
    const other = await makePending(LAN, t0);
    expect((await claim({ id: other.body.id, secret: other.body.secret }, t0 + PAIRING_TTL_MS + 1)).status).toBe(403);
  });

  it("lets an unpaired device make, poll and claim a code, but not scan one", () => {
    expect(isPairing(["phone", "pairing"], "POST")).toBe(true);
    expect(isPairing(["phone", "pairing", "status"], "GET")).toBe(true);
    expect(isPairing(["phone", "pairing", "claim"], "POST")).toBe(true);
    expect(isPairing(["phone", "pairing", "claim"], "GET")).toBe(false);
    expect(isPairing(["phone", "pairing", "scan"], "POST")).toBe(false);
  });

  it("a scan with no cookie and not from this computer is 403", async () => {
    const { body } = await makePending(LAN);
    const r = await run(["phone", "pairing", "scan"], "POST", { from: LAN, body: { id: body.id } });
    expect(r.status).toBe(403);
    expect(r.body.error).toContain("already signed in");
    // The code survived: it is still pending.
    expect((await status(body.id)).body).toEqual({ status: "pending" });
  });

  it("this computer may scan without a cookie", async () => {
    const { body } = await makePending(LAN);
    const scan = await run(["phone", "pairing", "scan"], "POST", { body: { id: body.id } });
    expect(scan.status).toBe(200);
    expect(scan.body.ok).toBe(true);
  });

  it("stops a pending code after five minutes", async () => {
    const t0 = Date.now();
    const { body } = await makePending(LAN, t0);
    expect((await status(body.id, t0 + PAIRING_TTL_MS + 1)).body).toEqual({ status: "expired" });
    expect((await run(["phone", "pairing", "scan"], "POST", { from: LAN, body: { id: body.id } }, t0 + PAIRING_TTL_MS + 1)).status).toBe(403);
  });

  it("refuses an unknown id", async () => {
    expect((await status("nope")).body).toEqual({ status: "expired" });
    expect((await run(["phone", "pairing", "scan"], "POST", { from: LAN, body: { id: "nope" } })).status).toBe(403);
  });

  it("the status route wants an id", async () => {
    expect((await run(["phone", "pairing", "status"], "GET", {})).status).toBe(400);
  });
});
