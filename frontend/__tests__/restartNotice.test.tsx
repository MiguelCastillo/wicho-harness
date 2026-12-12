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
  vi.useRealTimers();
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
    events().emit("restart", { id: "", state: "pending", askedAt: 100, open: 2, live: 3 });
    expect(getRestartNotice()).toEqual({ state: "pending", askedAt: 100, open: 2, live: 3 });
    events().emit("restart", { id: "", state: "idle", open: 0, live: 0 });
    // The event says nothing about the ask time: null, never a guess.
    expect(getRestartNotice()).toEqual({ state: "idle", askedAt: null, open: 0, live: 0 });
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

  it("is told for a done event when the page's own stream dropped (a fast restart)", () => {
    subscribeRestart(() => {});
    const done: number[] = [];
    subscribeRestartDone(() => done.push(1));
    // The page lived through the restart: its connection to the old server
    // dropped (the browser fires `error`), then it reconnected to the new one.
    act(() => events().emit("error", {}));
    // The new server's first word: done. Even though this page never heard a
    // pending event (the restart was over in milliseconds), it was here for
    // it, so it is told.
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 100, open: 0, live: 0 }));
    expect(done).toHaveLength(1);
    // Told once: the server keeps saying done on every event, the page is not
    // told again.
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 100, open: 0, live: 0 }));
    expect(done).toHaveLength(1);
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

  it("shows the green banner after a fast restart the page never saw go pending", () => {
    const el = draw(<RestartNotice />);
    // The restart is over in milliseconds: the page's connection drops before
    // it ever hears a pending event, then it reconnects to the new server.
    act(() => events().emit("error", {}));
    expect(el.textContent).toBe(""); // the drop alone draws nothing
    // The new server's first word: done. The page was here for it, so the
    // green banner shows even though no pending event was ever heard.
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 100, open: 0, live: 0 }));
    expect(el.textContent).toContain("The server restarted");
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

describe("the done banner clears", () => {
  // The done word is temporary: it clears by itself after 5 seconds, and the
  // user can clear it sooner. Neither is the server's state changing — the
  // timer and the button only take the word away.
  it("clears by itself after 5 seconds", () => {
    vi.useFakeTimers();
    const el = draw(<RestartNotice />);
    act(() => events().emit("restart", { id: "", kind: "pending", state: "pending", askedAt: 100, open: 1, live: 1 }));
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 100, open: 0, live: 0 }));
    expect(el.textContent).toContain("The server restarted");
    act(() => vi.advanceTimersByTime(4_000));
    expect(el.textContent).toContain("The server restarted"); // still up before 5 s
    act(() => vi.advanceTimersByTime(1_000));
    expect(el.textContent).toBe("");
  });

  it("clears sooner when the user dismisses it", () => {
    vi.useFakeTimers();
    const el = draw(<RestartNotice />);
    act(() => events().emit("restart", { id: "", kind: "pending", state: "pending", askedAt: 100, open: 1, live: 1 }));
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 100, open: 0, live: 0 }));
    const button = [...el.querySelectorAll("button")].find((b) => b.textContent === "Dismiss")!;
    expect(button).toBeDefined();
    act(() => button.click());
    expect(el.textContent).toBe("");
  });

  it("starts over when another restart is asked for", () => {
    vi.useFakeTimers();
    const el = draw(<RestartNotice />);
    act(() => events().emit("restart", { id: "", kind: "pending", state: "pending", askedAt: 100, open: 1, live: 1 }));
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 100, open: 0, live: 0 }));
    const button = [...el.querySelectorAll("button")].find((b) => b.textContent === "Dismiss")!;
    act(() => button.click());
    expect(el.textContent).toBe("");
    // Another restart: the pending banner shows again, and its done word
    // will clear on its own schedule.
    act(() => events().emit("restart", { id: "", kind: "pending", state: "pending", askedAt: 200, open: 1, live: 1 }));
    expect(el.textContent).toContain("The server is restarting");
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 200, open: 0, live: 0 }));
    expect(el.textContent).toContain("The server restarted");
    act(() => vi.advanceTimersByTime(5_000));
    expect(el.textContent).toBe("");
  });
});

describe("the banner stays in view", () => {
  // The banner is pinned to the top of the chat's scrolling area (the same
  // sticky pattern as HeldElsewhereLine in the same message stack), so a
  // restart is never scrolled out of sight — pending and done alike.
  it("pins the pending banner", () => {
    const el = draw(<RestartNotice />);
    act(() => events().emit("restart", { id: "", state: "pending", open: 0, live: 0 }));
    const alert = el.querySelector(".MuiAlert-root") as HTMLElement;
    expect(getComputedStyle(alert).position).toBe("sticky");
    expect(getComputedStyle(alert).top).toBe("0px");
  });

  it("pins the done banner", () => {
    const el = draw(<RestartNotice />);
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 100, open: 0, live: 0 }));
    // Nothing seen going: no banner at all, so nothing to pin.
    expect(el.textContent).toBe("");
    // A restart the page saw, now done: the banner shows and is pinned.
    act(() => events().emit("restart", { id: "", kind: "pending", state: "pending", askedAt: 100, open: 0, live: 0 }));
    act(() => events().emit("restart", { id: "", kind: "done", state: "idle", askedAt: 100, open: 0, live: 0 }));
    const alert = el.querySelector(".MuiAlert-root") as HTMLElement;
    expect(getComputedStyle(alert).position).toBe("sticky");
  });
});

describe("the elapsed counter", () => {
  // The counter is a difference of epoch-millisecond timestamps (the
  // server's askedAt, the page's clock), so a fake clock is enough — no
  // timezone involved.
  it("shows the seconds since the server's ask time", () => {
    vi.useFakeTimers();
    const el = draw(<RestartNotice />);
    act(() => events().emit("restart", { id: "", state: "pending", askedAt: Date.now(), open: 1, live: 1 }));
    expect(el.textContent).toContain("The server is restarting… 0s.");
  });

  it("shows no counter when the server's event carries no ask time", () => {
    vi.useFakeTimers();
    const el = draw(<RestartNotice />);
    act(() => events().emit("restart", { id: "", state: "pending", open: 1, live: 1 }));
    expect(el.textContent).toContain("The server is restarting.");
    expect(el.textContent).not.toContain("…");
  });

  it("ticks once per second from the ask time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const el = draw(<RestartNotice />);
    act(() => events().emit("restart", { id: "", state: "pending", askedAt: 8_000, open: 0, live: 0 }));
    expect(el.textContent).toContain("… 2s.");
    act(() => vi.advanceTimersByTime(3_000));
    expect(el.textContent).toContain("… 5s.");
  });

  it("stops ticking with the banner", () => {
    vi.useFakeTimers();
    const el = draw(<RestartNotice />);
    act(() => events().emit("restart", { id: "", state: "pending", askedAt: Date.now(), open: 0, live: 0 }));
    act(() => vi.advanceTimersByTime(2_000));
    // The server that comes back says idle: the banner clears, nothing left.
    act(() => events().emit("restart", { id: "", state: "idle", open: 0, live: 0 }));
    expect(el.textContent).toBe("");
    act(() => vi.advanceTimersByTime(5_000));
    expect(el.textContent).toBe("");
  });
});