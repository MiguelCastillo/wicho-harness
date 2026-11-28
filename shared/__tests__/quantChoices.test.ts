import { describe, expect, it } from "vitest";
import { barFractions, downloadedLabel, formatBytes, installedQuants, mergeQuants, SERVER_DEFAULT_QUANT, tapAction } from "../models/quantChoices";

const list = [
  { quant: "Q2_K", sizeBytes: 88_201_792, files: 1 },
  { quant: "Q4_K_M", sizeBytes: 105_454_144, files: 1 },
  { quant: "Q8_0", sizeBytes: 3_000_000_000, files: 3 },
];
const repo = "unsloth/SmolLM2-135M-Instruct-GGUF";

describe("quant choices", () => {
  it("marks installed quants by repo:QUANT, ignoring case", () => {
    const m = mergeQuants(repo, list, [`${repo.toLowerCase()}:q2_k`, "other/repo:Q8_0"]);
    expect(m.map((c) => c.downloaded)).toEqual([true, false, false]);
    expect(m[0].id).toBe(`${repo}:Q2_K`);
  });

  it("marks the server default, and nothing when the repo has none", () => {
    expect(SERVER_DEFAULT_QUANT).toBe("Q4_K_M");
    expect(mergeQuants(repo, list, null).map((c) => c.serverDefault)).toEqual([false, true, false]);
    expect(mergeQuants(repo, [list[0], list[2]], null).some((c) => c.serverDefault)).toBe(false);
  });

  it("formats sizes", () => {
    expect(formatBytes(105_454_144)).toBe("105 MB");
    expect(formatBytes(3_000_000_000)).toBe("3.0 GB");
    expect(formatBytes(0)).toBe("");
  });

  it("lists the installed quants of one repo", () => {
    expect(installedQuants(repo, [`${repo}:Q8_0`, "x/y:Q4_K_M", `${repo}:Q2_K`])).toEqual(["Q8_0", "Q2_K"]);
    expect(installedQuants(repo, null)).toEqual([]);
  });

  it("decides what a tap does", () => {
    expect(tapAction(repo, mergeQuants(repo, [], null))).toEqual({ kind: "repo-only" });
    expect(tapAction(repo, mergeQuants(repo, [list[0]], null))).toEqual({ kind: "download", id: `${repo}:Q2_K` });
    expect(tapAction(repo, mergeQuants(repo, [list[0]], [`${repo}:Q2_K`]))).toEqual({ kind: "menu" });
    expect(tapAction(repo, mergeQuants(repo, list, null))).toEqual({ kind: "menu" });
  });

  it("gives bar fractions relative to the largest size", () => {
    const f = barFractions(mergeQuants(repo, list, null));
    expect(f[2]).toBe(1);
    expect(f[0]).toBeCloseTo(88_201_792 / 3_000_000_000);
    expect(f.every((x) => x >= 0 && x <= 1)).toBe(true);
    expect(barFractions([])).toEqual([]);
    expect(barFractions(mergeQuants(repo, [{ quant: "A", sizeBytes: 0, files: 1 }, { quant: "B", sizeBytes: 0, files: 1 }], null))).toEqual([0, 0]);
    expect(barFractions(mergeQuants(repo, [{ quant: "A", sizeBytes: 0, files: 1 }, { quant: "B", sizeBytes: 5, files: 1 }], null))).toEqual([0, 1]);
  });

  it("says which quants are held when only some are", () => {
    expect(downloadedLabel([], 3)).toBe("");
    expect(downloadedLabel(["Q2_K"], 3)).toBe("Downloaded: Q2_K");
    expect(downloadedLabel(["Q2_K"], null)).toBe("Downloaded: Q2_K");
    expect(downloadedLabel(["Q2_K", "Q8_0"], 2)).toBe("Downloaded");
  });
});
