// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import RestartNotice from "../components/chat/RestartNotice";
import { getRestartNotice, resetRestartNotice, subscribeRestart } from "../state/restartNotice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  resetRestartNotice();
  vi.unstubAllGlobals();
});

function draw(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

beforeEach(() => {
  FakeSource.all = [];
  vi.stubGlobal("EventSource", FakeSource);
});

describe("the page's restart state", () => {
  it("stays null until the server's event says something", () => {
    subscribeRestart(() => {});
    expect(getRestartNotice()).toBeNull();
  });

  it("keeps what the server's event says, counts and all", () => {
    subscribeRestart(() => {});
    events().emit("restart", { id: "", state: "pending", open: 2, live: 3 });
    expect(getRestartNotice()).toEqual({ state: "pending", open: 2, live: 3 });
    events().emit("restart", { id: "", state: "idle", open: 0, live: 0 });
    expect(getRestartNotice()).toEqual({ state: "idle", open: 0, live: 0 });
  });

  it("tells every listener, and opens one stream however many listen", () => {
    const seen: (string | null)[] = [];
    subscribeRestart((n) => seen.push(n?.state ?? null));
    subscribeRestart((n) => seen.push(n?.state ?? null));
    events().emit("restart", { id: "", state: "pending", open: 1, live: 1 });
    expect(seen).toEqual([null, null, "pending", "pending"]);
    expect(FakeSource.all).toHaveLength(1);
  });

  it("lets go of the stream when the last listener goes", () => {
    const off = subscribeRestart(() => {});
    expect(events().closed).toBe(false);
    off();
    expect(events().closed).toBe(true);
  });
});

describe("the restart notice in the chat", () => {
  it("draws nothing before the server's event says pending", () => {
    const el = draw(<RestartNotice />);
    expect(el.textContent).toBe("");
  });

  it("appears when the server's event says the restart is pending", () => {
    const el = draw(<RestartNotice />);
    act(() => events().emit("restart", { id: "", state: "pending", open: 1, live: 1 }));
    expect(el.textContent).toContain("The server is restarting");
    expect(el.querySelector(".MuiAlert-action")).toBeNull(); // the banner rule: no action slot
  });

  it("clears when the new server says idle (its event after the snapshot)", () => {
    const el = draw(<RestartNotice />);
    act(() => events().emit("restart", { id: "", state: "pending", open: 1, live: 1 }));
    expect(el.textContent).toContain("The server is restarting");
    // The server that comes back tells its snapshot's restart event: idle.
    act(() => events().emit("restart", { id: "", state: "idle", open: 0, live: 0 }));
    expect(el.textContent).toBe("");
  });

  it("a page that opens mid-restart is told at once by the event", () => {
    // The stream's first restart event arrives right after the snapshot.
    subscribeRestart(() => {});
    act(() => events().emit("restart", { id: "", state: "pending", open: 0, live: 2 }));
    const el = draw(<RestartNotice />);
    expect(el.textContent).toContain("The server is restarting");
  });
});