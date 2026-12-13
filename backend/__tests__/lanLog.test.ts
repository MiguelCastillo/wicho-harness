import { createServer, type Socket } from "node:net";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// A device kept out because the server hasn't read its settings yet leaves a
// `network.refused` line (at most one per address per second), and reading the
// settings leaves a `network.ready` line (see lan.ts). The home folder is a
// temp one, so the real logs and settings stay alone. This file has its own
// copy of lan.ts, so the setting starts unknown.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  const dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => dir, default: { ...actual, homedir: () => dir } };
});

const { guardNetwork, loadOtherDevices, setOtherDevices } = await import("../platform/lan.ts");
const { logsDir } = await import("../platform/log.ts");

const lines = async (event: string): Promise<any[]> => {
  const names = await readdir(logsDir()).catch(() => [] as string[]);
  const out: any[] = [];
  for (const n of names.filter((n) => /^server-.*\.log$/.test(n)).sort()) {
    for (const l of (await readFile(path.join(logsDir(), n), "utf8")).split("\n")) if (l) out.push(JSON.parse(l));
  }
  return out.filter((l) => l.event === event);
};

type Fake = Socket & { destroyed: boolean };
const from = (address: string): Fake => {
  const fake = { remoteAddress: address, destroyed: false, once() {}, destroy() { fake.destroyed = true; } };
  return fake as unknown as Fake;
};
const server = createServer();
guardNetwork(server);
const connection = (socket: Socket) => server.emit("connection", socket);

afterEach(() => vi.useRealTimers());

describe("logging the startup gap", () => {
  it("logs a device refused before the settings are read, once per address per second", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2025-01-01T00:00:00Z"));
    const first = from("192.168.1.50");
    connection(first);
    expect(first.destroyed).toBe(true);
    connection(from("192.168.1.50"));
    connection(from("192.168.1.50"));
    connection(from("192.168.1.51"));
    vi.setSystemTime(new Date("2025-01-01T00:00:01.100Z"));
    connection(from("192.168.1.50"));
    const refused = await lines("network.refused");
    expect(refused.map((l) => [l.address, l.skipped])).toEqual([
      ["192.168.1.50", undefined],
      ["192.168.1.51", undefined],
      ["192.168.1.50", 2],
    ]);
    expect(refused[0]).toMatchObject({ why: "not-ready" });
    expect(typeof refused[0].ms).toBe("number");
    // Numbers and short labels only.
    expect(Object.keys(refused[2]).sort()).toEqual(["address", "event", "ms", "pid", "skipped", "t", "why"]);
  });

  it("logs when the settings have been read, and stops logging refusals after", async () => {
    await loadOtherDevices();
    const ready = await lines("network.ready");
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ otherDevices: false });
    expect(typeof ready[0].ms).toBe("number");
    const before = (await lines("network.refused")).length;
    const kept = from("192.168.1.60");
    connection(kept);
    expect(kept.destroyed).toBe(true);
    setOtherDevices(false);
    connection(from("192.168.1.61"));
    expect(await lines("network.refused")).toHaveLength(before);
  });
});
