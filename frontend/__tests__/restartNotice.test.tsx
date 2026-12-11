// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import RestartNotice from "../components/chat/RestartNotice";
import { getRestartNotice, resetRestartNotice, subscribeRestart, subscribeRestartDone } from "../state/restartNotice";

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

describe("the restart done signal", () => {
  it("is told once when the server's event says a restart it saw going is done", () => {
    subscribeRestart(() => {});
    const done: number[] = [];
    subscribeRestartDone(() => done.push(1));
    // The restart goes pending: the page saw it.
    act(() => events().emit("restart", { id: "", kind: "pending", state: "pending", askedAt: 100, open: 1, live: 1 }));
    expect(done).toHaveLength(0);
    // The new server's word: done.
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 100, open: 0, live: 0 }));
    expect(done).toHaveLength(1);
    // A later idle with no kind (a plain stop, a fresh stream) says nothing.
    act(() => events().emit("restart", { id: "", state: "idle", askedAt: null, open: 0, live: 0 }));
    expect(done).toHaveLength(1);
  });

  it("is not told for a done event when the page never saw a restart going", () => {
    subscribeRestart(() => {});
    const done: number[] = [];
    subscribeRestartDone(() => done.push(1));
    // A page that opens after the restart: the first event it hears is the
    // new server's "done". Nothing on this page saw a restart, so nothing is
    // announced — the server's word, not the page's guess.
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 100, open: 0, live: 0 }));
    expect(done).toHaveLength(0);
  });

  it("lets go of the done listener without closing the stream others use", () => {
    subscribeRestart(() => {});
    const off = subscribeRestartDone(() => {});
    expect(events().closed).toBe(false);
    off();
    expect(events().closed).toBe(false); // the restart listener still holds it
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
    // The wording follows the server's own count: nothing is cut, replies finish.
    expect(el.textContent).toContain("Waiting for 1 in-flight reply to finish. Nothing is cut.");
    expect(el.querySelector(".MuiAlert-action")).toBeNull(); // the banner rule: no action slot
  });

  it("counts replies the way the server's event counts them, plural and all", () => {
    const el = draw(<RestartNotice />);
    act(() => events().emit("restart", { id: "", state: "pending", open: 3, live: 4 }));
    expect(el.textContent).toContain("Waiting for 3 in-flight replies to finish");
    act(() => events().emit("restart", { id: "", state: "pending", open: 0, live: 1 }));
    expect(el.textContent).toContain("Nothing is in flight");
    expect(el.textContent).not.toContain("Waiting for");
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

  it("says the restart is done when the new server's event says so", () => {
    const el = draw(<RestartNotice />);
    // The restart goes pending: the banner says the server is restarting.
    act(() => events().emit("restart", { id: "", kind: "pending", state: "pending", askedAt: 100, open: 1, live: 1 }));
    expect(el.textContent).toContain("The server is restarting");
    // The new server's event says the restart is done: the banner says so,
    // drawn from the server's own `kind`, never worked out by the page.
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 100, open: 0, live: 0 }));
    expect(el.textContent).toContain("The server restarted");
    expect(el.textContent).not.toContain("The server is restarting");
  });

  it("draws nothing for a done event when the page never saw a restart going", () => {
    const el = draw(<RestartNotice />);
    // A page that opens after the restart: the first event it hears is the
    // new server's "done". Nothing on this page saw a restart, so nothing is
    // drawn — the server's word, not the page's guess.
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 100, open: 0, live: 0 }));
    expect(el.textContent).toBe("");
  });
});