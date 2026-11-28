// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import TodoRow from "../components/work/TodoRow";
import MyTodos from "../components/work/MyTodos";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};
let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
});
const mount = (ui: React.ReactElement) => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(ui));
};
const click = (el: Element) => act(() => (el as HTMLElement).click());
const startButton = (summary: string) => document.querySelector(`button[aria-label="Start: ${summary}"]`)!;
const dialogOpen = () => !!document.querySelector('[role="dialog"]');

describe("starting a todo is an explicit action", () => {
  it("does nothing when the todo's text is pressed", () => {
    const onStart = vi.fn();
    mount(<TodoRow summary="Fix the bug" detail="Chat A · 1h ago" sessionTitle="Chat A" onStart={onStart} onOpenSession={noop} onDone={noop} onRemove={noop} />);
    click(document.body.querySelector("[data-testid=todo-row]")!.querySelector("p")!);
    click(Array.from(document.querySelectorAll("p")).find((p) => p.textContent === "Chat A · 1h ago")!);
    expect(onStart).toHaveBeenCalledTimes(0);
  });

  it("the text is not a button", () => {
    mount(<TodoRow summary="Fix the bug" detail="d" sessionTitle="Chat A" onStart={noop} onOpenSession={noop} onDone={noop} onRemove={noop} />);
    const buttons = Array.from(document.querySelectorAll("button"));
    expect(buttons.some((b) => b.textContent?.includes("Fix the bug"))).toBe(false);
  });

  it("calls onStart once when Start is pressed", () => {
    const onStart = vi.fn();
    mount(<TodoRow summary="Fix the bug" detail="d" sessionTitle="Chat A" onStart={onStart} onOpenSession={noop} onDone={noop} onRemove={noop} />);
    click(startButton("Fix the bug"));
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it("in My Todos, the dialog closes and onStart gets the ids and summary only after Start", async () => {
    const onStart = vi.fn();
    const groups = [{ sessionId: "s1", title: "Chat A", updatedAt: 1, todos: [{ id: "t1", summary: "One" }] }];
    mount(<MyTodos groups={groups} onStart={onStart} onOpenSession={noop} onEdit={async () => {}} onRestore={async () => {}} defaultOpen disablePortal />);
    click(Array.from(document.querySelectorAll("p")).find((p) => p.textContent === "One")!);
    expect(onStart).toHaveBeenCalledTimes(0);
    expect(dialogOpen()).toBe(true);
    click(startButton("One"));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledWith({ sessionId: "s1", todoId: "t1", summary: "One" });
    // The dialog fades out, then is removed.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(dialogOpen()).toBe(false);
    expect(document.querySelector("[data-testid=todo-row]")).toBeNull();
  });
});
