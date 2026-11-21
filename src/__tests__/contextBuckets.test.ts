import { describe, expect, it } from "vitest";
import { countBuckets } from "../contextBuckets";
import { toolResultStub, tokensOf } from "../toolResults";

const tools = [{ name: "read_file", description: "Read a file" }];
const skillChat = [
  { role: "user", content: "use the skill" },
  { role: "assistant", content: "", toolCalls: [{ id: "a", name: "load_skill", arguments: '{"name":"x"}' }] },
  { role: "tool", content: "s".repeat(400), toolCallId: "a" },
  { role: "assistant", content: "", toolCalls: [{ id: "b", name: "read_file", arguments: "{}" }] },
  { role: "tool", content: "f".repeat(800), toolCallId: "b" },
];

describe("countBuckets", () => {
  it("puts each piece in exactly one bucket", () => {
    const b = countBuckets("p".repeat(40), tools, skillChat);
    expect(b.system).toBe(10);
    expect(b.tools).toBe(tokensOf(JSON.stringify(tools).length));
    expect(b.skills).toBe(100);
    expect(b.conversation).toBe(
      tokensOf("use the skill".length) + tokensOf("load_skill".length + '{"name":"x"}'.length) + tokensOf("read_file".length + 2) + 200,
    );
  });

  it("counts a skill replaced by the removed note as the note's size", () => {
    const note = toolResultStub("load_skill", 400);
    const chat = skillChat.map((m) => (m.toolCallId === "a" ? { ...m, content: note } : m));
    expect(countBuckets("", undefined, chat).skills).toBe(tokensOf(note.length));
  });

  it("gives tools 0 for none or an empty list", () => {
    expect(countBuckets("s", undefined, []).tools).toBe(0);
    expect(countBuckets("s", [], []).tools).toBe(0);
  });

  it("gives skills 0 when no skill was opened", () => {
    expect(countBuckets("s", tools, skillChat.slice(0, 1).concat(skillChat.slice(3))).skills).toBe(0);
  });

  it("sums to the sum of the parts", () => {
    const system = "p".repeat(40);
    const b = countBuckets(system, tools, skillChat);
    const parts =
      tokensOf(system.length) +
      tokensOf(JSON.stringify(tools).length) +
      skillChat.reduce((n, m) => n + tokensOf(m.content.length + (m.toolCalls ?? []).reduce((k, c) => k + c.name.length + c.arguments.length, 0)), 0);
    expect(b.system + b.tools + b.skills + b.conversation).toBe(parts);
  });
});
