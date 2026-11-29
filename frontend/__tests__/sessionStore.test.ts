import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../shared/types/index";
import { emptySessionState } from "../state/sessionState";
import { createSessionStore } from "../state/sessionStore";

const msg = (content: string) => ({ role: "user", content }) as ChatMessage;

describe("session store", () => {
  it("starts empty and returns what was set", () => {
    const store = createSessionStore();
    expect(store.get()).toEqual(emptySessionState());
    const messages = [msg("hi")];
    store.update({ messages, persona: "Reviewer" });
    expect(store.get().messages).toBe(messages);
    expect(store.get().persona).toBe("Reviewer");
  });

  it("drops a change that alters nothing: same object, no listener", () => {
    const store = createSessionStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const before = store.get();
    store.update({ messages: before.messages, persona: before.persona });
    store.update(() => ({}));
    expect(store.get()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
    store.update({ persona: "Other" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get()).not.toBe(before);
  });

  it("drops a change whose values have the same content as the ones held, and keeps the held objects", () => {
    const store = createSessionStore();
    store.update({ messages: [msg("hi")], todos: [{ id: "a", text: "x", done: false } as never] });
    const held = store.get();
    const listener = vi.fn();
    store.subscribe(listener);
    // A parsed copy: new objects, same words.
    store.update({ messages: [msg("hi")], todos: [{ id: "a", text: "x", done: false } as never] }, "run-running");
    expect(store.get()).toBe(held);
    expect(listener).not.toHaveBeenCalled();
    // One piece changed: only that piece is new, the other keeps its object.
    store.update({ messages: [msg("hi")], todos: [{ id: "a", text: "x", done: true } as never] });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get().messages).toBe(held.messages);
    expect(store.get().todos).not.toBe(held.todos);
  });

  it("does not report a message list with the same content as a change", () => {
    const store = createSessionStore();
    store.update({ messages: [msg("hi")] });
    const hook = vi.fn();
    store.onMessages(hook);
    store.update({ messages: [msg("hi")] }, "page");
    expect(hook).not.toHaveBeenCalled();
    store.update({ messages: [msg("hi"), msg("more")] }, "page");
    expect(hook).toHaveBeenCalledWith("msgs:page:1>2");
  });

  it("never compares a Map or a Date by content", () => {
    const store = createSessionStore();
    const listener = vi.fn();
    store.update({ persona: "A" });
    store.subscribe(listener);
    // Two different Maps have no own keys, so a plain compare would call them the same.
    store.update({ planAnchor: new Map([["a", 1]]) as never });
    store.update({ planAnchor: new Map([["b", 2]]) as never });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("gives a function update the latest state, even right after another", () => {
    const store = createSessionStore();
    store.update((s) => ({ messages: [...s.messages, msg("a")] }));
    store.update((s) => ({ messages: [...s.messages, msg("b")] }));
    store.update((s) => ({ messages: [...s.messages, msg("c")] }));
    expect(store.get().messages.map((m) => m.content)).toEqual(["a", "b", "c"]);
  });

  it("marks each change of the message list with its source and counts", () => {
    const store = createSessionStore();
    const marks: string[] = [];
    const stop = store.onMessages((m) => marks.push(m));
    store.update({ messages: [msg("a"), msg("b")] }, "server");
    store.update({ persona: "Reviewer" }, "server");
    store.update((s) => ({ messages: s.messages.slice(1) }));
    expect(marks).toEqual(["msgs:server:0>2", "msgs:page:2>1"]);
    stop();
    store.update({ messages: [] }, "server");
    expect(marks).toHaveLength(2);
  });

  it("stops calling a listener once unsubscribed", () => {
    const store = createSessionStore();
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    stop();
    store.update({ persona: "Reviewer" });
    expect(listener).not.toHaveBeenCalled();
  });
});
