import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

// The log writes under the home folder, so it's pointed at a temp one first:
// these tests must never touch the real the data folder.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  const dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => dir, default: { ...actual, homedir: () => dir } };
});

const { Supervisor } = await import("../manager/supervisor.ts");

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  signals: string[] = [];
  constructor(
    public pid: number,
    private stubborn = false,
  ) {
    super();
  }
  kill(signal: NodeJS.Signals | number = "SIGTERM") {
    this.signals.push(String(signal));
    if (signal === "SIGKILL" || !this.stubborn) setTimeout(() => this.emit("exit", null, signal), 0);
    return true;
  }
}

function setup({ stubborn = false, build, drain, drainTimeoutMs }: { stubborn?: boolean; build?: () => Promise<unknown>; drain?: (port: number, timeoutMs: number) => Promise<boolean>; drainTimeoutMs?: number } = {}) {
  const events: string[] = [];
  const children: FakeChild[] = [];
  const sup = new Supervisor({
    program: "node",
    args: ["backend/api/main.ts"],
    killAfterMs: 20,
    drainTimeoutMs,
    spawn: () => {
      events.push("start");
      const c = new FakeChild(100 + children.length, stubborn);
      children.push(c);
      return c;
    },
    build: async () => {
      events.push("build");
      await build?.();
    },
    drain,
  });
  const origStop = sup.stop.bind(sup);
  sup.stop = async () => {
    events.push("stop");
    await origStop();
  };
  return { sup, events, children };
}

describe("Supervisor", () => {
  it("starts the app and reports it", () => {
    const { sup, children } = setup();
    expect(sup.status().state).toBe("stopped");
    sup.start();
    const s = sup.status();
    expect(s.state).toBe("running");
    expect(s.pid).toBe(children[0].pid);
    expect(s.startedAt).toBeTypeOf("number");
    sup.start();
    expect(children).toHaveLength(1);
  });

  it("stops with SIGTERM and waits for the exit", async () => {
    const { sup, children } = setup();
    sup.start();
    await sup.stop();
    expect(children[0].signals).toEqual(["SIGTERM"]);
    expect(sup.status()).toMatchObject({ state: "stopped", pid: null });
  });

  it("kills a stubborn child after the wait", async () => {
    const { sup, children } = setup({ stubborn: true });
    sup.start();
    await sup.stop();
    expect(children[0].signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(sup.status().state).toBe("stopped");
  });

  it("restarts in order: build, stop, start", async () => {
    const { sup, events, children } = setup();
    sup.start();
    events.length = 0;
    const r = await sup.restart({ build: true });
    expect(r).toEqual({ ok: true });
    expect(events).toEqual(["build", "stop", "start"]);
    expect(children).toHaveLength(2);
    const s = sup.status();
    expect(s.state).toBe("running");
    expect(s.pid).toBe(children[1].pid);
    expect(s.lastBuild?.ok).toBe(true);
    expect(s.lastRestart).toBeTypeOf("number");
  });

  it("keeps the old child when the build fails", async () => {
    const { sup, events, children } = setup({ build: () => Promise.reject(new Error("vite exploded\nmore")) });
    sup.start();
    events.length = 0;
    const r = await sup.restart({ build: true });
    expect(r).toEqual({ ok: false, reason: "build failed", error: "vite exploded" });
    expect(events).toEqual(["build"]);
    expect(children[0].signals).toEqual([]);
    const s = sup.status();
    expect(s).toMatchObject({ state: "running", pid: children[0].pid });
    expect(s.lastBuild?.ok).toBe(false);
  });

  it("refuses a second restart while one runs", async () => {
    let release = () => {};
    const { sup, children } = setup({ build: () => new Promise<void>((r) => (release = r)) });
    sup.start();
    const first = sup.restart({ build: true });
    const second = await sup.restart({ build: true });
    expect(second).toEqual({ ok: false, reason: "already restarting" });
    release();
    expect(await first).toEqual({ ok: true });
    expect(children).toHaveLength(2);
  });

  it("records a crash and does not restart it", async () => {
    const { sup, events, children } = setup();
    sup.start();
    children[0].emit("exit", 1, null);
    expect(sup.status()).toMatchObject({ state: "crashed", pid: null });
    await new Promise((r) => setTimeout(r, 30));
    expect(events).toEqual(["start"]);
    expect(children).toHaveLength(1);
  });
});

describe("the drain before the signal", () => {
  // The app says which plain-http port it listens on right after it starts;
  // the manager learns it from the child's output and asks that port to drain
  // before SIGTERM. A pending request finishes, its chat is saved, and the
  // server goes; a hard kill still leaves the restart reason (the drain is
  // best-effort, and the record keeps whatever it had).
  const sayPort = (child: FakeChild, port: number) => child.stdout?.write(`wicho listening on http://127.0.0.1:${port} (this computer only)\n`);

  it("asks the app to drain before SIGTERM, and waits for the answer", async () => {
    const asked: [number, number][] = [];
    let release = () => {};
    const { sup, children } = setup({ drain: async (port, timeoutMs) => { asked.push([port, timeoutMs]); await new Promise<void>((r) => (release = r)); return true; } });
    sup.start();
    sayPort(children[0], 5199);
    const stopping = sup.stop();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toEqual([5199, 10_000]);
    expect(children[0].signals).toEqual([]); // no signal before the answer
    release();
    await stopping;
    expect(children[0].signals).toEqual(["SIGTERM"]);
  });

  it("signals anyway when the drain call fails or runs past its time", async () => {
    const { sup, children } = setup({ drain: async () => { throw new Error("connection refused"); } });
    sup.start();
    sayPort(children[0], 5199);
    await sup.stop();
    expect(children[0].signals).toEqual(["SIGTERM"]);
  });

  it("never asks when the app never said which port it listens on", async () => {
    let asked = 0;
    const { sup, children } = setup({ drain: async () => { asked++; return true; } });
    sup.start();
    await sup.stop();
    expect(asked).toBe(0);
    expect(children[0].signals).toEqual(["SIGTERM"]);
  });

  it("reads the port out of a line split across chunks", async () => {
    const asked: number[] = [];
    const { sup, children } = setup({ drain: async (port) => { asked.push(port); return true; } });
    sup.start();
    children[0].stdout?.write("wicho listening on http://127.0.");
    children[0].stdout?.write("0.1:5199 (this computer only)\n");
    await sup.stop();
    expect(asked).toEqual([5199]);
    expect(children[0].signals).toEqual(["SIGTERM"]);
  });

  // The drain route refuses (409) until the app was told a restart is coming,
  // so the real drain call tells the app first, through the restart route, and
  // only then asks to drain. Without the tell the drain never lands and the
  // chat keeps its cut-off instead of the restart reason.
  it("the real drain call tells the app first, then asks to drain", async () => {
    const { Supervisor } = await import("../manager/supervisor.ts");
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(new URL(url).pathname);
      return new Response("{}", { status: 200 });
    }));
    const children: FakeChild[] = [];
    const sup = new Supervisor({
      program: "node",
      args: ["backend/api/main.ts"],
      killAfterMs: 20,
      spawn: () => {
        const c = new FakeChild(300 + children.length);
        children.push(c);
        return c;
      },
      build: async () => {},
    });
    sup.start();
    children[0].stdout?.write("wicho listening on http://127.0.0.1:5199 (this computer only)\n");
    await sup.stop();
    expect(calls).toEqual(["/api/restart", "/api/restart/drain"]);
    expect(children[0].signals).toEqual(["SIGTERM"]);
    vi.unstubAllGlobals();
  });
});
