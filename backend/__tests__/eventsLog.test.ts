import { EventEmitter } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// Each live-updates stream leaves an `events.open` and an `events.close` line
// in the server log (see events.ts). The home folder is a temp one, so the
// real logs stay alone.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  const dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => dir, default: { ...actual, homedir: () => dir } };
});

const { eventRoutes, noteShutdown, logOpenStreamsClosed } = await import("../api/events.ts");
const { logsDir } = await import("../platform/log.ts");
const { ensureChat } = await import("./createChat.ts");

const lines = async (): Promise<any[]> => {
  const names = await readdir(logsDir()).catch(() => [] as string[]);
  const out: any[] = [];
  for (const n of names.filter((n) => /^server-.*\.log$/.test(n)).sort()) {
    for (const l of (await readFile(path.join(logsDir(), n), "utf8")).split("\n")) if (l) out.push(JSON.parse(l));
  }
  return out;
};
const streamLines = async (agent: string) => (await lines()).filter((l) => l.event?.startsWith("events.") && l.device?.agent === agent);

// A fake request and reply: what the stream reads off them, and a `close` the
// test fires the way Node does when the page goes away.
function fakeStream(agent: string, httpVersion = "1.1") {
  const res = Object.assign(new EventEmitter(), {
    req: { httpVersion, socket: { remoteAddress: "192.168.1.20" }, headers: { "user-agent": agent } },
    destroyed: false,
    writableEnded: false,
    written: [] as string[],
    writeHead() {},
    write(text: string) {
      res.written.push(text);
      return true;
    },
  });
  return res;
}
const route = (res: ReturnType<typeof fakeStream>, parts: string[]) => ({ req: res.req, res, parts, method: "GET", search: "" }) as any;

describe("events.open and events.close", () => {
  it("logs the app stream opening and closing when the page goes away", async () => {
    const res = fakeStream("phone-app", "2.0");
    await eventRoutes(route(res, ["events"]), 60_000, 60_000, 0);
    const [open] = await streamLines("phone-app");
    expect(open).toMatchObject({ event: "events.open", stream: "app", http: "2.0", device: { address: "192.168.1.20", agent: "phone-app" } });
    expect(open.conn).toMatch(/^[0-9a-f]{8}$/);

    res.emit("close");
    const got = await streamLines("phone-app");
    expect(got.map((l) => l.event)).toEqual(["events.open", "events.close"]);
    expect(got[1]).toMatchObject({ stream: "app", conn: open.conn, http: "2.0", why: "page", device: { address: "192.168.1.20" } });
    expect(got[1].ms).toBeGreaterThanOrEqual(0);
  });

  it("logs a session stream the same way, with no session id or text", async () => {
    await ensureChat("log-s1");
    const res = fakeStream("phone-session");
    await eventRoutes(route(res, ["sessions", "log-s1", "events"]), 60_000, 60_000, 0);
    res.emit("close");
    const got = await streamLines("phone-session");
    expect(got.map((l) => [l.event, l.stream, l.http])).toEqual([
      ["events.open", "session", "1.1"],
      ["events.close", "session", "1.1"],
    ]);
    expect(got[1].why).toBe("page");
    expect(JSON.stringify(got)).not.toContain("log-s1");
    // Only the listed fields.
    expect(Object.keys(got[1]).sort()).toEqual(["conn", "device", "event", "http", "ms", "pid", "stream", "t", "why"]);
  });

  it("logs one close per stream, even if it closes twice", async () => {
    const res = fakeStream("phone-twice");
    await eventRoutes(route(res, ["events"]), 60_000, 60_000, 0);
    res.emit("close");
    logOpenStreamsClosed();
    expect((await streamLines("phone-twice")).filter((l) => l.event === "events.close")).toHaveLength(1);
  });

  // Last: noteShutdown cannot be taken back in this module.
  it("says `shutdown` for streams the server's shutdown closes or leaves open", async () => {
    const closed = fakeStream("phone-closed");
    const left = fakeStream("phone-left");
    await eventRoutes(route(closed, ["events"]), 60_000, 60_000, 0);
    await eventRoutes(route(left, ["events"]), 60_000, 60_000, 0);
    noteShutdown();
    closed.emit("close");
    logOpenStreamsClosed(); // what the process's exit does for the rest
    expect((await streamLines("phone-closed")).at(-1)).toMatchObject({ event: "events.close", why: "shutdown" });
    expect((await streamLines("phone-left")).at(-1)).toMatchObject({ event: "events.close", why: "shutdown" });
  });
});
