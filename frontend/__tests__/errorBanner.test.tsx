// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import ErrorBanner from "../components/chat/ErrorBanner";
import {
  dismissVisible,
  emptyChatErrors,
  setGlobal,
  setSession,
  visibleEntry,
  type ChatError,
} from "../state/chatErrors";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
});

function draw(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

const buttons = (el: HTMLElement) => [...el.querySelectorAll("button")].map((b) => b.textContent);

const transient: ChatError = { message: "Can't reach the wicho server, so your chats list didn't load.", kind: "transient", recheck: "load:sessions" };
const dismissible: ChatError = { message: "Refused", kind: "dismissible" };

describe("ErrorBanner", () => {
  it("a transient error has Try again, and pressing it calls the recheck", () => {
    const onTryAgain = vi.fn();
    const onDismiss = vi.fn();
    const el = draw(<ErrorBanner error={transient} onTryAgain={onTryAgain} onDismiss={onDismiss} />);
    expect(buttons(el)).toEqual(["Try again"]);
    expect(el.textContent).toContain("your chats list didn't load");
    act(() => el.querySelector("button")!.click());
    expect(onTryAgain).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("a dismissible error has Dismiss, and pressing it dismisses", () => {
    const onTryAgain = vi.fn();
    const onDismiss = vi.fn();
    const el = draw(<ErrorBanner error={dismissible} onTryAgain={onTryAgain} onDismiss={onDismiss} />);
    expect(buttons(el)).toEqual(["Dismiss"]);
    act(() => el.querySelector("button")!.click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onTryAgain).not.toHaveBeenCalled();
  });

  it("a transient error with nothing to recheck gets Dismiss, not a Try again that does nothing", () => {
    const el = draw(<ErrorBanner error={{ message: "x", kind: "transient" }} onDismiss={() => {}} />);
    expect(buttons(el)).toEqual(["Dismiss"]);
  });

  it("an error copied from the server's run is drawn as a plain message", () => {
    const el = draw(<ErrorBanner error={dismissible} fromRun onTryAgain={() => {}} onDismiss={() => {}} />);
    expect(buttons(el)).toEqual([]);
    expect(el.textContent).toContain("Refused");
  });

  it("draws the buttons in the actions row, never the Alert action slot", () => {
    const el = draw(<ErrorBanner error={transient} onTryAgain={() => {}} onDismiss={() => {}} />);
    expect(el.querySelector(".MuiAlert-action")).toBeNull();
    expect(el.querySelector(".MuiAlert-message")!.contains(el.querySelector("button"))).toBe(true);
  });
});

describe("dismissVisible", () => {
  it("clears the open session's own entry and leaves the global one", () => {
    let s = setGlobal(emptyChatErrors, transient);
    s = setSession(s, "a", dismissible);
    s = setSession(s, "b", { message: "other", kind: "dismissible" });
    const next = dismissVisible(s, "a");
    expect(next.bySession.a).toBeUndefined();
    expect(next.bySession.b?.message).toBe("other");
    expect(next.global).toEqual(transient);
    expect(visibleEntry(next, "a")).toEqual(transient);
  });

  it("clears the global entry when the open session has none, and leaves other sessions' entries", () => {
    let s = setGlobal(emptyChatErrors, dismissible);
    s = setSession(s, "b", { message: "other", kind: "dismissible" });
    const next = dismissVisible(s, "a");
    expect(next.global).toBeNull();
    expect(next.bySession.b?.message).toBe("other");
  });
});
