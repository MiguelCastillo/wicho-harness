import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../types/index.ts";
import { splitAsides, weaveAsides } from "../asides.ts";

const call = (id: string): ChatMessage => ({ role: "assistant", content: `call ${id}` });
const result = (id: string): ChatMessage => ({ role: "tool", content: `result ${id}` });
const q: ChatMessage = { role: "user", content: "side q", aside: true };
const a: ChatMessage = { role: "assistant", content: "side a", aside: true };
const user: ChatMessage = { role: "user", content: "hi" };
const text = (ms: ChatMessage[]) => ms.map((m) => m.content);

describe("weaveAsides keeps a call and its results together", () => {
  it("puts a side question asked while a call waits after the result that arrives later", () => {
    // Asked when only the call was there: the group sits right after the call.
    const groups = [{ at: 2, messages: [q, a] }];
    const plain = [user, call("1"), result("1")];
    expect(text(weaveAsides(plain, groups))).toEqual(["hi", "call 1", "result 1", "side q", "side a"]);
  });

  it("puts a group that falls between two results after both", () => {
    const plain = [user, call("1"), result("1"), result("2"), { role: "assistant", content: "done" } as ChatMessage];
    const groups = [{ at: 3, messages: [q, a] }];
    expect(text(weaveAsides(plain, groups))).toEqual(["hi", "call 1", "result 1", "result 2", "side q", "side a", "done"]);
  });

  it("heals an order already saved as call, aside, aside, result", () => {
    const broken = [user, call("1"), q, a, result("1")];
    const { plain, groups } = splitAsides(broken);
    expect(text(weaveAsides(plain, groups))).toEqual(["hi", "call 1", "result 1", "side q", "side a"]);
  });

  it("changes nothing when no group is inside a call and its results", () => {
    const plain = [user, call("1"), result("1"), user];
    const groups = [
      { at: 1, messages: [q] },
      { at: 3, messages: [a] },
    ];
    expect(text(weaveAsides(plain, groups))).toEqual(["hi", "side q", "call 1", "result 1", "side a", "hi"]);
    const whole = [user, q, a, call("1"), result("1")];
    const s = splitAsides(whole);
    expect(weaveAsides(s.plain, s.groups)).toEqual(whole);
    expect(weaveAsides(plain, [])).toBe(plain);
  });
});
