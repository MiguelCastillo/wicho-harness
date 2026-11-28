import { beforeEach, describe, expect, it, vi } from "vitest";

const logged: { event: string; fields: Record<string, unknown> }[] = [];
vi.mock("../platform/log.ts", () => ({
  log: (event: string, fields: Record<string, unknown>) => logged.push({ event, fields }),
}));

const { cleanWatch, pageWatchRoutes, PAGE_WATCH_MAX_BYTES } = await import("../api/pageWatch.ts");

function route(body: string) {
  const req = (async function* () {
    yield Buffer.from(body);
  })() as unknown as import("node:http").IncomingMessage;
  const res = { statusCode: 0, body: "", setHeader() {}, end(b: string) { this.body = b; } };
  return { r: { req, res: res as unknown as import("node:http").ServerResponse, parts: ["page-watch"], method: "POST", search: "" }, res };
}

beforeEach(() => {
  logged.length = 0;
});

describe("the page-watch route", () => {
  it("logs one page.watch line with only numbers and labels", async () => {
    const body = {
      summary: {
        entries: 2, scrollBefore: 600, scrollLowest: 0, wentToZero: true, zeroAt: 120.46,
        before: { t: 100, kind: "vvresize", what: "visualViewport", a: 400, b: 0, text: "secret" },
        note: "secret",
      },
      entries: [
        { t: 0, kind: "focusin", what: "INPUT.MuiInputBase", a: 600, b: 0, text: "secret" },
        { t: 5, kind: "bogus", what: "my words here", a: 1, b: "secret" },
      ],
      prompt: "secret",
    };
    const { r, res } = route(JSON.stringify(body));
    expect(await pageWatchRoutes(r)).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(logged).toHaveLength(1);
    expect(logged[0].event).toBe("page.watch");
    const line = JSON.stringify(logged[0].fields);
    expect(line).not.toContain("secret");
    expect(line).not.toContain("my words");
    expect(logged[0].fields).toMatchObject({
      summary: { wentToZero: 1, zeroAt: 120.5, before: { kind: "vvresize" } },
      entries: [
        { t: 0, kind: "focusin", what: "INPUT.MuiInputBase", a: 600 },
        { kind: "other", what: "other", b: null },
      ],
    });
  });

  it("refuses a body over the size limit", async () => {
    const { r } = route("x".repeat(PAGE_WATCH_MAX_BYTES + 1));
    await expect(pageWatchRoutes(r)).rejects.toMatchObject({ status: 413 });
    expect(logged).toHaveLength(0);
  });

  it("refuses a body that is not an object or not JSON", async () => {
    expect(cleanWatch([]).ok).toBe(false);
    expect(cleanWatch("x").ok).toBe(false);
    await expect(pageWatchRoutes(route("nope").r)).rejects.toMatchObject({ status: 400 });
  });

  it("leaves other routes alone", async () => {
    const { r } = route("{}");
    expect(await pageWatchRoutes({ ...r, parts: ["sessions"] })).toBe(false);
    expect(await pageWatchRoutes({ ...r, method: "GET" })).toBe(false);
  });
});
