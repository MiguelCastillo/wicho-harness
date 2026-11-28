import { describe, expect, it } from "vitest";
import { isDownloaded } from "../models/modelCapabilities";

const have = ["unsloth/Qwen3.5-9B-GGUF:Q4_K_M"];

describe("isDownloaded", () => {
  it("matches the exact repo:quant id", () => {
    expect(isDownloaded("unsloth/Qwen3.5-9B-GGUF:Q4_K_M", have)).toBe(true);
  });
  it("does not match the same repo with another quant", () => {
    expect(isDownloaded("unsloth/Qwen3.5-9B-GGUF:Q8_0", have)).toBe(false);
  });
  it("matches a result with no quant when any quant of the repo is installed", () => {
    expect(isDownloaded("unsloth/Qwen3.5-9B-GGUF", have)).toBe(true);
  });
  it("is false for another repo", () => {
    expect(isDownloaded("unsloth/Other-GGUF", have)).toBe(false);
  });
  it("is false when nothing is listed", () => {
    expect(isDownloaded("unsloth/Qwen3.5-9B-GGUF", [])).toBe(false);
  });
  it("is false while the server list is not loaded", () => {
    expect(isDownloaded("unsloth/Qwen3.5-9B-GGUF:Q4_K_M", null)).toBe(false);
  });
});
