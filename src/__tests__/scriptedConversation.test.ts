import { describe, expect, it } from "vitest";
import { scriptedRequests } from "../../scripts/scriptedConversation.ts";

describe("scripted bench conversation", () => {
  it("asks the model at each user message and each tool result", () => {
    const r = scriptedRequests("run-a", true);
    expect(r.map((x) => `${x.turn}:${x.step}`)).toEqual(["1:reply", "2:reply", "2:after tool", "3:reply", "4:reply", "5:reply", "5:after tool", "6:reply"]);
    expect(r.filter((x) => x.step === "after tool").every((x) => x.round > 0)).toBe(true);
    expect(r.filter((x) => x.step === "reply").every((x) => x.round === 0)).toBe(true);
  });

  it("each request starts with exactly the previous request's messages (what a cache needs)", () => {
    for (const on of [true, false]) {
      const r = scriptedRequests("run-b", on);
      for (let i = 1; i < r.length; i++) {
        const prev = JSON.stringify(r[i - 1].messages);
        const now = JSON.stringify(r[i].messages);
        // Compare the arrays element by element, not by text, so a closing bracket doesn't matter.
        expect(r[i].messages.length).toBeGreaterThan(r[i - 1].messages.length);
        expect(r[i].messages.slice(0, r[i - 1].messages.length)).toEqual(r[i - 1].messages);
        expect(now.startsWith(prev.slice(0, -1))).toBe(true);
      }
    }
  });

  it("mode on sends reasoning back and mode off sends none", () => {
    const on = JSON.stringify(scriptedRequests("run-c", true).at(-1)!.messages);
    const off = JSON.stringify(scriptedRequests("run-c", false).at(-1)!.messages);
    expect(on).toContain("reasoning_content");
    expect(off).not.toContain("reasoning_content");
  });

  it("a run id on the first system line makes every run cold", () => {
    const a = scriptedRequests("run-1", false)[0].messages[0] as any;
    const b = scriptedRequests("run-2", false)[0].messages[0] as any;
    expect(a.content.split("\n")[0]).toBe("Run run-1");
    expect(a.content).not.toBe(b.content);
  });
});
