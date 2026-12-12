import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findChat, thinkingFacts } from "../why/chat";
import { buildReport, thinkingLine } from "../why/report";

const ID = "bbbb1111-2222-3333-4444-555566667777";
const NOW = Date.parse("2026-11-17T11:00:00.000Z");

// Step 1 ran before the new fields existed (old replies); step 2 recorded them.
const messages = [
  { role: "user", content: "SECRET-USER-TEXT" },
  { role: "assistant", content: "a", reasoning: "SECRET-THINKING", planStep: "s1", replyLog: { thinking: true } },
  { role: "tool", content: "r", toolCallId: "c1", planStep: "s1" },
  { role: "assistant", content: "b", planStep: "s1" }, // no replyLog at all
  { role: "assistant", content: "c", reasoning: "SECRET-THINKING", planStep: "s2", replyLog: { thinking: true, effort: "medium", thinkingBack: 2 } },
  { role: "assistant", content: "d", planStep: "s2", replyLog: { thinking: true, thinkingBack: 0 } },
  { role: "assistant", content: "e", planStep: "s2", replyLog: { thinking: false, thinkingBack: 0 } },
];

function fixture() {
  const r = mkdtempSync(path.join(os.tmpdir(), "why-think-"));
  mkdirSync(path.join(r, "sessions", ID), { recursive: true });
  writeFileSync(
    path.join(r, "sessions", ID, "session.json"),
    JSON.stringify({
      id: ID,
      title: "Thinking per step",
      messages,
      plan: [
        { id: "s1", summary: "Old step", status: "done" },
        { id: "s2", summary: "Recorded step", status: "done" },
        { id: "s3", summary: "Not run", status: "pending" },
      ],
    }),
  );
  return r;
}

describe("why: thinking per step", () => {
  it("counts recorded replies and names old ones as not recorded, never zero", () => {
    const old = thinkingFacts(messages.filter((m) => m.planStep === "s1"));
    expect(old).toEqual({
      requests: 2,
      asked: { count: 1, recorded: 1 },
      withReasoning: 1,
      efforts: { values: {}, recorded: 0 },
      sentBack: { count: 0, recorded: 0 },
      readBacks: { count: 0, recorded: 0 },
    });
    expect(thinkingLine(old)).toBe(
      "thinking: 2 requests, asked on 1 (not recorded on 1), reasoning in 1, efforts not recorded, earlier thinking sent back on not recorded",
    );

    const rec = thinkingFacts(messages.filter((m) => m.planStep === "s2"));
    expect(thinkingLine(rec)).toBe(
      "thinking: 3 requests, asked on 2, reasoning in 1, efforts medium ×1, none ×2, earlier thinking sent back on 1",
    );
  });

  it("names read-backs of dropped thinking only once a reply recorded them", () => {
    const read = [
      ...messages,
      { role: "assistant", content: "f", planStep: "s2", replyLog: { thinking: true, thinkingReads: 2 } },
      { role: "assistant", content: "g", planStep: "s2", replyLog: { thinking: true, thinkingReads: 0 } },
    ];
    const facts = thinkingFacts(read.filter((m) => m.planStep === "s2"));
    expect(facts.readBacks).toEqual({ count: 2, recorded: 2 });
    // The two replies that recorded it; the three before it did not.
    expect(thinkingLine(facts)).toBe(
      "thinking: 5 requests, asked on 4, reasoning in 1, efforts medium ×1, none ×2 (not recorded on 2), earlier thinking sent back on 1 (not recorded on 2), thinking read back on 2 (not recorded on 3)",
    );
    // A chat where no reply recorded them says nothing, not "not recorded".
    expect(thinkingLine(thinkingFacts(messages))).not.toContain("read back");
  });

  it("shows a line per step that ran and one for the whole chat, with no message text", async () => {
    const found = await findChat(ID, fixture(), NOW);
    expect(found.kind).toBe("found");
    const text = await buildReport(ID, { root: fixture(), now: NOW });
    expect(text).toContain(
      "  thinking: 5 requests, asked on 3 (not recorded on 1), reasoning in 2, efforts medium ×1, none ×2 (not recorded on 2), earlier thinking sent back on 1 (not recorded on 2)",
    );
    expect(text).toContain("1. [done] Old step\n       thinking: 2 requests,");
    expect(text).toContain("2. [done] Recorded step\n       thinking: 3 requests,");
    expect(text).toMatch(/3\. \[pending\] Not run\n(?! {7}thinking)/);
    expect(text).not.toContain("SECRET");
  });
});
