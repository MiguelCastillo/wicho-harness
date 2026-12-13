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

function setup({ stubborn = false, build, drain }: { stubborn?: boolean; build?: () => Promise<unknown>; drain?: (port: number) => Promise<boolean> } = {}) {
  const events: string[] = [];
  const children: FakeChild[] = [];
  const sup = new Supervisor({
    program: "node",
    args: ["backend/api/main.ts"],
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

  it("waits for a stubborn child's exit: no timer kills it", async () => {
    const { sup, children } = setup({ stubborn: true });
    sup.start();
    const stopping = sup.stop();
    // SIGTERM is the ask to drain: the child that answers it keeps working
    // (draining its runs) and exits when it is done. The manager waits with no
    // timeout — no SIGKILL ever, however long the drain takes.
    await new Promise((r) => setTimeout(r, 30));
    expect(children[0].signals).toEqual(["SIGTERM"]);
    // The stop is still going: it waits for the exit with no timer, and the
    // state only says "stopped" once the child has actually exited.
    expect(sup.status().state).toBe("running");
    // The child exits on its own: the stop ends with it, never past it.
    children[0].emit("exit", null, "SIGTERM");
    await stopping;
    expect(children[0].signals).toEqual(["SIGTERM"]);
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

  it("tells the app that comes back when the restart began", async () => {
    // The manager outlives both app processes, so it is the one that can say
    // when a restart began. The app that comes back is told that time in its
    // environment, so its first `restart` event can say the restart is done
    // (an ask older than the new process's start can only be the server that
    // went down). A plain start names nothing.
    const envs: (NodeJS.ProcessEnv | undefined)[] = [];
    const children: FakeChild[] = [];
    const sup = new Supervisor({
      program: "node",
      args: ["backend/api/main.ts"],
      env: { PATH: "/usr/bin" },
      spawn: (_p, _a, options) => {
        envs.push(options?.env);
        const c = new FakeChild(400 + children.length);
        children.push(c);
        return c;
      },
      build: async () => {},
    });
    sup.start();
    expect(envs[0]).not.toHaveProperty("WICHO_RESTART_ASKED_AT"); // a plain start: no tell
    const r = await sup.restart({ build: false });
    expect(r).toEqual({ ok: true });
    const told = envs[1]?.WICHO_RESTART_ASKED_AT;
    expect(told).toMatch(/^\d+$/); // the manager's own clock, a plain number
    expect(Number(told)).toBeGreaterThan(0);
    // The next restart begins with a fresh time: the tell is not left over.
    const r2 = await sup.restart({ build: false });
    expect(r2).toEqual({ ok: true });
    expect(Number(envs[2]?.WICHO_RESTART_ASKED_AT)).toBeGreaterThanOrEqual(Number(told));
  });

  it("hands the restart secret to every app it starts, restarts included", async () => {
    // The manager's secret lives in the environment it gives the supervisor:
    // the app that comes back after a restart must still hold it, or the
    // restart tool would be locked out after the first restart.
    const envs: (NodeJS.ProcessEnv | undefined)[] = [];
    const sup = new Supervisor({
      program: "node",
      args: ["backend/api/main.ts"],
      env: { PATH: "/usr/bin", WICHO_RESTART_SECRET: "abc" },
      spawn: (_p, _a, options) => {
        envs.push(options?.env);
        return new FakeChild(500 + envs.length);
      },
      build: async () => {},
    });
    sup.start();
    expect((await sup.restart({ build: false })).ok).toBe(true);
    expect(envs).toHaveLength(2);
    expect(envs.map((e) => e?.WICHO_RESTART_SECRET)).toEqual(["abc", "abc"]);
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
  // before SIGTERM. The drain is a wait with NO timeout: the manager waits as
  // long as the app says a request is open, and an app that does not answer is
  // waited on, never gone past — no timer cuts it.
  const sayPort = (child: FakeChild, port: number) => child.stdout?.write(`wicho listening on http://127.0.0.1:${port} (this computer only)\n`);

  it("asks the app to drain before SIGTERM, and waits for the answer", async () => {
    const asked: number[] = [];
    let release = () => {};
    const { sup, children } = setup({ drain: async (port) => { asked.push(port); await new Promise<void>((r) => (release = r)); return true; } });
    sup.start();
    sayPort(children[0], 5199);
    const stopping = sup.stop();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked).toEqual([5199]);
    expect(children[0].signals).toEqual([]); // no signal before the answer
    release();
    await stopping;
    expect(children[0].signals).toEqual(["SIGTERM"]);
  });

  it("waits with no timeout while the drain has no answer: no signal, no kill", async () => {
    // The old manager cut the drain at 10s and killed at 15s. This fake drain
    // never answers: the manager must wait — no signal while it waits, and no
    // timer that goes past it. The drain then answers, and the stop ends.
    let release = () => {};
    const { sup, children } = setup({ drain: () => new Promise<boolean>((r) => (release = () => r(true))) });
    sup.start();
    sayPort(children[0], 5199);
    const stopping = sup.stop();
    await new Promise((r) => setTimeout(r, 100));
    expect(children[0].signals).toEqual([]); // waited on, never gone past
    release();
    await stopping;
    expect(children[0].signals).toEqual(["SIGTERM"]);
  });

  it("signals anyway when the drain call fails (the app never answered at all)", async () => {
    // The drain is a wait, not a cut: a call that FAILS (the app refused, or
    // is not there) is not a slow drain, and the signal goes as before.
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
