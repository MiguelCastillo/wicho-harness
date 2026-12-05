// Paired sessions: devices other than this computer.
//
// The server has no login, and its tools run commands on this computer, so a
// device that isn't this computer has to be paired first. On the computer,
// Settings → Paired sessions shows a pairing: a QR code holding a one-time
// token, and a short code for typing in. The other device opens the QR or
// types the code, trades it for a cookie, and from then on its requests are
// let in. Or the other device shows its own QR, a signed-in device scans it,
// and the other device claims its cookie (see "pending pairings" below).
// Requests from this computer itself need nothing, as before. A request counts
// as coming from this computer only if it arrived over the loopback address
// with no proxy header: a reverse proxy running here (Tailscale serve, say)
// connects from loopback too, but says who it's forwarding for.
//
// Only a hash of each device's cookie is saved, in <data folder>/devices.json,
// so that file alone lets nobody in. Pairing tokens live in memory and are
// good once, for a few minutes. Plain http on a shared network can be sniffed;
// docs/guide.md says what that means.

import { LOOPBACK, otherDevicesAllowed, setOtherDevices } from "../platform/lan.ts";
import { load, save } from "./store.ts";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import * as fsio from "../io/fs.ts";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { dataDir } from "../platform/dataDir.ts";
import { HttpError, type Route, readJson, sendJson } from "../api/http.ts";

export const COOKIE = "llama_mui_device";
// A pairing code works for this long, once.
export const PAIRING_TTL_MS = 5 * 60 * 1000;
const COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;
const MAX_CODES = 10;
// Wrong codes in a row before pairing waits a minute.
const MAX_FAILURES = 10;
const LAST_SEEN_EVERY_MS = 10 * 60 * 1000;

interface Device {
  id: string;
  name: string;
  hash: string; // sha256 of the cookie's secret, hex
  pairedAt: number;
  lastSeen: number;
}

// Read at call time, not at load, so a test can point the home folder elsewhere.
const devicesFile = () => path.join(dataDir(), "devices.json");

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

