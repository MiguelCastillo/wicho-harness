import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";

// basalt, a local inference engine speaking llama.cpp's chat protocol, is its
// own stored connection kind: it saves and reads back with its kind intact,
// and a kind the server doesn't know is still refused.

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

const { load } = await import("../sessions/store.ts");
const { connectorRoutes, kindOf } = await import("../models/connectors.ts");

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

it("saves a basalt connector and reads it back with its kind intact", async () => {
  const added = await invoke(["connectors"], "POST", { name: "basalt", url: "http://192.168.1.76:5181/", kind: "basalt" });
  expect(added.status).toBe(201);
  expect(added.body.kind).toBe("basalt");
  expect(added.body.url).toBe("http://192.168.1.76:5181");

  const list = await invoke(["connectors"], "GET");
  expect(list.body.connectors).toHaveLength(1);
  expect(list.body.connectors[0].kind).toBe("basalt");

  // And what was saved is what comes back from the settings file.
  const saved = (await load()).connectors;
  expect(saved).toHaveLength(1);
  expect(saved[0].kind).toBe("basalt");
});

it("still refuses a kind it doesn't know", async () => {
  await expect(invoke(["connectors"], "POST", { name: "x", url: "http://127.0.0.1:1", kind: "gemini" })).rejects.toThrow(
    /kind must be "llama", "anthropic" or "basalt"/,
  );
});

it("reads a connector with no kind as llama, and keeps basalt's own", () => {
  expect(kindOf({})).toBe("llama");
  expect(kindOf({ kind: "basalt" })).toBe("basalt");
});