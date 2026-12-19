import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";

// Detection when a connection is tested (POST /api/connectors/test): the probe
// also reads the server's GET /health. basalt identifies itself there
// ({"service": "basalt", ...}); a plain llama.cpp server does not, so its
// health answer reads as "llama". The result carries serverKind so the
// add/edit form can offer a kind switch; a health that says nothing (unreach-
// able, a bad status, a body that isn't JSON) says nothing — it never fails
// the test and never suggests a kind. Anthropic's API has no local server:
// its test never asks a health.

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests write their own settings.json, never the real one.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

// The fake network, routed on the URL: /v1/models always answers with two
// models; /health answers whatever the test set for that server. Every URL
// asked is recorded, so a test can say the probe never asked a health.
const net = vi.hoisted(() => {
  const calls: string[] = [];
  const health: Record<string, { status?: number; body?: unknown; network?: boolean; notJson?: boolean }> = {};
  const fetchMock = async (url: string) => {
    calls.push(url);
    if (url.endsWith("/v1/models")) {
      return { ok: true, status: 200, statusText: "OK", json: async () => ({ data: [{}, {}] }) };
    }
    const answer = health[url.replace(/\/health$/, "")] ?? {};
    if (answer.network) throw Object.assign(new Error("refused"), { cause: { code: "ECONNREFUSED" } });
    const status = answer.status ?? 200;
    return {
      ok: status < 400,
      status,
      statusText: "OK",
      json: async () => {
        if (answer.notJson) throw new Error("Unexpected token");
        return answer.body;
      },
    };
  };
  return { calls, health, fetchMock };
});
vi.mock("../io/fetch.ts", () => ({ auditedFetch: net.fetchMock }));

const { connectorRoutes } = await import("../models/connectors.ts");
const { load } = await import("../sessions/store.ts");

const invoke = async (parts: string[], method: string, body?: unknown) => {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method,
    headers: {},
  }) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, on() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  await connectorRoutes({ req, res, parts, method, search: "" } as any);
  return { status: res.statusCode, body: text ? JSON.parse(text) : {} };
};

const test = (input: object) => invoke(["connectors", "test"], "POST", input);

it("reports basalt when a tested server's health identifies it", async () => {
  net.health["http://basalt.test"] = { body: { service: "basalt", status: "ok" } };
  const r = await test({ url: "http://basalt.test", kind: "llama" });
  expect(r.body).toEqual({ ok: true, models: 2, serverKind: "basalt" });
});

it("reports llama when the health answers without basalt's field", async () => {
  net.health["http://llamacpp.test"] = { body: {} };
  const r = await test({ url: "http://llamacpp.test", kind: "llama" });
  expect(r.body).toEqual({ ok: true, models: 2, serverKind: "llama" });
});

it("tests a basalt-kind connector the same way", async () => {
  net.health["http://basalt.test2"] = { body: { service: "basalt" } };
  const r = await test({ url: "http://basalt.test2", kind: "basalt" });
  expect(r.body).toEqual({ ok: true, models: 2, serverKind: "basalt" });
});

it("a health that says nothing never fails the test and never suggests a kind", async () => {
  net.health["http://down.test"] = { network: true };
  net.health["http://grumpy.test"] = { status: 404 };
  net.health["http://opaque.test"] = { notJson: true };
  for (const host of ["http://down.test", "http://grumpy.test", "http://opaque.test"]) {
    const r = await test({ url: host, kind: "llama" });
    expect(r.body).toEqual({ ok: true, models: 2 });
    expect(r.body.serverKind).toBeUndefined();
  }
});

it("Anthropic's test never asks a health", async () => {
  const before = net.calls.length;
  const r = await test({ kind: "anthropic" });
  expect(r.body).toEqual({ ok: true, models: 2 });
  expect(net.calls.slice(before)).toEqual(["https://api.anthropic.com/v1/models"]);
});

it("an edit saves the kind the user confirmed, and keeps it when the next save carries none", async () => {
  const added = await invoke(["connectors"], "POST", { name: "basalt", url: "http://192.168.1.76:5181", kind: "llama" });
  expect(added.body.kind).toBe("llama");
  const id = added.body.id;

  // The form sends the new kind only after the user pressed the offer's button.
  const switched = await invoke(["connectors", id], "PUT", { url: "http://192.168.1.76:5181", kind: "basalt" });
  expect(switched.status).toBe(200);
  expect(switched.body.kind).toBe("basalt");
  expect((await load()).connectors[0].kind).toBe("basalt");

  // A later save without a kind leaves it alone; an unknown one is refused.
  const kept = await invoke(["connectors", id], "PUT", { url: "http://192.168.1.76:5181" });
  expect(kept.body.kind).toBe("basalt");
  await expect(invoke(["connectors", id], "PUT", { url: "http://192.168.1.76:5181", kind: "gemini" })).rejects.toThrow(
    /kind must be "llama", "anthropic" or "basalt"/,
  );
});