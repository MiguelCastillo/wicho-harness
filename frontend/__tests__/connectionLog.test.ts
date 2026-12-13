// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONNECTION_LOG_MAX_FAILS,
  CONNECTION_LOG_SEND_MS,
  closeConnection,
  resetConnectionLog,
  watchConnection,
} from "../state/connectionLog";
import { openAppEvents, resetAppEvents } from "../state/appEvents";
import { PAGE_CONNECTION_MAX_ENTRIES, type PageConnectionEntry } from "../../shared/state/pageConnection";

// A stand-in for the browser's EventSource that the test drives by hand.
class FakeSource {
  static all: FakeSource[] = [];
  readyState = 0;
  closed = false;
  private handlers = new Map<string, (() => void)[]>();
  constructor(public url: string) {
    FakeSource.all.push(this);
  }
  addEventListener(type: string, fn: () => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: () => void) {
    this.handlers.set(type, (this.handlers.get(type) ?? []).filter((f) => f !== fn));
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  fire(type: string, readyState: number) {
    this.readyState = readyState;
    for (const fn of this.handlers.get(type) ?? []) fn();
  }
  listening(type: string) {
    return (this.handlers.get(type) ?? []).length;
  }
}
const source = (url = "/x") => new FakeSource(url) as FakeSource & EventSource;

// A fake send: keeps every report and answers as told.
let reports: PageConnectionEntry[][] = [];
let failing = false;
const send = vi.fn(async (body: { entries: PageConnectionEntry[] }) => {
  reports.push(body.entries);
  if (failing) throw new Error("offline");
});
const flushed = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  FakeSource.all = [];
  reports = [];
  failing = false;
  send.mockClear();
  vi.stubGlobal("EventSource", FakeSource);
  resetConnectionLog(send);
});
afterEach(() => {
  resetAppEvents();
  resetConnectionLog();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the page's connection log", () => {
  it("notes a drop while retrying, then sends everything once the stream opens", async () => {
    const s = source();
    watchConnection(s, "session");
    s.fire("error", 0);
    await vi.advanceTimersByTimeAsync(14_000);
    s.fire("open", 1);
    await flushed();
    expect(send).toHaveBeenCalledTimes(1);
    expect(reports[0]).toEqual([
      { t: 1_000_000, kind: "error", stream: "session", readyState: 0 },
      { t: 1_014_000, kind: "open", stream: "session", readyState: 1, msSinceDrop: 14_000 },
    ]);
  });

  it("tells a browser that gave up (readyState 2) from one retrying, and gives the retry gap", async () => {
    const s = source();
    watchConnection(s, "app");
    s.fire("error", 0);
    await vi.advanceTimersByTimeAsync(3_000);
    s.fire("error", 2);
    s.fire("open", 1);
    await flushed();
    const errors = reports[0].filter((e) => e.kind === "error");
    expect(errors.map((e) => [e.readyState, e.msSinceDrop])).toEqual([
      [0, undefined],
      [2, 3_000],
    ]);
  });

  it("sends on a timer while a stream is open, only when there is something new, and stops once none is", async () => {
    const s = source();
    watchConnection(s, "app");
    s.fire("open", 1);
    await flushed();
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CONNECTION_LOG_SEND_MS);
    expect(send).toHaveBeenCalledTimes(1); // nothing new
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(CONNECTION_LOG_SEND_MS);
    expect(send).toHaveBeenCalledTimes(2);
    expect(reports[1]).toEqual([{ t: expect.any(Number), kind: "visible" }]);
    // Dropped and not back: nothing is sent, however long it waits.
    s.fire("error", 0);
    await vi.advanceTimersByTimeAsync(CONNECTION_LOG_SEND_MS * 5);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("notes the network going and coming back, with the time since the last drop", async () => {
    const s = source();
    watchConnection(s, "app");
    s.fire("error", 0);
    window.dispatchEvent(new Event("offline"));
    await vi.advanceTimersByTimeAsync(500);
    window.dispatchEvent(new Event("online"));
    s.fire("open", 1);
    await flushed();
    expect(reports[0].map((e) => [e.kind, e.msSinceDrop])).toEqual([
      ["error", undefined],
      ["offline", 0],
      ["online", 500],
      ["open", 500],
    ]);
  });

  it("keeps entries after a failed send and drops them after repeated failures", async () => {
    const s = source();
    watchConnection(s, "app");
    failing = true;
    s.fire("open", 1);
    await flushed();
    expect(reports[0]).toHaveLength(1);
    for (let i = 1; i < CONNECTION_LOG_MAX_FAILS; i++) {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(CONNECTION_LOG_SEND_MS);
    }
    expect(reports).toHaveLength(CONNECTION_LOG_MAX_FAILS);
    expect(reports.at(-1)).toHaveLength(CONNECTION_LOG_MAX_FAILS); // nothing dropped before the last failure
    failing = false;
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(CONNECTION_LOG_SEND_MS);
    expect(reports.at(-1)!.map((e) => e.kind)).toEqual(["online"]);
  });

  it("keeps at most a report's worth of entries, dropping the oldest", async () => {
    const s = source();
    watchConnection(s, "app");
    for (let i = 0; i < PAGE_CONNECTION_MAX_ENTRIES + 10; i++) s.fire("error", 0);
    s.fire("open", 1);
    await flushed();
    expect(reports[0]).toHaveLength(PAGE_CONNECTION_MAX_ENTRIES);
    expect(reports[0].at(-1)!.kind).toBe("open");
  });

  it("closes a stream exactly as before, notes it, and stops listening", async () => {
    const s = source();
    watchConnection(s, "session");
    closeConnection(s);
    expect(s.closed).toBe(true);
    expect(s.listening("open") + s.listening("error")).toBe(0);
    const t = source();
    watchConnection(t, "app");
    t.fire("open", 1);
    await flushed();
    expect(reports[0].map((e) => [e.kind, e.stream, e.readyState])).toEqual([
      ["closed", "session", 2],
      ["open", "app", 1],
    ]);
  });

  it("never opens, closes or reopens a stream on a drop", async () => {
    const s = source();
    watchConnection(s, "app");
    s.fire("error", 2);
    await vi.advanceTimersByTimeAsync(CONNECTION_LOG_SEND_MS * 3);
    expect(FakeSource.all).toHaveLength(1);
    expect(s.closed).toBe(false);
  });

  it("leaves alone a stand-in it can't listen to, and still closes it", () => {
    const bare = { close: vi.fn() } as unknown as EventSource;
    watchConnection(bare, "app");
    closeConnection(bare);
    expect(bare.close).toHaveBeenCalledTimes(1);
  });

  it("watches the app-wide stream and notes when its last user lets go", async () => {
    const events = openAppEvents()!;
    const s = FakeSource.all[0];
    s.fire("error", 0);
    events.release();
    expect(s.closed).toBe(true);
    const again = openAppEvents()!;
    FakeSource.all[1].fire("open", 1);
    await flushed();
    expect(reports[0].map((e) => [e.kind, e.stream])).toEqual([
      ["error", "app"],
      ["closed", "app"],
      ["open", "app"],
    ]);
    again.release();
  });
});
