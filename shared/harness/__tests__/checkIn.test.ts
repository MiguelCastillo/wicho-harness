import { describe, expect, it } from "vitest";
import { checkInPrompt } from "../checkIn";
import type { CheckInDigest } from "../progress";

const digest: CheckInDigest = {
  rounds: 20,
  edits: { "src/a.ts": 5, "src/b.ts": 1 },
  commands: 8,
  distinctOutputs: 2,
  failed: 6,
  rereads: 3,
  violations: {},
  due: [],
  misses: [],
};

describe("checkInPrompt", () => {
  it("quotes the recorded facts as short lines, most-edited file first", () => {
    const text = checkInPrompt(digest);
    expect(text).toContain("- Rounds: 20\n");
    expect(text).toContain("- Files edited: src/a.ts (5 times), src/b.ts (1 time)\n");
    expect(text).toContain("- Commands run: 8, with 2 different outputs\n");
    expect(text).toContain("- Calls that failed (an Error: result or a non-zero exit code): 6\n");
    expect(text).toContain("- Files read again with nothing written to them since: 3\n");
  });

  it("says none when nothing was edited, and one output in the singular", () => {
    const text = checkInPrompt({ rounds: 5, edits: {}, commands: 1, distinctOutputs: 1, failed: 0, rereads: 0, violations: {}, due: [], misses: [] });
    expect(text).toContain("- Files edited: none\n");
    expect(text).toContain("- Commands run: 1, with 1 different output\n");
  });

  it("lists each due signal with its fact, count, subjects and its own request", () => {
    const text = checkInPrompt({ ...digest, due: [{ kind: "k", fact: "Things done again", request: "Say why.", hits: 3, involved: ["a.ts", "b.ts"] }] });
    expect(text).toContain("What made this check-in due:\n- Things done again: 3 times (a.ts, b.ts). Say why.");
    expect(text).not.toMatch(/Did that happen/);
    expect(checkInPrompt(digest)).not.toMatch(/What made this check-in due/);
  });

  it("quotes the previous answer about the same signal on one line, cut short, and asks whether it happened", () => {
    const previous = `I will grep for the caller\ninstead. ${"x".repeat(400)}`;
    const text = checkInPrompt({ ...digest, due: [{ kind: "k", fact: "F", request: "R.", hits: 3, involved: ["a"], previous }] });
    expect(text).toContain('  At the last check-in about this you wrote: "I will grep for the caller instead. xxx');
    expect(text).toContain('…" Did that happen? Say so in one line.');
    expect(text).not.toContain("x".repeat(301));
  });

  it("asks for a free-text answer: the guess, the evidence, the doubt and the next action, with no status line", () => {
    const text = checkInPrompt(digest);
    expect(text).not.toMatch(/STATUS/);
    expect(text).toMatch(/current guess/);
    expect(text).toMatch(/last attempts actually showed/);
    expect(text).toMatch(/assumption or a test could be wrong/);
    expect(text).toMatch(/do next/);
    expect(text).toMatch(/tool calls in this answer are refused/);
  });
});
