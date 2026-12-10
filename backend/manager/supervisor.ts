// Holds the one child process that is the app, and restarts it only when asked.
// It never watches files and never restarts a crash by itself.
//
// Kept small on purpose: node builtins, the audited exec wrapper and the log
// only. It must not import app code, so it keeps working when the app is broken.

import type { Readable } from "node:stream";
import { execFile as auditedExecFile, spawn as auditedSpawn } from "../io/exec.ts";
import { auditedFetch } from "../io/fetch.ts";
import { log } from "../platform/log.ts";

// What the supervisor needs from a child: the real one and a test's fake both fit.
export interface ManagedChild {
  pid?: number;
  stdout: Readable | null;
  stderr: Readable | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: "error", listener: (err: Error) => void): unknown;
}

export type SpawnFn = (program: string, args: readonly string[], options: Parameters<typeof auditedSpawn>[2]) => ManagedChild;
export type BuildFn = () => Promise<unknown>;
// Tells the app a restart is coming, then asks it to drain (mark its runs cut
// by the restart and let go): POSTs to the app's restart route (which marks it
// pending and tells the pages) and then to its drain route, on its plain-http
// port. A test's fake fits.
export type DrainFn = (port: number, timeoutMs: number) => Promise<boolean>;

export type State = "running" | "stopped" | "restarting" | "crashed";

export interface Status {
  state: State;
  pid: number | null;
  startedAt: number | null;
  lastRestart: number | null;
  lastBuild: { ok: boolean; at: number } | null;
}

export type RestartResult = { ok: true } | { ok: false; reason: "already restarting" | "build failed"; error?: string };

export interface SupervisorOptions {
  program: string;
  args: readonly string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  spawn?: SpawnFn;
  // How the page is built before a restart. Default: `npx vite build`.
  build?: BuildFn;
  // Before SIGTERM, the app is asked to drain (see DrainFn): it marks its runs
  // cut by the restart and saves them, so a chat it cannot finish shows "The
  // server restarted during this reply." instead of being cut off mid-stream.
  drain?: DrainFn;
  // How long the drain call may take before the manager signals anyway.
  drainTimeoutMs?: number;
  // After SIGTERM, how long to wait before SIGKILL.
  killAfterMs?: number;
}

const defaultSpawn: SpawnFn = (program, args, options) => auditedSpawn(program, args, options, { why: "manager.app" });
const defaultBuild = (cwd?: string) => auditedExecFile("npx", ["vite", "build"], { cwd, timeout: 5 * 60_000 }, { why: "manager.build" });
// The app's plain-http port comes from what it says when it listens (see
// PORT_LINE below); the manager learns it from the child's output and asks
// that port. Until it knows one, there is nothing to ask, and the signal goes
// as before.
const defaultDrain: DrainFn = async (port, timeoutMs) => {
  // First tell the app a restart is coming: that marks it restart-pending and
  // tells the pages through their event streams, which the drain route then
  // requires (it refuses with 409 when no restart was asked for). The tell is
  // best-effort too: if it fails the drain below will be refused and the
  // signal goes as before.
  await auditedFetch(`http://127.0.0.1:${port}/api/restart`, { method: "POST", signal: AbortSignal.timeout(timeoutMs) }, { why: "manager.restart-ask" }).catch(() => undefined);
  const res = await auditedFetch(`http://127.0.0.1:${port}/api/restart/drain`, { method: "POST", signal: AbortSignal.timeout(timeoutMs) }, { why: "manager.drain", quiet: true });
  return res.ok;
};

const short = (e: unknown) => String((e as { message?: string })?.message ?? e).split("\n")[0].slice(0, 200);

// The plain-http port the app says it listens on, from its output, or null.
// Right after it starts listening the app prints (plugin.ts, whenServing):
//   wicho listening on http://127.0.0.1:5172 (this computer only)
// The manager reads it out of the child's output so it knows where to ask for
// the drain; anything else in the output is left alone.
const PORT_LINE = /wicho listening on http:\/\/127\.0\.0\.1:(\d+)/;

export class Supervisor {
  private child: ManagedChild | null = null;
  private state: State = "stopped";
  private startedAt: number | null = null;
  private lastRestart: number | null = null;
  private lastBuild: { ok: boolean; at: number } | null = null;
  private exited: Promise<void> | null = null;
  private stopping = false;
  private restarting = false;
  private readonly spawnFn: SpawnFn;
  private readonly buildFn: BuildFn;
  private readonly drainFn: DrainFn;
  private readonly drainTimeoutMs: number;
  private readonly killAfterMs: number;
  // The plain-http port the child last said it listens on (from its output,
  // see PORT_LINE). Null until it says: nothing to ask, so the signal goes.
  private appPort: number | null = null;

  private readonly opts: SupervisorOptions;

