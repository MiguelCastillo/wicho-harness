import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import ContextBreakdown from "../ContextBreakdown";
import { breakdownRows } from "../contextBuckets";

const buckets = { system: 100, tools: 200, skills: 300, conversation: 400 };

describe("context breakdown in the popover", () => {
  it("draws a bar and a row per bucket, plus the leftover", () => {
    const html = renderToStaticMarkup(<ContextBreakdown total={1500} buckets={buckets} />);
    for (const key of ["system", "tools", "skills", "conversation", "leftover"]) {
      expect(html).toContain(`data-row="${key}"`);
      expect(html).toContain(`data-segment="${key}"`);
    }
    for (const label of ["System", "Tools", "Skills", "Conversation", "Not accounted for"]) expect(html).toContain(label);
    expect(html).toContain("500"); // leftover: 1500 - 1000
    expect(html).not.toContain("skills context");
  });

  it("draws nothing without a stored breakdown", () => {
    expect(renderToStaticMarkup(<ContextBreakdown total={1500} />)).toBe("");
  });

  it("the four estimates plus the leftover equal the server's total", () => {
    const rows = breakdownRows(1500, buckets);
    expect(rows.reduce((n, r) => n + r.tokens, 0)).toBe(1500);
    expect(rows.reduce((n, r) => n + r.percent, 0)).toBeCloseTo(100);
  });

  it("a total below the estimates gives a leftover of zero, not a negative", () => {
    const rows = breakdownRows(800, buckets);
    expect(rows[4].tokens).toBe(0);
  });
});
