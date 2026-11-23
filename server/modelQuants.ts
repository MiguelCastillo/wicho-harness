// The quantizations of one Hugging Face repo, each with its download size.
// Uses the repo's file tree (recursive, so folders such as MTP/ are seen),
// grouped by the quantization name in the file name (same rule as
// modelDetails.ts). Split files (name-00001-of-00003.gguf) are summed into one
// quant. Sidecar files (mmproj-, mtp-, dflash-) are not part of a quant's size;
// they are listed beside it with their own sizes. Kept in memory per repo with
// its ETag, through the same helper as modelLookup.ts.
//
// A repo that is private, gated, missing or unreachable gives an empty list,
// never an error.

import { basename, isSidecarFile, QUANT } from "./modelDetails.ts";
import { etagFetch, repoOf, type Etagged } from "./modelLookup.ts";

export interface QuantSidecar {
  /** "mmproj", "mtp" or "dflash". */
  kind: string;
  file: string;
  sizeBytes: number;
}

export interface QuantInfo {
  quant: string;
  /** The model files only, split parts added together. */
  sizeBytes: number;
  /** How many .gguf files make up the quant. */
  files: number;
  sidecars: QuantSidecar[];
}

interface QuantEntry extends Etagged {
  quants: QuantInfo[];
}

/** Kept per repo; the attachment point for saving to disk later. */
export const quantCache = new Map<string, QuantEntry>();

const SIDECAR_KINDS = ["mmproj", "mtp", "dflash"];

/** Groups a raw tree answer (path + size per entry) by quantization. */
export function groupQuants(tree: unknown): QuantInfo[] {
  const entries: { path: string; size: number }[] = Array.isArray(tree)
    ? tree
        .filter((e: any) => e?.type !== "directory" && typeof e?.path === "string" && e.path.toLowerCase().endsWith(".gguf"))
        .map((e: any) => ({ path: e.path, size: Number.isFinite(e.size) ? e.size : Number(e.lfs?.size) || 0 }))
    : [];
  const sidecars: QuantSidecar[] = [];
  const groups = new Map<string, QuantInfo>();
  for (const { path, size } of entries) {
    const name = basename(path);
    if (isSidecarFile(path)) {
      const kind = SIDECAR_KINDS.find((k) => name.toLowerCase().startsWith(k));
      if (kind) sidecars.push({ kind, file: path, sizeBytes: size });
      continue;
    }
    const m = name.match(QUANT);
    if (!m) continue;
    const quant = m[1].toUpperCase();
    const g = groups.get(quant) ?? { quant, sizeBytes: 0, files: 0, sidecars: [] };
    g.sizeBytes += size;
    g.files += 1;
    groups.set(quant, g);
  }
  // The server fetches the repo's sidecars with any quant, so each quant lists them all.
  return [...groups.values()].map((g) => ({ ...g, sidecars }));
}

/** The quantizations of a repo ("owner/name"); empty when there are none or the repo can't be read. */
export async function lookupQuants(repo: string): Promise<QuantInfo[]> {
  if (!repoOf(repo) || repoOf(repo) !== repo) return [];
  const entry = await etagFetch(
    quantCache,
    repo,
    `https://huggingface.co/api/models/${repo}/tree/main?recursive=true`,
    "model.quants",
    (raw, etag) => ({ etag, fetchedAt: Date.now(), quants: groupQuants(raw) }),
  );
  return entry?.quants ?? [];
}
