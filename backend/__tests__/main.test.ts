import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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

const { createApp, resolveInside } = await import("../api/main.ts");
type AppServer = import("../api/main.ts").AppServer;

// A built client in a temp folder, with a file outside it that must never be served.
const root = realpathSync(mkdtempSync(path.join(tmpdir(), "wicho-dist-")));
const dist = path.join(root, "dist");
mkdirSync(path.join(dist, "assets"), { recursive: true });
writeFileSync(path.join(dist, "index.html"), "<html>the app</html>");
writeFileSync(path.join(dist, "assets", "app-abc123.js"), "console.log(1)");
writeFileSync(path.join(dist, "assets", "app-abc123.css"), "body{}");
writeFileSync(path.join(dist, "favicon.svg"), "<svg/>");
writeFileSync(path.join(root, "secret.txt"), "TOP SECRET");

// A raw request, so the path reaches the server as written (fetch would tidy "..").
function get(port: number, rawPath: string, opts: { method?: string; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; headers: Record<string, any>; body: string }>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path: rawPath, method: opts.method ?? "GET", headers: opts.headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function listen(server: AppServer): Promise<number> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as AddressInfo).port;
}

describe("static files", () => {
  let server: AppServer;
  let port: number;
  beforeAll(async () => {
    server = createApp(dist);
    port = await listen(server);
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("serves the page with no-cache", async () => {
    const r = await get(port, "/");
    expect(r.status).toBe(200);
    expect(r.body).toBe("<html>the app</html>");
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(r.headers["cache-control"]).toBe("no-cache");
  });

  it("serves hashed assets as immutable, with the right type", async () => {
    const js = await get(port, "/assets/app-abc123.js");
    expect(js.status).toBe(200);
    expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(js.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect((await get(port, "/assets/app-abc123.css")).headers["content-type"]).toBe("text/css; charset=utf-8");
    expect((await get(port, "/favicon.svg")).headers["content-type"]).toBe("image/svg+xml");
  });

  it("falls back to the page for a path that isn't a file, but 404s a missing asset", async () => {
    const r = await get(port, "/some/route?x=1");
    expect(r.status).toBe(200);
    expect(r.body).toBe("<html>the app</html>");
    expect(r.headers["cache-control"]).toBe("no-cache");
    expect((await get(port, "/assets/gone-1.js")).status).toBe(404);
  });

  it("answers HEAD with headers and no body", async () => {
    const r = await get(port, "/assets/app-abc123.js", { method: "HEAD" });
    expect(r.status).toBe(200);
    expect(r.body).toBe("");
    expect(r.headers["content-length"]).toBe("14");
  });

  it("refuses other methods", async () => {
    expect((await get(port, "/", { method: "POST" })).status).toBe(405);
  });

  it("never serves anything outside dist", async () => {
    for (const p of ["/../secret.txt", "/..%2fsecret.txt", "/%2e%2e/secret.txt", "/%2e%2e%2fsecret.txt", "/assets/../../secret.txt", "/assets/%2e%2e/%2e%2e/secret.txt", "//etc/passwd", "/%2fetc/passwd", "/..\\secret.txt", "/%5c..%5csecret.txt", "/a%00b", "/%zz"]) {
      const r = await get(port, p);
      expect(r.body, p).not.toContain("TOP SECRET");
      expect(r.body, p).not.toContain("root:");
      expect([200, 400, 404], p).toContain(r.status);
    }
    expect((await get(port, "/a%00b")).status).toBe(400);
  });

  it("resolves only to paths inside dist", () => {
    expect(resolveInside(dist, "/assets/app-abc123.js")).toBe(path.join(dist, "assets", "app-abc123.js"));
    expect(resolveInside(dist, "/%2e%2e/secret.txt")).toBe(path.join(dist, "secret.txt")); // clamped to dist
    expect(resolveInside(dist, "/a%00b")).toBeNull();
  });
});

describe("a missing build", () => {
  it("says to run the build", async () => {
    const server = createApp(path.join(root, "nope"));
    const port = await listen(server);
    try {
      const r = await get(port, "/");
      expect(r.status).toBe(503);
      expect(r.body).toContain("vite build");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("/api", () => {
  let server: AppServer;
  let port: number;
  beforeAll(async () => {
    server = createApp(dist);
    port = await listen(server);
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("reaches the handler with the /api prefix stripped (from this computer)", async () => {
    const r = await get(port, "/api/sessions");
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toBeInstanceOf(Array);
    expect(r.headers["content-type"]).toBe("application/json");
    // An unknown route is the handler's own 404, not the page.
    const nope = await get(port, "/api/nothing-here");
    expect(nope.status).toBe(404);
    expect(JSON.parse(nope.body)).toEqual({ error: "Not found" });
  });

  it("is not the page: /apiary falls back to the app", async () => {
    expect((await get(port, "/apiary")).body).toBe("<html>the app</html>");
  });

  it("refuses a request that isn't from this computer and isn't paired", async () => {
    const r = await get(port, "/api/sessions", { headers: { "x-forwarded-for": "192.168.1.50" } });
    expect(r.status).toBe(401);
    expect(JSON.parse(r.body).reason).toBe("unpaired");
  });

  it("refuses a cross-site request", async () => {
    const r = await get(port, "/api/sessions", { headers: { "sec-fetch-site": "cross-site" } });
    expect(r.status).toBe(403);
  });
});

// On https (self-signed, for the microphone) the server's own calls to its /api
// (plans run on the server use shared/api.ts) go to a plain http listener on
// loopback, which Node's fetch can reach without trusting the certificate.
describe("https", () => {
  it("lets code on the server reach its own /api", async () => {
    const { getConnectors } = await import("../../shared/api.ts");
    const server = createApp(dist, { https: true });
    await listen(server);
    try {
      // The loopback listener starts once the https one is listening.
      await vi.waitFor(() => getConnectors(), { timeout: 5000, interval: 50 });
      await expect(getConnectors()).resolves.toBeTruthy();
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

// The restart manager tells the app that comes back when the restart began,
// in WICHO_RESTART_ASKED_AT. The server takes the time into its restart state
// and removes the variable, so nothing it starts (a tool, the git hook's
// check) inherits a restart that isn't theirs. Last in the file: it loads the
// server afresh, which the tests above must not share.
describe("the restart manager's tell", () => {
  it("is taken into the restart state and removed from the environment", async () => {
    const told = Date.now() - 10_000;
    process.env.WICHO_RESTART_ASKED_AT = String(told);
    try {
      vi.resetModules(); // a fresh load of the server, the way a new process reads it
      await import("../api/main.ts");
      const restartState = await import("../sessions/restartState.ts");
      expect(restartState.askedAtTime()).toBe(told);
      expect(process.env).not.toHaveProperty("WICHO_RESTART_ASKED_AT");
      restartState.end(); // forgets the tell, as a plain stop does
    } finally {
      delete process.env.WICHO_RESTART_ASKED_AT;
    }
  });
});

// The manager's restart secret, in WICHO_RESTART_SECRET: the server keeps it
// in memory for the restart tool and removes the variable at start, so no
// command it runs inherits it. With no manager there is none.
describe("the restart manager's secret", () => {
  it("is kept in memory and removed from the environment at start", async () => {
    process.env.WICHO_RESTART_SECRET = "from-the-manager";
    try {
      vi.resetModules(); // a fresh load of the server, the way a new process reads it
      await import("../api/main.ts");
      const { restartSecret } = await import("../platform/restartSecret.ts");
      expect(restartSecret()).toBe("from-the-manager");
      expect(process.env).not.toHaveProperty("WICHO_RESTART_SECRET");
    } finally {
      delete process.env.WICHO_RESTART_SECRET;
    }
  });
  it("is nothing when no manager started the server", async () => {
    delete process.env.WICHO_RESTART_SECRET;
    vi.resetModules();
    await import("../api/main.ts");
    const { restartSecret } = await import("../platform/restartSecret.ts");
    expect(restartSecret()).toBeUndefined();
  });
});
