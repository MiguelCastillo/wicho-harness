import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests must never touch the real the data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { track } = await import("../platform/upstreamLog.ts");

// Streaming a reply through a pipeline puts about 7 "close" handlers of Node's
// own on an HTTP/2 response, plus the 4 the proxies add: 11 passed the default
// limit of 10 and printed a false "possible memory leak" warning.
describe("a proxied reply's response", () => {
  it("allows more close handlers than Node's default of 10", () => {
    const res = Object.assign(new EventEmitter(), { writableFinished: false });
    expect(res.getMaxListeners()).toBe(10);
    track({ method: "POST", headers: {} } as any, res as any, "test", "/v1/messages");
    expect(res.getMaxListeners()).toBeGreaterThanOrEqual(20);
  });
});
