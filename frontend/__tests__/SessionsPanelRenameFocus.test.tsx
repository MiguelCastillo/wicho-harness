// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SessionSummary } from "../../shared/types/index";
import SessionsPanel from "../components/work/SessionsPanel";

const session = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: "s1",
  title: "A chat",
  updatedAt: Date.now(),
  ...over,
});

// The rename field only exists while a session is being renamed; the panel's
// other inputs (the filter selects) carry a hidden input, so scope by the
// field's own placeholder.
const renameInput = () => document.body.querySelector<HTMLInputElement>('input[placeholder="Session name"]');

describe("SessionsPanel rename focus", () => {
  let host: HTMLDivElement;
  let root: Root | null = null;
  const onRename = vi.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    onRename.mockClear();
  });

  // Every mount is unmounted even when a test fails midway, so no drawer or
  // menu portal outlives its test.
  afterEach(() => {
    const r = root;
    root = null;
    if (r) act(() => r.unmount());
    host.remove();
  });

  // The panel as a phone sees it: a Drawer over the chat, with one session.
  const mount = async () => {
    const r = createRoot(host);
    root = r;
    await act(async () =>
      r.render(
        <SessionsPanel
          sessions={[session()]}
          currentId="s1"
          open
          narrow
          busy={false}
          attention={new Set()}
          inProgress={new Set()}
          onSelect={() => {}}
          onNew={() => {}}
          onNewNested={() => {}}
          onDelete={() => {}}
          onRename={onRename}
          onGroup={() => {}}
          onClose={() => {}}
        />,
      ),
    );
  };

  const actionsButton = () =>
    [...document.body.querySelectorAll<HTMLElement>("button")].find((b) =>
      (b.getAttribute("aria-label") ?? "").startsWith("Actions for"),
    )!;
  const renameItem = () =>
    [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((mi) =>
      mi.textContent!.includes("Rename"),
    )!;

  it("keeps the rename field focused after the menu closes, and saves only when the user acts", async () => {
    await mount();
    // Open the row's action menu, then pick Rename.
    await act(async () => actionsButton().click());
    expect(renameItem()).toBeTruthy();
    await act(async () => renameItem().click());
    // Let the menu's exit transition finish, as its portal outlives the
    // close until then (the focus restore itself happens when the menu's
    // `open` flips, not when its portal leaves).
    await act(async () => new Promise((r) => setTimeout(r, 500)));
    // The menu is gone and the field is there, holding the current title…
    expect(document.body.querySelector('[role="menuitem"]')).toBeNull();
    const input = renameInput();
    expect(input).toBeTruthy();
    expect(input!.value).toBe("A chat");
    // …and it still has keyboard focus. MUI's modal focus trap would
    // otherwise put focus back on the row as the menu unmounts — after the
    // field's autoFocus — and the field's blur handler would save and
    // remove it, so the Rename tap looks like it did nothing.
    expect(document.activeElement).toBe(input);
    // Nothing saved yet: the rename waits for the user's action.
    expect(onRename).not.toHaveBeenCalled();
    // Escape cancels without saving.
    await act(async () => {
      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(renameInput()).toBeNull();
    expect(onRename).not.toHaveBeenCalled();
  });
});