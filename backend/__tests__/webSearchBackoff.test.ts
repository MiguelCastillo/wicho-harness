import { beforeEach, describe, expect, it, vi } from "vitest";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests must never touch the real data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

// No network: the one place web.ts fetches from is replaced.
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../io/fetch.ts", () => ({ auditedFetch: fetchMock }));

const { WEB_TOOLS, MIN_GAP_MS, COOL_DOWN_MS, searchLimiter, coolDown } = await import("../tools/web.ts");
const search = WEB_TOOLS[0];
const run = (query = "cats") => search.run({} as any, { query }) as Promise<string>;

// A fake clock: sleeping just moves it forward, so nothing really waits.
let clock = 0;
const fetchTimes: number[] = [];

const RESULTS_HTML = `
<div class="result results_links results_links_deep web-result">
  <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fone">First &amp; best</a>
  <a class="result__snippet" href="x">About <b>cats</b></a>
</div>
<div class="result results_links results_links_deep web-result">
  <a class="result__a" href="https://example.org/two">Second</a>
</div>`;

beforeEach(() => {
  searchLimiter.reset();
  coolDown.reset();
  clock = 1_000_000;
  fetchTimes.length = 0;
  searchLimiter.now = () => clock;
  coolDown.now = () => clock;
  searchLimiter.sleep = async (ms) => {
    clock += ms;
  };
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => {
    fetchTimes.push(clock);
    return new Response(RESULTS_HTML, { status: 200 });
  });
});

describe("web_search back-off", () => {
  it("spaces two searches fired at once by at least MIN_GAP_MS", async () => {
    await Promise.all([run("a"), run("b")]);
    expect(fetchTimes).toHaveLength(2);
    expect(fetchTimes[1] - fetchTimes[0]).toBeGreaterThanOrEqual(MIN_GAP_MS);
  });

  for (const status of [202, 429]) {
    it(`pauses all searches after a ${status}, with no network call`, async () => {
      fetchMock.mockImplementationOnce(async () => new Response("", { status }));
      await expect(run()).rejects.toThrow(/limiting requests/);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await expect(run()).rejects.toThrow(/limited this computer.*about 5 minutes/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  }

  it("does not extend the pause when searches are refused during it", async () => {
    fetchMock.mockImplementationOnce(async () => new Response("", { status: 429 }));
    await expect(run()).rejects.toThrow();
    const until = coolDown.blockedUntil;
    expect(until).toBe(clock + COOL_DOWN_MS);

    clock += 60_000;
    await expect(run()).rejects.toThrow(/about 4 minutes/);
    expect(coolDown.blockedUntil).toBe(until);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("searches again once the pause is over", async () => {
    fetchMock.mockImplementationOnce(async () => new Response("", { status: 202 }));
    await expect(run()).rejects.toThrow();
    clock += COOL_DOWN_MS;
    await expect(run()).resolves.toContain("First & best");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("formats a normal result list as before", async () => {
    expect(await run()).toBe(
      "1. First & best\n   https://example.com/one\n   About cats\n\n2. Second\n   https://example.org/two",
    );
  });
});
