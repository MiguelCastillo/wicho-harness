// Turns one Hugging Face model entry (with its file list and GGUF header
// info) into a small `details` object for the page. The chat template text and
// the file list are read here and never sent on. Every field is one entry in
// DETAIL_RULES; add a rule to add a field. Labels are best-effort: a missing
// field means "not found", not "the model lacks it".

/** What Hugging Face is asked for. expand[] replaces the default fields, so the page's own fields are listed too. */
export const SEARCH_EXPAND = [
  "author",
  "downloads",
  "likes",
  "tags",
  "createdAt",
  "pipeline_tag",
  "siblings",
  "gguf",
];

export interface ModelDetails {
  sidecars?: string[];
  architecture?: string;
  contextLength?: number;
  parameters?: string;
  quantizations?: string[];
  tools?: boolean;
  thinking?: boolean;
}

/** What a rule can read from the raw Hugging Face entry. */
interface Source {
  files: string[];
  gguf: any;
  /** True when the header Hugging Face shows came from a vision projector file, not the language model. */
  projector: boolean;
  template: string | null;
}

interface DetailRule {
  key: keyof ModelDetails;
  /** The value, or undefined when this entry has no such information. */
  read: (s: Source) => ModelDetails[keyof ModelDetails] | undefined;
}

// Sidecar files sit beside the model: matched on the start of the file's own
// name (any folder), case-insensitively.
const SIDECARS = ["mmproj", "mtp", "dflash"];
export const basename = (f: string) => f.slice(f.lastIndexOf("/") + 1);
export const isSidecarFile = (f: string) => SIDECARS.some((p) => basename(f).toLowerCase().startsWith(p));

// A vision projector's header says architecture "clip" (or names mmproj). Its
// architecture, size and context describe the projector, not the model.
const isProjectorHeader = (gguf: any) =>
  typeof gguf?.architecture === "string" && /^(clip|mmproj)/i.test(gguf.architecture.trim());

export const QUANT = /(?:^|[-_.])((?:IQ|Q)\d(?:_[A-Z0-9]+)*|BF16|F16|F32|MXFP4)(?=[-_.]|$)/i;

/** "27B", "560M": the parameter count in plain units, or undefined. */
export function formatParameters(n: unknown): string | undefined {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return undefined;
  const units: [number, string][] = [[1e12, "T"], [1e9, "B"], [1e6, "M"]];
  for (const [size, unit] of units) {
    if (n >= size) {
      const v = n / size;
      return `${v >= 100 ? Math.round(v) : Number(v.toFixed(1))}${unit}`;
    }
  }
  return String(n);
}

export const DETAIL_RULES: DetailRule[] = [
  {
    key: "sidecars",
    read: ({ files }) => {
      const found = SIDECARS.filter((p) =>
        files.some((f) => f.toLowerCase().endsWith(".gguf") && basename(f).toLowerCase().startsWith(p)),
      );
      return found.length ? found : undefined;
    },
  },
  {
    key: "architecture",
    read: ({ gguf, projector }) => (!projector && typeof gguf?.architecture === "string" ? gguf.architecture : undefined),
  },
  {
    key: "contextLength",
    read: ({ gguf, projector }) =>
      !projector && Number.isFinite(gguf?.context_length) && gguf.context_length > 0 ? gguf.context_length : undefined,
  },
  { key: "parameters", read: ({ gguf, projector }) => (projector ? undefined : formatParameters(gguf?.total)) },
  {
    key: "quantizations",
    read: ({ files }) => {
      const names: string[] = [];
      for (const f of files) {
        if (!f.toLowerCase().endsWith(".gguf") || isSidecarFile(f)) continue;
        const m = basename(f).match(QUANT);
        if (m && !names.includes(m[1].toUpperCase())) names.push(m[1].toUpperCase());
      }
      return names.length ? names : undefined;
    },
  },
  { key: "tools", read: ({ template }) => (template === null ? undefined : /tools?\b|tool_call/i.test(template)) },
  {
    key: "thinking",
    read: ({ template }) => (template === null ? undefined : /think/i.test(template)),
  },
];

/** The compact details for one raw entry; fields with no information are left out. */
export function buildDetails(raw: any, rules: DetailRule[] = DETAIL_RULES): ModelDetails {
  const files: string[] = Array.isArray(raw?.siblings)
    ? raw.siblings.map((s: any) => s?.rfilename).filter((n: unknown): n is string => typeof n === "string")
    : [];
  const gguf = raw?.gguf && typeof raw.gguf === "object" ? raw.gguf : null;
  const template = typeof gguf?.chat_template === "string" ? gguf.chat_template : null;
  const source: Source = { files, gguf, projector: isProjectorHeader(gguf), template };
  const details: Record<string, unknown> = {};
  for (const rule of rules) {
    const value = rule.read(source);
    if (value !== undefined) details[rule.key] = value;
  }
  return details as ModelDetails;
}

/** One search result for the page: the fields it draws plus `details`. Nothing else is copied across. */
export function reduceResult(raw: any) {
  const { id, author, downloads, likes, tags, createdAt, pipeline_tag } = raw ?? {};
  const out: Record<string, unknown> = { id, tags: Array.isArray(tags) ? tags : [] };
  if (author !== undefined) out.author = author;
  if (downloads !== undefined) out.downloads = downloads;
  if (likes !== undefined) out.likes = likes;
  if (createdAt !== undefined) out.createdAt = createdAt;
  if (pipeline_tag !== undefined) out.pipeline_tag = pipeline_tag;
  out.details = buildDetails(raw);
  return out;
}
