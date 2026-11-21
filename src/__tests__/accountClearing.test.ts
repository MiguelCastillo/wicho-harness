import { describe, expect, it } from "vitest";
import { connection } from "../connections/index";

// How each vendor's own clearing of old tool results comes off the context
// buckets. Shared code only asks the connection.

const buckets = { system: 100, tools: 50, skills: 300, conversation: 100 };

describe("accountClearing", () => {
  it("llama.cpp clears nothing: buckets stay as counted", () => {
    expect(connection("llama").accountClearing(buckets, 0)).toEqual(buckets);
    expect(connection("llama").accountClearing(buckets, 250)).toEqual(buckets);
  });

  it("Claude takes cleared tokens off skills and conversation in proportion", () => {
    const out = connection("anthropic").accountClearing(buckets, 200);
    expect(out.skills).toBe(150); // 3/4 of 200 off skills
    expect(out.conversation).toBe(50); // 1/4 off conversation
    expect(out.system).toBe(100);
    expect(out.tools).toBe(50);
  });

  it("Claude leaves buckets alone when nothing was cleared", () => {
    expect(connection("anthropic").accountClearing(buckets, 0)).toEqual(buckets);
  });

  it("Claude never goes below zero when more was cleared than skills and conversation hold", () => {
    const out = connection("anthropic").accountClearing(buckets, 5000);
    expect(out).toEqual({ system: 100, tools: 50, skills: 0, conversation: 0 });
  });

  it("Claude copes with an empty skills or conversation bucket", () => {
    const c = connection("anthropic");
    expect(c.accountClearing({ system: 1, tools: 1, skills: 0, conversation: 40 }, 15)).toEqual({ system: 1, tools: 1, skills: 0, conversation: 25 });
    expect(c.accountClearing({ system: 1, tools: 1, skills: 0, conversation: 0 }, 15)).toEqual({ system: 1, tools: 1, skills: 0, conversation: 0 });
  });

  it("Claude ignores negative or unreadable cleared counts", () => {
    const c = connection("anthropic");
    expect(c.accountClearing(buckets, -10)).toEqual(buckets);
    expect(c.accountClearing(buckets, NaN)).toEqual(buckets);
  });
});
