import { describe, expect, it } from "vitest";
import { modelNameParts } from "../models/modelNameParts";

describe("modelNameParts", () => {
  it("splits a llama.cpp id into family and quant", () => {
    expect(modelNameParts("ggml-org/Qwen3.8-27B-GGUF:Q4_K_M")).toEqual({
      family: "Qwen3.8-27B",
      quant: "Q4_K_M",
    });
  });

  it("keeps a family that has no -GGUF tag", () => {
    expect(modelNameParts("unsloth/Qwen3.5-9B-GGUF:Q4_K_M")).toEqual({
      family: "Qwen3.5-9B",
      quant: "Q4_K_M",
    });
  });

  it("has no quant when the id has no colon", () => {
    expect(modelNameParts("unsloth/Qwen3.6-35B-A3B-GGUF")).toEqual({
      family: "Qwen3.6-35B-A3B",
      quant: undefined,
    });
  });

  it("shows a name with no author whole", () => {
    expect(modelNameParts("claude-opus-4-6")).toEqual({
      family: "claude-opus-4-6",
      quant: undefined,
    });
  });
});
