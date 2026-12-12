// read_thinking: reads a left-out reply's reasoning back by the id its app
// note names, from the chat's saved session.json. Id-only, no approval, and
// an unknown id is a plain error the model can act on.

import { describe, expect, it, vi } from "vitest";
import type { ToolContext } from "../tools/toolkit.ts";

// Home is a temp folder before anything loads: never the real data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { THINKING_TOOLS } = await import("../tools/thinking.ts");
const { THINKING_TOOL, thinkingId, thinkingNote } = await import("../../shared/harness/index.ts");
const { allToolNames, toolSpecs } = await import("../tools/tools.ts");
const { writeSession } = await import("../sessions/sessionFile.ts");

const tool = THINKING_TOOLS[0];
const ctx = (chatId = "rt1") => ({ store: {}, chatId, attachments: [], approved: null, todos: [] }) as unknown as ToolContext;

const REASONING = "Let me weigh the two options before answering.";
const ID = thinkingId(REASONING);

// A session with one reply that thought, one without, and a user message.
const saved = async (id: string, reasoning = REASONING) => {
  await writeSession(id, {
    id,
    messages: [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello", ...(reasoning ? { reasoning } : {}) },
      { role: "tool", content: "done", toolCallId: "x" },
    ],
  });
};

describe("registration", () => {
  it("is the tool the note names, and registered", () => {
    expect(tool.name).toBe(THINKING_TOOL);
    expect(allToolNames()).toContain(THINKING_TOOL);
    // Registered through the registry, so every call is audited (auditCoverage).
    const spec = toolSpecs().find((t) => t.name === THINKING_TOOL)!;
    expect(spec).toBeDefined();
  });

  it("takes the id only, and its audit facts are the id, never the reasoning", () => {
    const def: any = tool.definition;
    expect(Object.keys(def.function.parameters.properties)).toEqual(["id"]);
    expect(def.function.parameters.required).toEqual(["id"]);
    expect(tool.audit!({ id: ID })).toEqual({ thinkingId: ID });
    expect(JSON.stringify(tool.audit!({ id: ID }))).not.toContain(REASONING);
  });
});

describe("reading a saved reasoning back", () => {
  it("returns the full reasoning for the id its text hashes to", async () => {
    await saved("rt1");
    expect(await tool.run(ctx("rt1"), { id: ID })).toBe(REASONING);
  });

  it("reads through a step's check id (<session>:check)", async () => {
    await saved("rt2");
    expect(await tool.run(ctx("rt2:check"), { id: ID })).toBe(REASONING);
  });

  it("reads a reply from before the history start, after compaction moved it", async () => {
    // Compaction moves contextStart past the reply that thought; its note may
    // still sit in a summary the model sees, so the saved history before the
    // start must stay readable.
    const messages = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello", reasoning: REASONING },
      { role: "user", content: "and then?" },
      { role: "assistant", content: "then this", reasoning: "Later reasoning, a different id." },
      { role: "user", content: "more" },
    ];
    await writeSession("rt7", { id: "rt7", contextStart: 3, messages });
    const at = messages.findIndex((m: any) => m.reasoning === REASONING);
    expect(at).toBeLessThan(3);
    expect(await tool.run(ctx("rt7"), { id: ID })).toBe(REASONING);
  });

  it("works with an id taken straight out of the app note", async () => {
    await saved("rt3");
    const note = thinkingNote(ID);
    const id = /id (th-[0-9a-f]{16})/.exec(note)![1];
    expect(await tool.run(ctx("rt3"), { id })).toBe(REASONING);
  });
});

describe("errors the model can act on", () => {
  it("an unknown id says where ids come from", async () => {
    await saved("rt4");
    await expect(tool.run(ctx("rt4"), { id: thinkingId("never written") })).rejects.toThrow(
      /No thinking with id th-[0-9a-f]{16} is saved in this chat\. Ids come from app notes/,
    );
  });

  it("a chat with no saved reasoning refuses the same way", async () => {
    await writeSession("rt5", { id: "rt5", messages: [{ role: "user", content: "hi" }] });
    await expect(tool.run(ctx("rt5"), { id: ID })).rejects.toThrow(/No thinking with id/);
  });

  it("a session that doesn't exist refuses the same way, no crash", async () => {
    await expect(tool.run(ctx("rt-missing"), { id: ID })).rejects.toThrow(/No thinking with id/);
  });

  it("refuses a missing or malformed id, naming the shape", async () => {
    await expect(tool.run(ctx("rt6"), {})).rejects.toThrow(/Call read_thinking with id/);
    await expect(tool.run(ctx("rt6"), { id: "  " })).rejects.toThrow(/Call read_thinking with id/);
    await expect(tool.run(ctx("rt6"), { id: "/some/path" })).rejects.toThrow(/isn't a thinking id/);
    await expect(tool.run(ctx("rt6"), { id: `TH-${ID.slice(3).toUpperCase()}` })).rejects.toThrow(/isn't a thinking id/);
  });
});