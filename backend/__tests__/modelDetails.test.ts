import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Hugging Face is replaced by a mocked audited fetch; nothing touches the network.
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../io/fetch.ts", () => ({ auditedFetch: fetchMock }));

const { modelAdminRoutes } = await import("../models/modelAdmin.ts");
const { formatParameters, buildDetails, DETAIL_RULES } = await import("../models/modelDetails.ts");

const TEMPLATE_TEXT = "{%- if tools %}{{ tools | tojson }}{%- endif %} SECRET-TEMPLATE-BODY {%- if enable_thinking %}<think>{%- endif %}";
const files = (...names: string[]) => names.map((rfilename) => ({ rfilename }));

// Shapes follow what Hugging Face answers for the two repo layouts.
const ggmlOrg = {
  id: "ggml-org/Qwen3.8-27B-GGUF",
  author: "ggml-org",
  downloads: 1200,
  likes: 40,
  tags: ["gguf", "vision"],
  createdAt: "2026-05-01T00:00:00.000Z",
  pipeline_tag: "image-text-to-text",
  siblings: files(
    "README.md",
    ".gitattributes",
    "Qwen3.8-27B-Q4_K_M.gguf",
    "Qwen3.8-27B-Q8_0.gguf",
    "Qwen3.8-27B-Q8_0-00001-of-00002.gguf",
    "mmproj-Qwen3.8-27B-f16.gguf",
    "mtp-Qwen3.8-27B-Q4_K_M.gguf",
    "dflash-Qwen3.8-27B-Q4_K_M.gguf",
  ),
  gguf: { total: 27_000_000_000, architecture: "qwen3", context_length: 262144, chat_template: TEMPLATE_TEXT, bos_token: "<s>", eos_token: "</s>" },
};

const unsloth = {
  id: "unsloth/Qwen3.8-27B-GGUF",
  author: "unsloth",
  downloads: 5,
  likes: 1,
  tags: ["gguf"],
  siblings: files("Qwen3.8-27B-UD-Q4_K_XL.gguf", "Qwen3.8-27B-IQ3_XXS.gguf", "Qwen3.8-27B-BF16.gguf", "MMPROJ-F16.gguf", "MTP/mtp-Qwen3.8-27B-Q4_K_M.gguf"),
  gguf: { total: 27_000_000_000, architecture: "qwen3", context_length: 131072, chat_template: "{{ messages }}" },
};

// cdiamond/...-MTP-GGUF: Hugging Face's header info came from the vision file.
const cdiamond = {
  id: "cdiamond/Qwen3.8-27B-iMatrix-NVFP4-MTP-GGUF",
  author: "cdiamond",
  tags: ["gguf"],
  siblings: files(
    "Qwen3.8-27B-iMatrix-NVFP4-MTP.gguf",
    "mmproj-Qwen3.8-27B-F16.gguf",
    "mtp-Qwen3.8-27B-Q4_K_M.gguf",
  ),
  gguf: { total: 461_000_000, architecture: "clip", context_length: 8192, chat_template: "{{ messages }}" },
};

const bare = { id: "someone/old-model", tags: ["gguf"] };

async function search(models: unknown[]) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify(models), { status: 200 }));
  let body = "";
  const res = { statusCode: 0, setHeader() {}, end: (b: string) => (body = b) } as unknown as ServerResponse;
  await modelAdminRoutes({ req: {} as IncomingMessage, res, parts: ["c", "abc", "models", "search"], method: "GET", search: "" });
  return { body, json: JSON.parse(body) };
}

describe("model search details", () => {
  beforeEach(() => fetchMock.mockReset());

  it("asks Hugging Face for file lists, header info and the fields the page draws", async () => {
    await search([]);
    const asked = new URL(fetchMock.mock.calls[0][0]).searchParams.getAll("expand[]");
    for (const f of ["siblings", "gguf", "downloads", "likes", "tags", "createdAt", "author"]) expect(asked).toContain(f);
  });

  it("ggml-org style: sidecars including dflash, header info, quantizations, tools and thinking", async () => {
    const { json } = await search([ggmlOrg]);
    expect(json.models[0]).toEqual({
      id: "ggml-org/Qwen3.8-27B-GGUF",
      author: "ggml-org",
      downloads: 1200,
      likes: 40,
      tags: ["gguf", "vision"],
      createdAt: "2026-05-01T00:00:00.000Z",
      pipeline_tag: "image-text-to-text",
      details: {
        sidecars: ["mmproj", "mtp", "dflash"],
        architecture: "qwen3",
        contextLength: 262144,
        parameters: "27B",
        quantizations: ["Q4_K_M", "Q8_0"],
        tools: true,
        thinking: true,
      },
    });
  });

  it("unsloth style: MTP in a folder and upper-case names are still found, no dflash", async () => {
    const { json } = await search([unsloth]);
    const d = json.models[0].details;
    expect(d.sidecars).toEqual(["mmproj", "mtp"]);
    expect(d.quantizations).toEqual(["Q4_K_XL", "IQ3_XXS", "BF16"]);
    expect(d.tools).toBe(false);
    expect(d.thinking).toBe(false);
    expect(d.contextLength).toBe(131072);
  });

  it("a repo with no header info or file list gets empty details, never invented values", async () => {
    const { json } = await search([bare]);
    expect(json.models[0]).toEqual({ id: "someone/old-model", tags: ["gguf"], details: {} });
  });

  it("a header from the vision file gives no architecture, size or context, but sidecars still come from file names", async () => {
    const { json } = await search([cdiamond]);
    const d = json.models[0].details;
    expect(d.architecture).toBeUndefined();
    expect(d.parameters).toBeUndefined();
    expect(d.contextLength).toBeUndefined();
    expect(d.sidecars).toEqual(["mmproj", "mtp"]);
    expect(JSON.stringify(d)).not.toMatch(/clip|461M/);
  });

  it("a normal model's header is still reported in full", () => {
    expect(buildDetails(ggmlOrg)).toMatchObject({ architecture: "qwen3", parameters: "27B", contextLength: 262144 });
  });

  it("never sends the chat template text, tokens or the file list", async () => {
    const { body } = await search([ggmlOrg, unsloth]);
    expect(body).not.toContain("SECRET-TEMPLATE-BODY");
    expect(body).not.toContain("chat_template");
    expect(body).not.toContain("bos_token");
    expect(body).not.toContain("siblings");
    expect(body).not.toContain("rfilename");
    expect(body.length).toBeLessThan(1500);
  });

  it("is built from a list of rules: an added rule adds a field", () => {
    const extra = [...DETAIL_RULES, { key: "architecture" as const, read: () => "custom" }];
    expect(buildDetails(ggmlOrg, extra).architecture).toBe("custom");
  });

  it("writes parameter counts in plain units", () => {
    expect(formatParameters(27e9)).toBe("27B");
    expect(formatParameters(7_615_000_000)).toBe("7.6B");
    expect(formatParameters(560e6)).toBe("560M");
    expect(formatParameters(undefined)).toBeUndefined();
    expect(formatParameters(0)).toBeUndefined();
  });
});