  constructor(opts: SupervisorOptions) {
    this.opts = opts;
    this.spawnFn = opts.spawn ?? defaultSpawn;
    this.buildFn = opts.build ?? (() => defaultBuild(opts.cwd));
    this.drainFn = opts.drain ?? defaultDrain;
    this.drainTimeoutMs = opts.drainTimeoutMs ?? 10_000;
    this.killAfterMs = opts.killAfterMs ?? 15_000;
  }

  status(): Status {
    return {
      state: this.state,
      pid: this.child?.pid ?? null,
      startedAt: this.startedAt,
      lastRestart: this.lastRestart,
      lastBuild: this.lastBuild,
    };
  }

  // Spawns the app. Does nothing if one is already running.
  start(): void {
    if (this.child) return;
    const child = this.spawnFn(this.opts.program, this.opts.args, {
      env: this.opts.env ?? process.env,
      cwd: this.opts.cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    this.stopping = false;
    this.startedAt = Date.now();
    this.appPort = null;
    child.stdout?.pipe(process.stdout, { end: false });
    child.stderr?.pipe(process.stderr, { end: false });
    this.watchForPort(child);
    this.exited = new Promise<void>((resolve) => {
      let done = false;
      const gone = (how: string, code: number | null, signal: NodeJS.Signals | null) => {
        if (done) return;
        done = true;
        if (this.child === child) {
          this.child = null;
          if (!this.stopping) {
            this.state = "crashed";
            log("manager.crashed", { pid: child.pid, exit: code, signal, how });
          }
        }
        resolve();
      };
      child.once("exit", (code, signal) => gone("exit", code, signal));
      child.once("error", () => gone("error", null, null));
    });
    if (this.state !== "restarting") this.state = "running";
    log("manager.start", { pid: child.pid });
  }

  // Watches the child's output for the line that names its plain-http port.
  // A line can split across chunks, so the tail of the last chunk is kept and
  // matched with the new one; the stream is still piped through untouched.
  private watchForPort(child: ManagedChild) {
    if (!child.stdout) return;
    let tail = "";
    child.stdout.on("data", (chunk: Buffer) => {
      const text = tail + chunk.toString();
      const match = PORT_LINE.exec(text);
      if (match) this.appPort = Number(match[1]);
      tail = text.slice(-200);
    });
  }

  // Asks the app to drain before the signal: it marks its runs cut by the
  // restart in their records (saved with the sync write) and lets go, so a
  // chat this server cannot finish settles as "The server restarted during
  // this reply." with Continue. Bounded: when the app never said which port it
  // listens on, or the call fails or runs past its time, the signal goes as
  // before and the run record keeps whatever it had.
  private async drain(): Promise<void> {
    const port = this.appPort;
    if (!port) {
      log("manager.drain-skipped", { why: "no port" });
      return;
    }
    const started = Date.now();
    try {
      const ok = await this.drainFn(port, this.drainTimeoutMs);
      log("manager.drain", { ok, ms: Date.now() - started });
    } catch (e) {
      log("manager.drain-failed", { error: short(e) });
    }
  }

  // SIGTERM, wait for the exit, SIGKILL after killAfterMs. Before the signal
  // the app is asked to drain (see drain).
  async stop(): Promise<void> {
    const child = this.child;
    if (!child || !this.exited) {
      if (this.state !== "restarting") this.state = "stopped";
      return;
    }
    this.stopping = true;
    const exited = this.exited;
    let how = "exited";
    await this.drain();
    child.kill("SIGTERM");
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((r) => {
      timer = setTimeout(() => r("late"), this.killAfterMs);
    });
    if ((await Promise.race([exited.then(() => "done" as const), late])) === "late") {
      how = "killed";
      child.kill("SIGKILL");
      await exited;
    }
    clearTimeout(timer);
    this.child = null;
    this.startedAt = null;
    if (this.state !== "restarting") this.state = "stopped";
    log("manager.stop", { pid: child.pid, how });
  }

  // Builds (if asked), then stops and starts. A failed build leaves the running app alone.
  async restart({ build }: { build: boolean }): Promise<RestartResult> {
    if (this.restarting) return { ok: false, reason: "already restarting" };
    this.restarting = true;
    const before = this.state;
    try {
      if (build) {
        try {
          await this.buildFn();
          this.lastBuild = { ok: true, at: Date.now() };
        } catch (e) {
          this.lastBuild = { ok: false, at: Date.now() };
          log("manager.build-failed", { error: short(e) });
          return { ok: false, reason: "build failed", error: short(e) };
        }
      }
      this.state = "restarting";
      await this.stop();
      this.start();
      this.state = "running";
      this.lastRestart = Date.now();
      return { ok: true };
    } catch (e) {
      this.state = before === "running" ? "stopped" : before;
      throw e;
    } finally {
      this.restarting = false;
    }
  }
}
