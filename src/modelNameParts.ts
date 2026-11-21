// Splits a model's id into the parts the model list shows: the family name
// big, and the quant and source small. A llama.cpp id looks like
// "unsloth/Qwen3.6-35B-A3B-GGUF:Q4_K_M": the part before the last slash is
// the author, the part before "-GGUF" the family, and after the colon the
// quant. Anything else (a Claude id like "claude-opus-4-6", or a name the
// server gives) has no quant and shows whole, so the two lines never
// disagree with the id.
export interface ModelNameParts {
  family: string;
  quant?: string;
}

export function modelNameParts(id: string): ModelNameParts {
  const [base, quant] = id.split(":");
  const lastSlash = base.lastIndexOf("/");
  const family = lastSlash >= 0 ? base.slice(lastSlash + 1) : base;
  // The family ends at "-GGUF" when the id carries it; the rest (a family
  // without the tag) is the whole name.
  const noTag = family.replace(/-GGUF$/i, "");
  return { family: noTag || family, quant: quant || undefined };
}
