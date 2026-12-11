// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getUpdateNotice, resetUpdateNotice, subscribeUpdate } from "../state/updateNotice";
import { resetAppEvents } from "../state/appEvents";

// A stand-in for the browser's EventSource that the test feeds by hand.
class FakeSource {
  static all: FakeSource[] = [];
  closed = false;
  private handlers = new Map<string, ((e: { data: string }) => void)[]>();
  constructor(public url: string) {
    FakeSource.all.push(this);
  }
  addEventListener(type: string, fn: (e: { data: string }) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  removeEventListener() {}
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    for (const fn of this.handlers.get(type) ?? []) fn({ data: JSON.stringify(data) });
  }
}
const events = () => FakeSource.all.find((s) => s.url === "/api/events")!;

beforeEach(() => {
  FakeSource.all = [];
  // The shared stream lives in another module and survives between tests:
  // both forget it, so every test starts with no connection.
  resetUpdateNotice();
  resetAppEvents();
  vi.stubGlobal("EventSource", FakeSource);
});

describe("the page's update state", () => {
  it("stays null until the server's event says something", () => {
    subscribeUpdate(() => {});
    expect(getUpdateNotice()).toBeNull();
  });

  it("keeps what the server's event says", () => {
    subscribeUpdate(() => {});
    events().emit("update", { id: "", updateAvailable: true, builtAt: 123 });
    expect(getUpdateNotice()).toEqual({ updateAvailable: true, builtAt: 123 });
    events().emit("update", { id: "", updateAvailable: false, builtAt: 0 });
    expect(getUpdateNotice()).toEqual({ updateAvailable: false, builtAt: 0 });
  });

  it("reads a missing answer as no update, never a guess", () => {
    subscribeUpdate(() => {});
    events().emit("update", { id: "" });
    expect(getUpdateNotice()).toEqual({ updateAvailable: false, builtAt: 0 });
  });

  it("tells every listener, and opens one stream however many listen", () => {
    const seen: (boolean | null)[] = [];
    subscribeUpdate((n) => seen.push(n?.updateAvailable ?? null));
    subscribeUpdate((n) => seen.push(n?.updateAvailable ?? null));
    events().emit("update", { id: "", updateAvailable: true, builtAt: 5 });
    expect(seen).toEqual([null, null, true, true]);
    expect(FakeSource.all).toHaveLength(1);
  });

  it("lets go of the stream when the last listener goes", () => {
    const off = subscribeUpdate(() => {});
    expect(events().closed).toBe(false);
    off();
    expect(events().closed).toBe(true);
  });
});