import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { VerificationsSummary } from "../components/settings/UsageSection";

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

describe("verifications on the usage page", () => {
  it("says there are none yet when nothing was verified", () => {
    const html = renderToStaticMarkup(
      <VerificationsSummary checks={{ count: 0, fixes: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }} />,
    );
    expect(text(html)).toContain("No verifications yet.");
  });

  it("gives the count, the corrections and the tokens", () => {
    const html = renderToStaticMarkup(
      <VerificationsSummary checks={{ count: 3, fixes: 1, tokens: { input: 1200, output: 45, cacheRead: 900, cacheWrite: 30 } }} />,
    );
    expect(text(html)).toContain(
      `3 verifications, 1 asked for a correction. They used ${(1200).toLocaleString()} fresh input, 45 output, 900 read from cache and 30 written to cache.`,
    );
  });

  it("says one verification, not one verifications", () => {
    const html = renderToStaticMarkup(
      <VerificationsSummary checks={{ count: 1, fixes: 0, tokens: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 } }} />,
    );
    expect(text(html)).toContain("1 verification, 0 asked for a correction.");
  });
});
