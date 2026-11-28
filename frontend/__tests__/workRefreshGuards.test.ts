import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAppEvents } from "../state/appEvents";
import { WORK_REFRESH_MS, watchWorkInProgress } from "../hooks/useWorkInProgress";

// Guards: the work list refreshes on the server's "work" event, with a slow
// backup timer. Nothing may poll it faster or from another place.

const SRC = join(__dirname, "..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

describe("work list refresh guards (source)", () => {
  it("the backup timer is at least 60 seconds", () => {
    expect(WORK_REFRESH_MS).toBeGreaterThanOrEqual(60_000);
    const src = readFileSync(join(SRC, "hooks/useWorkInProgress.ts"), "utf8");
    // The default interval must be the constant, not a shorter literal.
    expect(src).toMatch(/everyMs\s*=\s*WORK_REFRESH_MS/);
  });

  it("no other file loads the work list from a timer", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      if (file.endsWith("useWorkInProgress.ts")) continue;
      const text = readFileSync(file, "utf8");
      const timer = /\bset(?:Interval|Timeout)\s*\(/g;
      let m: RegExpExecArray | null;
      while ((m = timer.exec(text))) {
        // Look at the code that follows the timer call: its callback.
        const near = text.slice(m.index, m.index + 600);
        if (/\b(getWorkInProgress|watchWorkInProgress)\b/.test(near)) offenders.push(file.slice(SRC.length + 1));
      }
    }
    expect(offenders).toEqual([]);
  });
});

class FakeSource {
  static all: FakeSource[] = [];
  listeners: Record<string, ((e: Event) => void)[]> = {};
  constructor(public url: string) {
    FakeSource.all.push(this);
  }
  addEventListener(t: string, f: (e: Event) => void) {
    (this.listeners[t] ??= []).push(f);
  }
  removeEventListener(t: string, f: (e: Event) => void) {
    this.listeners[t] = (this.listeners[t] ?? []).filter((x) => x !== f);
  }
  emit(t: string, data: unknown) {
    for (const f of this.listeners[t] ?? []) f({ data: JSON.stringify(data) } as MessageEvent);
  }
  close() {}
}

let calls: string[];
const flush = () => vi.advanceTimersByTimeAsync(0);

describe("work list refresh guards (behaviour)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSource.all = [];
    calls = [];
    vi.stubGlobal("EventSource", FakeSource);
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return new Response("[]", { status: 200 });
    });
  });
  afterEach(() => {
    resetAppEvents();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("a work event causes exactly one reload", async () => {
    const stop = watchWorkInProgress("/p", () => {});
    await flush();
    expect(calls).toHaveLength(1);
    FakeSource.all[0].emit("work", {});
    await flush();
    expect(calls).toHaveLength(2);
    stop();
  });

  it("a hidden tab triggers no reload, from the timer or from visibility changes", async () => {
    const stop = watchWorkInProgress("/p", () => {});
    await flush();
    expect(calls).toHaveLength(1);
    let onVisibility: (() => void) | undefined;
    vi.stubGlobal("document", {
      visibilityState: "hidden",
      addEventListener: (_t: string, f: () => void) => (onVisibility = f),
      removeEventListener() {},
    });
    await vi.advanceTimersByTimeAsync(WORK_REFRESH_MS * 5);
    onVisibility?.();
    await flush();
    expect(calls).toHaveLength(1);
    stop();
  });
});