async function readDevices(): Promise<Device[]> {
  try {
    const raw = JSON.parse(await readFile(devicesFile(), "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

async function writeDevices(devices: Device[]): Promise<void> {
  const file = devicesFile();
  await fsio.mkdir(path.dirname(file), { recursive: true, mode: 0o700 }, { why: "phones.save" });
  // Write-then-rename so a crash mid-write can't leave a truncated file.
  await fsio.write(`${file}.tmp`, JSON.stringify(devices, null, 2) + "\n", { mode: 0o600 }, { why: "phones.save" });
  await fsio.rename(`${file}.tmp`, file, { why: "phones.save" });
}

// Saves run one at a time: two pairings at once must both end up in the file.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

// ---- who is asking ----------------------------------------------------

export function isLocal(req: IncomingMessage): boolean {
  if (req.headers["x-forwarded-for"] || req.headers["forwarded"] || req.headers["x-real-ip"]) return false;
  return LOOPBACK.has(req.socket?.remoteAddress ?? "");
}

function cookieValue(req: IncomingMessage): string | null {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) return rest.join("=") || null;
  }
  return null;
}

const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// The paired device this request's cookie belongs to, if any.
async function deviceOf(req: IncomingMessage): Promise<Device | null> {
  const secret = cookieValue(req);
  if (!secret) return null;
  const hash = sha256(secret);
  const device = (await readDevices()).find((d) => sameHash(d.hash, hash));
  if (device && Date.now() - device.lastSeen > LAST_SEEN_EVERY_MS) {
    await exclusive(async () => {
      const all = await readDevices();
      const d = all.find((x) => x.id === device.id);
      if (d) {
        d.lastSeen = Date.now();
        await writeDevices(all);
      }
    });
  }
  return device ?? null;
}

// Whether a request may use /api: this computer, a paired device, or a device
// that is pairing right now (see isPairing).
export async function isAllowed(req: IncomingMessage): Promise<boolean> {
  return isLocal(req) || (await deviceOf(req)) !== null;
}

// The /api requests an unpaired device may make: the old pairing (a code made
// on the computer), and the pending pairing (a code made by the new device
// itself, which a signed-in device scans, and which the new device then claims
// with its secret). The scan is not on this list: it needs a paired device's
// cookie (or this computer), and the route checks that itself.
export const isPairing = (parts: string[], method: string) => {
  if (method === "POST" && parts.length === 1 && parts[0] === "pair") return true;
  if (parts[0] !== "phone" || parts[1] !== "pairing") return false;
  if (parts.length === 2) return method === "POST";
  if (parts.length !== 3) return false;
  if (parts[2] === "status") return method === "GET";
  return parts[2] === "claim" && method === "POST";
};

// ---- pairing codes ----------------------------------------------------

// sha256 of a pairing (token or short code) → when it stops working.
const codes = new Map<string, number>();
let failures: number[] = [];

// The short code is typed in on the other device, so it uses letters and
// digits that can't be confused: no 0/O, no 1/I.
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const shortCode = () =>
  Array.from(randomBytes(6), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length])
    .join("")
    .toUpperCase();

function newCode(now: number): { token: string; code: string; expiresAt: number } {
  for (const [h, t] of codes) if (t <= now) codes.delete(h);
  if (codes.size >= MAX_CODES) codes.delete(codes.keys().next().value!);
  const token = randomBytes(24).toString("base64url");
  const code = shortCode();
  const expiresAt = now + PAIRING_TTL_MS;
  // The token (in the QR address) and the short code name the same pairing,
  // so both hashes work, and either one used up both.
  codes.set(sha256(token), expiresAt);
  codes.set(sha256(code), expiresAt);
  return { token, code, expiresAt };
}

// True if the token or short code was good; it is used up either way.
function useCode(token: string, now: number): boolean {
  failures = failures.filter((t) => now - t < 60_000);
  if (failures.length >= MAX_FAILURES) throw new HttpError(429, "Too many wrong codes. Wait a minute, then make a new code on your computer.");
  const hash = sha256(token);
  const expiresAt = codes.get(hash);
  codes.delete(hash);
  if (expiresAt === undefined || expiresAt <= now) {
    failures.push(now);
    return false;
  }
  // The pairing is used up: the other spelling of it goes with it.
  for (const [h, t] of codes) if (t === expiresAt) codes.delete(h);
  return true;
}

// ---- pending pairings ---------------------------------------------------
//
// The other way a device pairs: the new device makes its own code and shows it
// as a QR; a device already signed in scans it, which approves the pairing;
// then the new device claims its cookie. The id in the QR is not a secret — the
// scanner's cookie (or being this computer) is what authorizes the scan — so it
// can be made by anyone, and a wrong guess costs nothing: no rate limit. The
// claim needs the secret that only the new device got when it made the code
// (only its hash is kept here), so the cookie goes to the device that showed
// the QR, not to the one that scanned it.

interface PendingPairing {
  expiresAt: number;
  secretHash: string; // sha256 of the secret the new device claims with, hex
  approvedAt?: number; // set by the scan; the claim works only after it
}

const pending = new Map<string, PendingPairing>(); // sha256 of the id → the pairing
const MAX_PENDING = 10;
// Recently claimed codes, so the polling page can still see "used" after the claim.
const usedRecent = new Map<string, number>(); // sha256 of the id → approvedAt
const USED_RECENT_TTL_MS = 60_000;
// After the scan, the new device has this long to claim its cookie.
const CLAIM_TTL_MS = 60_000;

function newPending(now: number): { id: string; secret: string; expiresAt: number } {
  for (const [h, p] of pending) if (p.expiresAt <= now) pending.delete(h);
  if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
  const id = randomBytes(24).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  const expiresAt = now + PAIRING_TTL_MS;
  pending.set(sha256(id), { expiresAt, secretHash: sha256(secret) });
  return { id, secret, expiresAt };
}

// What the new device's page polls: pending, used (approved by a scan, and
// when; the page then claims), or expired.
function pendingStatus(id: string, now: number): { status: "pending" | "used" | "expired"; usedAt?: number } {
  const hash = sha256(id);
  const p = pending.get(hash);
  if (p && p.expiresAt > now) return p.approvedAt === undefined ? { status: "pending" } : { status: "used", usedAt: p.approvedAt };
  const usedAt = usedRecent.get(hash);
  if (usedAt !== undefined && now - usedAt < USED_RECENT_TTL_MS) return { status: "used", usedAt };
  return { status: "expired" };
}

// The scan: true if the pairing is known, unexpired and not approved yet, and
// approves it; false otherwise, so a second scan — the browser retried, or two
// phones — gets 403. It signs nobody in: the new device claims next.
function approvePending(id: string, now: number): boolean {
  const p = pending.get(sha256(id));
  if (!p || p.expiresAt <= now || p.approvedAt !== undefined) return false;
  p.approvedAt = now;
  p.expiresAt = now + CLAIM_TTL_MS;
  return true;
}

// The claim: "ok" uses the pairing up; anything else leaves it as it was, so
// a wrong secret can't spoil the real device's claim.
function claimPending(id: string, secret: string, now: number): "ok" | "unknown" | "not-approved" | "wrong-secret" {
  const hash = sha256(id);
  const p = pending.get(hash);
  if (!p || p.expiresAt <= now) return "unknown";
  if (p.approvedAt === undefined) return "not-approved";
  if (!sameHash(sha256(secret), p.secretHash)) return "wrong-secret";
  pending.delete(hash);
  usedRecent.set(hash, p.approvedAt);
  return "ok";
}

// For tests.
export const _resetPairing = () => {
  codes.clear();
  pending.clear();
  usedRecent.clear();
  failures = [];
};

// ---- the address the server listens on -------------------------------

let listening: AddressInfo | string | null = null;
export const setListenAddress = (a: AddressInfo | string | null) => void (listening = a);

// Whether other devices can reach the server at all: they are allowed (Settings
// → Phone, see lan.ts) and it is listening beyond this computer's loopback.
export function reachable(): boolean {
  if (!otherDevicesAllowed() || !listening || typeof listening === "string") return false;
  return !LOOPBACK.has(listening.address) && listening.address !== "localhost";
}

// This computer's addresses on its networks, to put in the QR code.
export function addresses(): { name: string; address: string }[] {
  const out: { name: string; address: string }[] = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) out.push({ name, address: a.address });
  }
  return out;
}

