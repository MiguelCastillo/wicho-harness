import { beforeEach, describe, expect, it, vi } from "vitest";

const logged: { event: string; fields: Record<string, unknown> }[] = [];
vi.mock("../platform/log.ts", () => ({
  log: (event: string, fields: Record<string, unknown>) => logged.push({ event, fields }),
}));

const { cleanConnectionReport, pageConnectionRoutes, PAGE_CONNECTION_MAX_BYTES } = await import("../api/pageConnection.ts");
const { PAGE_CONNECTION_MAX_ENTRIES } = await import("../../shared/state/pageConnection.ts");

function route(body: string) {
  const req = Object.assign(
    (async function* () {
      yield Buffer.from(body);
    })(),
    { headers: { "user-agent": "Phone" }, socket: { remoteAddress: "192.168.1.20" } },
  ) as unknown as import("node:http").IncomingMessage;
  const res = { statusCode: 0, body: "", setHeader() {}, end(b: string) { this.body = b; } };
  return { r: { req, res: res as unknown as import("node:http").ServerResponse, parts: ["page-connection"], method: "POST", search: "" }, res };
}

beforeEach(() => {
  logged.length = 0;
});

describe("the page-connection route", () => {
  it("logs one page.connection line with only numbers and labels, and when it arrived", async () => {
    const body = {
      entries: [
        { t: 1700000000000.4, kind: "error", stream: "app", readyState: 0, msSinceDrop: 0, text: "secret" },
        { t: 1700000014000, kind: "bogus secret", stream: "my chat title", readyState: 7, msSinceDrop: "secret" },
        "secret",
      ],
      sessionId: "secret",
    };
    const { r, res } = route(JSON.stringify(body));
    const before = Date.now();
    expect(await pageConnectionRoutes(r)).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(logged).toHaveLength(1);
    expect(logged[0].event).toBe("page.connection");
    const line = JSON.stringify(logged[0].fields);
    expect(line).not.toContain("secret");
    expect(line).not.toContain("title");
    expect(logged[0].fields).toMatchObject({
      device: { address: "192.168.1.20", agent: "Phone" },
      entries: [
        { t: 1700000000000, kind: "error", stream: "app", readyState: 0, msSinceDrop: 0 },
        { t: 1700000014000, kind: "other", stream: null, readyState: null, msSinceDrop: null },
      ],
    });
    expect(logged[0].fields.receivedAt).toBeGreaterThanOrEqual(before);
  });

  it("keeps every known kind and turns unknown ones into other", () => {
    const kinds = ["open", "error", "closed", "visible", "hidden", "online", "offline", "other", "reload", 3];
    const clean = cleanConnectionReport({ entries: kinds.map((kind) => ({ t: 1, kind })) });
    expect(clean.ok && clean.line.entries).toEqual(
      ["open", "error", "closed", "visible", "hidden", "online", "offline", "other", "other", "other"].map((kind) => ({
        t: 1, kind, stream: null, readyState: null, msSinceDrop: null,
      })),
    );
  });

  it("keeps at most the entry limit and says how many it dropped", () => {
    const clean = cleanConnectionReport({ entries: Array.from({ length: PAGE_CONNECTION_MAX_ENTRIES + 5 }, (_, i) => ({ t: i, kind: "open" })) });
    expect(clean.ok && (clean.line.entries as unknown[]).length).toBe(PAGE_CONNECTION_MAX_ENTRIES);
    expect(clean.ok && clean.line.dropped).toBe(5);
  });

  it("refuses a body over the size limit", async () => {
    const { r } = route("x".repeat(PAGE_CONNECTION_MAX_BYTES + 1));
    await expect(pageConnectionRoutes(r)).rejects.toMatchObject({ status: 413 });
    expect(logged).toHaveLength(0);
  });

  it("refuses a body that is not an object with entries, or not JSON", async () => {
    expect(cleanConnectionReport([]).ok).toBe(false);
    expect(cleanConnectionReport("x").ok).toBe(false);
    expect(cleanConnectionReport({}).ok).toBe(false);
    await expect(pageConnectionRoutes(route("nope").r)).rejects.toMatchObject({ status: 400 });
    expect(logged).toHaveLength(0);
  });

  it("leaves other routes alone", async () => {
    const { r } = route("{}");
    expect(await pageConnectionRoutes({ ...r, parts: ["page-watch"] })).toBe(false);
    expect(await pageConnectionRoutes({ ...r, method: "GET" })).toBe(false);
  });
});
