import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { stepCompactionFacts } from "../why/chat";
import { buildReport, stepCompactionLine } from "../why/report";

// A plan step's own compactions (`stepContext` "compact") in the `why` report:
// the summaries it kept, and the requests cut as in trim mode because every
// try failed (replyLog.compactionFallback). No message text is printed.

const ID = "cccc1111-2222-3333-4444-555566667777";
const NOW = Date.parse("2026-11-17T11:00:00.000Z");

const messages = [
  { role: "user", content: "SECRET-USER-TEXT" },
  // Step 1 compacted once, then fell back twice.
  { role: "assistant", content: "a", planStep: "s1", replyLog: { thinking: true } },
  { role: "user", content: "SECRET-INSTRUCTION", compaction: true, planStep: "s1" },
  { role: "assistant", content: "SECRET-SUMMARY", compaction: true, planStep: "s1" },
  { role: "assistant", content: "b", planStep: "s1", replyLog: { thinking: true, compactionFallback: { tries: 2, reason: "no summary" } } },
  { role: "assistant", content: "c", planStep: "s1", replyLog: { thinking: true, compactionFallback: { tries: 2, reason: "request failed" } } },
  // Step 2 never compacted (trim mode).
  { role: "assistant", content: "d", planStep: "s2", replyLog: { thinking: true } },
];

function fixture() {
  const r = mkdtempSync(path.join(os.tmpdir(), "why-compact-"));
  mkdirSync(path.join(r, "sessions", ID), { recursive: true });
  writeFileSync(
    path.join(r, "sessions", ID, "session.json"),
    JSON.stringify({
      id: ID,
      title: "Step compaction",
      messages,
      plan: [
        { id: "s1", summary: "Compacting step", status: "done" },
        { id: "s2", summary: "Trimming step", status: "done" },
      ],
    }),
  );
  return r;
}

describe("why: a step's own compactions", () => {
  it("counts the summaries and the fallbacks by reason", () => {
    const facts = stepCompactionFacts(messages.filter((m) => m.planStep === "s1"));
    expect(facts).toEqual({ summaries: 1, fellBack: 2, reasons: { "no summary": 1, "request failed": 1 } });
    expect(stepCompactionLine(facts)).toBe("step compaction: 1 summaries, cut as in trim mode on 2 requests (no summary ×1, request failed ×1)");
  });

  it("says nothing for a step that never compacted", () => {
    expect(stepCompactionLine(stepCompactionFacts(messages.filter((m) => m.planStep === "s2")))).toBeNull();
  });

  it("prints the line under its step, with no message text", async () => {
    const text = await buildReport(ID, { root: fixture(), now: NOW });
    expect(text).toMatch(/1\. \[done\] Compacting step\n {7}thinking: [^\n]*\n {7}step compaction: 1 summaries, cut as in trim mode on 2 requests/);
    expect(text).not.toMatch(/2\. \[done\] Trimming step\n[^\n]*\n {7}step compaction/);
    expect(text).not.toContain("SECRET");
  });
});