// What to call a device from its browser, for the list in Settings.
export function nameFor(userAgent: string): string {
  if (/iPhone/i.test(userAgent)) return "iPhone";
  if (/iPad/i.test(userAgent)) return "iPad";
  if (/Android/i.test(userAgent)) return /Mobile/i.test(userAgent) ? "Android phone" : "Android tablet";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "Mac";
  if (/Windows/i.test(userAgent)) return "Windows PC";
  if (/Linux/i.test(userAgent)) return "Linux computer";
  return "Device";
}

// ---- routes -----------------------------------------------------------

const summary = ({ id, name, pairedAt, lastSeen }: Device) => ({ id, name, pairedAt, lastSeen });

// What pairing a device means, however it was authorized: a new entry in the
// device list and the sign-in cookie, for the device making this request.
// Shared by POST /pair and the claim.
async function signDeviceIn(req: IncomingMessage, res: ServerResponse, now: number): Promise<void> {
  const secret = randomBytes(32).toString("base64url");
  const device: Device = {
    id: randomBytes(8).toString("hex"),
    name: nameFor(String(req.headers["user-agent"] ?? "")),
    hash: sha256(secret),
    pairedAt: now,
    lastSeen: now,
  };
  await exclusive(async () => writeDevices([...(await readDevices()), device]));
  res.setHeader("Set-Cookie", `${COOKIE}=${secret}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${COOKIE_MAX_AGE_S}`);
  sendJson(res, 200, { ok: true, name: device.name });
}

// Handles /api/phone (the info route for this computer and a paired device —
// the section in Settings is now "Paired sessions" —; the management routes
// for this computer only), POST /api/pair (anyone, with a code made on the
// computer), the pending pairing (a code made by the new device itself, see
// the pending-pairing section above) and POST /api/phone/sign-out (a paired
// device, by its cookie); returns false for anything else.
//   GET    /phone               → { local, otherDevices, reachable, port, addresses: [{ name, address }], devices }
//   PUT    /phone/other-devices { on } → { otherDevices }; saved, takes effect at once
//   POST   /phone/pairing       → { token, code, expiresAt }; 409 unless reachable
//   POST   /phone/pairing       → { id, secret, expiresAt }; a pending pairing, from a device
//                                  that isn't this computer (see the pending section above)
//   GET    /phone/pairing/status?id=… → { status: "pending" | "used" | "expired" }; "used" = scanned
//   POST   /phone/pairing/scan { id } → approves the pairing, sets no cookie; { ok: true };
//                                  403 without a paired device's cookie (or from this computer)
//   POST   /phone/pairing/claim { id, secret } → sets the claiming device's cookie; { ok: true, name };
//                                  open to unpaired devices; 403 before the scan, after expiry,
//                                  once claimed, or with a wrong secret (the pairing is kept)
//   DELETE /phone/devices/<id>  → { id }; that device is signed out
//   POST   /phone/sign-out      → { ok: true }; the device this cookie belongs to is
//                                  signed out; 403 without a paired device's cookie
//   POST   /pair { token }      → sets the device cookie; { ok: true, name }
//   POST   /pair { code }       → same as token
export async function pairedSessionRoutes({ req, res, parts, method, search }: Route, now = Date.now()): Promise<boolean> {
  if (parts[0] === "pair") {
    if (!isPairing(parts, method)) return false;
    const body = await readJson(req);
    // The QR opens the address with the token; the other device types the
    // short code. Either one pairs it, and either one uses up the pairing.
    const presented = typeof body.token === "string" ? body.token : typeof body.code === "string" ? body.code : null;
    if (presented === null || !useCode(presented, now)) {
      throw new HttpError(403, "That code didn't work. It may have expired or been used already: make a new one on your computer.");
    }
    await signDeviceIn(req, res, now);
    return true;
  }

  // The pending pairing: the new device makes the code and shows it as a QR.
  // The id is not a secret (the scanner's cookie is what authorizes), so
  // making one is open to anyone; the secret in the answer goes only to the
  // device that asked, and is what it claims its cookie with.
  if (parts[0] === "phone" && parts[1] === "pairing" && parts.length === 2 && method === "POST" && !isLocal(req)) {
    sendJson(res, 200, newPending(now));
    return true;
  }
  // The new device's page polls this while it waits for the scan.
  if (parts[0] === "phone" && parts[1] === "pairing" && parts.length === 3 && parts[2] === "status" && method === "GET") {
    const id = new URL("http://x" + search).searchParams.get("id");
    if (typeof id !== "string" || !id) throw new HttpError(400, "id is required");
    sendJson(res, 200, pendingStatus(id, now));
    return true;
  }
  // The scan: a device already signed in (its cookie) or this computer opens
  // the QR. It approves the pending pairing; the scanner gets no cookie.
  if (parts[0] === "phone" && parts[1] === "pairing" && parts.length === 3 && parts[2] === "scan" && method === "POST") {
    if (!(isLocal(req) || (await deviceOf(req)) !== null)) {
      throw new HttpError(403, "Only a device already signed in to wicho can scan this");
    }
    const body = await readJson(req);
    const id = typeof body.id === "string" ? body.id : null;
    if (id === null || !approvePending(id, now)) {
      throw new HttpError(403, "That code didn't work. It may have expired or been used already: make a new one on the device showing the QR.");
    }
    sendJson(res, 200, { ok: true });
    return true;
  }
  // The claim: the new device, once its page sees "used", trades the secret it
  // got with the code for its own cookie. Works once.
  if (parts[0] === "phone" && parts[1] === "pairing" && parts.length === 3 && parts[2] === "claim" && method === "POST") {
    const body = await readJson(req);
    const id = typeof body.id === "string" ? body.id : null;
    const secret = typeof body.secret === "string" ? body.secret : null;
    const result = id === null || secret === null ? "wrong-secret" : claimPending(id, secret, now);
    if (result === "not-approved") throw new HttpError(403, "This code hasn't been scanned yet. Scan it with a device already signed in to wicho.");
    if (result !== "ok") {
      throw new HttpError(403, "That code didn't work. It may have expired or been used already: make a new one.");
    }
    await signDeviceIn(req, res, now);
    return true;
  }

  if (parts[0] !== "phone") return false;

  // A paired device signing itself out: not this computer's job, so it is not
  // behind the local check, but the cookie must name a paired device.
  if (parts.length === 2 && parts[1] === "sign-out" && method === "POST") {
    const device = await deviceOf(req);
    if (!device) throw new HttpError(403, "This device isn't signed in");
    await exclusive(async () => {
      const all = await readDevices();
      await writeDevices(all.filter((d) => d.id !== device.id));
    });
    // Drop the cookie so the browser stops sending it.
    res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
    sendJson(res, 200, { ok: true });
    return true;
  }

  // A paired phone (let in by its cookie at the /api gate) may read the info:
  // the answer's local flag is false for it, so it draws the sign-out page.
  if (parts.length === 1 && method === "GET") {
    const port = typeof listening === "object" && listening ? listening.port : 0;
    sendJson(res, 200, { local: isLocal(req), otherDevices: otherDevicesAllowed(), reachable: reachable(), port, addresses: addresses(), devices: (await readDevices()).map(summary) });
    return true;
  }

  // Managing devices is for the person at this computer; a paired phone can't
  // pair more phones or sign others out.
  if (!isLocal(req)) throw new HttpError(403, "Pairing is set up on the computer running wicho");

  if (parts.length === 2 && parts[1] === "other-devices" && method === "PUT") {
    const body = await readJson(req);
    if (typeof body.on !== "boolean") throw new HttpError(400, "on must be true or false");
    const store = await load();
    store.otherDevices = body.on;
    await save(store);
    setOtherDevices(body.on);
    sendJson(res, 200, { otherDevices: body.on });
    return true;
  }
  if (parts.length === 2 && parts[1] === "pairing" && method === "POST") {
    if (!reachable()) {
      throw new HttpError(409, "Other devices can't connect yet. Turn on \"Let other devices connect\" in Settings → Phone, then try again.");
    }
    sendJson(res, 200, newCode(now));
    return true;
  }
  if (parts.length === 3 && parts[1] === "devices" && method === "DELETE") {
    const id = parts[2];
    const gone = await exclusive(async () => {
      const all = await readDevices();
      if (!all.some((d) => d.id === id)) return false;
      await writeDevices(all.filter((d) => d.id !== id));
      return true;
    });
    if (!gone) throw new HttpError(404, "No such device");
    sendJson(res, 200, { id });
    return true;
  }
  return false;
}
